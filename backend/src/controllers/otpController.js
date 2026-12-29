const crypto = require('crypto');
const { Resend } = require('resend');
const { hashPassword, verifyPassword } = require('../utils/password');
const { retryWithBackoff } = require('../utils/httpClient');
const { otpEmailBreaker } = require('../utils/circuitBreaker');
const { enqueueJob } = require('../utils/jobQueue');
const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { generateSignupToken } = require('../utils/jwt');
const { createSessionAndIssueTokens } = require('./authController');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');

const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes

let resendClient = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

const getResendClient = () => {
  if (!resendClient && process.env.RESEND_API_KEY) {
    resendClient = new Resend(process.env.RESEND_API_KEY);
  }
  return resendClient;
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

  const isMatch = await verifyPassword(submittedOtp, otpRecord.otpCode);
  if (!isMatch) {
    throw new AppError('Invalid OTP code. Please check and try again.', 400);
  }

  await prisma.otp.deleteMany({ where: { email } });
};

/**
 * @desc    Generate a 6-digit OTP, save to DB, and send via Resend email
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
  const hashedOtp = await hashPassword(otpCode);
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

  const emailHtml = `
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
        `;

  // Optional non-blocking queued email dispatch when QUEUE_ASYNC_OTP=true
  if (process.env.QUEUE_ASYNC_OTP === 'true') {
    await enqueueJob('otp.send', {
      from: 'onboarding@resend.dev',
      to: email,
      subject: 'Your JhoomRahi Verification Code',
      html: emailHtml,
    });
    return res.status(202).json({
      success: true,
      message: 'OTP queued for delivery to your email.',
      data: {
        email,
        queued: true,
        expiresInSeconds: OTP_EXPIRY_MS / 1000,
      },
    });
  }

  try {
    const resend = getResendClient();
    if (!resend) {
      throw new Error('RESEND_API_KEY is not configured.');
    }

    const { error } = await otpEmailBreaker.execute(() =>
      retryWithBackoff(
        () => resend.emails.send({
          from: 'onboarding@resend.dev',
          to: email,
          subject: 'Your JhoomRahi Verification Code',
          html: emailHtml,
        }),
        { retries: 2, baseDelayMs: 200 }
      )
    );

    if (error) {
      throw new Error(error.message || 'Resend API returned an error');
    }
  } catch (mailErr) {
    console.error('[OTP] Resend email error:', mailErr);
    await prisma.otp.delete({ where: { id: createdOtp.id } }).catch(() => {});
    const isCircuitOpen = mailErr?.code === 'CIRCUIT_OPEN';
    return next(
      new AppError(
        isCircuitOpen
          ? 'Email delivery service is temporarily paused. Please try again shortly.'
          : 'Failed to send OTP email. Please try again in a moment.',
        isCircuitOpen ? 503 : 502
      )
    );
  }

  return res.status(200).json({
    success: true,
    message: 'OTP sent successfully to your email.',
    data: {
      email,
      expiresInSeconds: OTP_EXPIRY_MS / 1000,
    },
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

  await createSessionAndIssueTokens(req, res, user);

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
