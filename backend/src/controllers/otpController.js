const crypto = require('crypto');
const bcrypt = require('bcrypt');
const nodemailer = require('nodemailer');
const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  generateAccessToken,
  generateRefreshToken,
  generateSignupToken,
  setAuthCookies,
} = require('../utils/jwt');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const OTP_SALT_ROUNDS = 10;

let cachedTransporter = null;
let cachedTransporterIsEthereal = false;

/**
 * Returns a configured Nodemailer transporter.
 * Uses SMTP_* env vars when present; otherwise creates and caches an Ethereal test account.
 */
const getMailTransporter = async () => {
  if (cachedTransporter) {
    return {
      transporter: cachedTransporter,
      isEthereal: cachedTransporterIsEthereal,
    };
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    cachedTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    cachedTransporterIsEthereal = false;
    return { transporter: cachedTransporter, isEthereal: false };
  }

  const testAccount = await nodemailer.createTestAccount();
  cachedTransporter = nodemailer.createTransport({
    host: testAccount.smtp.host,
    port: testAccount.smtp.port,
    secure: testAccount.smtp.secure,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass,
    },
  });
  cachedTransporterIsEthereal = true;
  console.log(`[OTP] Created Ethereal test account: ${testAccount.user}`);

  return { transporter: cachedTransporter, isEthereal: true };
};

/**
 * Verifies a 6-digit OTP against the latest non-expired DB record for the email
 * and removes used OTP records for that email so it cannot be replayed.
 *
 * @param {string} email
 * @param {string} submittedOtp
 */
const verifyAndConsumeOtp = async (email, submittedOtp) => {
  const otpRecord = await prisma.otp.findFirst({
    where: { email },
    orderBy: { createdAt: 'desc' },
  });

  if (!otpRecord || otpRecord.expiresAt <= new Date()) {
    if (otpRecord) {
      await prisma.otp.deleteMany({ where: { email } });
    }
    throw new AppError('OTP is invalid or has expired. Please request a new code.', 400);
  }

  const isMatch = await bcrypt.compare(submittedOtp, otpRecord.otpCode);
  if (!isMatch) {
    throw new AppError('Invalid OTP code. Please check and try again.', 400);
  }

  await prisma.otp.deleteMany({ where: { email } });
};

/**
 * @desc    Generate a 6-digit OTP, save to DB, and send via email (Ethereal in dev/default)
 * @route   POST /api/v1/auth/send-otp
 * @access  Public
 */
const sendOtp = asyncHandler(async (req, res, next) => {
  const { email, purpose } = req.body;

  if (purpose === 'signup') {
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingUser) {
      return next(
        new AppError('An account with this email already exists. Please log in instead.', 409)
      );
    }
  } else if (purpose === 'login') {
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (!existingUser) {
      return next(
        new AppError('No account found with this email. Please sign up first.', 404)
      );
    }
  }

  const otpCode = crypto.randomInt(100000, 1000000).toString();
  const hashedOtp = await bcrypt.hash(otpCode, OTP_SALT_ROUNDS);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

  // Keep only one active OTP per email
  await prisma.otp.deleteMany({ where: { email } });

  const createdOtp = await prisma.otp.create({
    data: {
      email,
      otpCode: hashedOtp,
      expiresAt,
    },
  });

  let info;
  let isEthereal = false;
  try {
    const mailConfig = await getMailTransporter();
    isEthereal = mailConfig.isEthereal;

    info = await mailConfig.transporter.sendMail({
      from: process.env.SMTP_FROM || '"JhoomRahi" <no-reply@jhoomrahi.in>',
      to: email,
      subject: 'Your JhoomRahi Verification Code',
      text: `Your JhoomRahi verification code is ${otpCode}. It expires in 10 minutes. Do not share this code with anyone.`,
      html: `
        <div style="font-family: Inter, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px;">
          <h2 style="margin: 0 0 12px; color: #4f46e5;">JhoomRahi Verification</h2>
          <p style="color: #475569; font-size: 14px; line-height: 1.5;">
            Use the 6-digit code below to verify your email address. This code is valid for <strong>10 minutes</strong>.
          </p>
          <div style="margin: 24px 0; padding: 16px; background: #f8fafc; border-radius: 12px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #0f172a;">
            ${otpCode}
          </div>
          <p style="color: #94a3b8; font-size: 12px; margin: 0;">
            If you did not request this code, you can safely ignore this email.
          </p>
        </div>
      `,
    });
  } catch (mailErr) {
    // Reset cached Ethereal transporter if connection/auth went stale and remove orphan OTP
    cachedTransporter = null;
    await prisma.otp.delete({ where: { id: createdOtp.id } }).catch(() => {});
    return next(
      new AppError('Failed to send OTP email. Please try again in a moment.', 502)
    );
  }

  const previewUrl = isEthereal ? nodemailer.getTestMessageUrl(info) : null;
  if (previewUrl) {
    console.log(`[OTP] Sent to ${email} | Ethereal Preview URL: ${previewUrl}`);
  }

  const responseData = {
    email,
    expiresInSeconds: OTP_EXPIRY_MS / 1000,
  };

  if (previewUrl && process.env.NODE_ENV !== 'production') {
    responseData.previewUrl = previewUrl;
  }

  return res.status(200).json({
    success: true,
    message: 'OTP sent successfully to your email.',
    data: responseData,
  });
});

/**
 * @desc    Verify a 6-digit OTP and issue a short-lived signupToken
 * @route   POST /api/v1/auth/verify-otp
 * @access  Public
 */
const verifyOtp = asyncHandler(async (req, res) => {
  const { email, otp, otpCode } = req.body;
  const submittedOtp = otp || otpCode;

  await verifyAndConsumeOtp(email, submittedOtp);

  const signupToken = generateSignupToken(email);

  return res.status(200).json({
    success: true,
    message: 'OTP verified successfully.',
    data: {
      email,
      signupToken,
    },
  });
});

/**
 * @desc    Authenticate an existing user via email + 6-digit OTP and set HttpOnly cookies
 * @route   POST /api/v1/auth/login-otp
 * @access  Public
 */
const loginWithOtp = asyncHandler(async (req, res, next) => {
  const { email, otp, otpCode } = req.body;
  const submittedOtp = otp || otpCode;

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: SAFE_USER_SELECT,
  });

  if (!existingUser) {
    return next(new AppError('No account found with this email.', 404));
  }

  await verifyAndConsumeOtp(email, submittedOtp);

  const user = existingUser.isVerified
    ? existingUser
    : await prisma.user.update({
        where: { id: existingUser.id },
        data: { isVerified: true },
        select: SAFE_USER_SELECT,
      });

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);
  setAuthCookies(res, accessToken, refreshToken);

  return res.status(200).json({
    success: true,
    message: 'Logged in successfully.',
    data: { user },
  });
});

module.exports = {
  sendOtp,
  verifyOtp,
  loginWithOtp,
};
