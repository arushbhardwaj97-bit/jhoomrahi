const bcrypt = require('bcrypt');
const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  setAuthCookies,
  clearAuthCookies,
} = require('../utils/jwt');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');

const BCRYPT_SALT_ROUNDS = Number(process.env.BCRYPT_SALT_ROUNDS) || 12;

const normalizeSecurityAnswer = (answer) => String(answer || '').trim().toLowerCase();

/**
 * @desc    Register a new user account and issue HttpOnly auth cookies
 * @route   POST /api/v1/auth/register
 * @access  Public
 */
const register = asyncHandler(async (req, res, next) => {
  const {
    name,
    email,
    password,
    role,
    city,
    avatar,
    securityQuestion1,
    securityAnswer1,
    securityQuestion2,
    securityAnswer2,
  } = req.body;

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existingUser) {
    return next(new AppError('An account with this email already exists.', 409));
  }

  const [hashedPassword, hashedAnswer1, hashedAnswer2] = await Promise.all([
    bcrypt.hash(password, BCRYPT_SALT_ROUNDS),
    bcrypt.hash(normalizeSecurityAnswer(securityAnswer1), BCRYPT_SALT_ROUNDS),
    bcrypt.hash(normalizeSecurityAnswer(securityAnswer2), BCRYPT_SALT_ROUNDS),
  ]);

  const user = await prisma.user.create({
    data: {
      name,
      email,
      password: hashedPassword,
      role,
      city,
      avatar,
      securityQuestion1,
      securityAnswer1: hashedAnswer1,
      securityQuestion2,
      securityAnswer2: hashedAnswer2,
    },
    select: SAFE_USER_SELECT,
  });

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);
  setAuthCookies(res, accessToken, refreshToken);

  return res.status(201).json({
    success: true,
    message: 'Account registered successfully.',
    data: { user },
  });
});

/**
 * @desc    Authenticate user and set HttpOnly auth cookies
 * @route   POST /api/v1/auth/login
 * @access  Public
 */
const login = asyncHandler(async (req, res, next) => {
  const { email, password } = req.body;

  const userRecord = await prisma.user.findUnique({
    where: { email },
    select: {
      ...SAFE_USER_SELECT,
      password: true,
    },
  });

  if (!userRecord) {
    return next(new AppError('Invalid email or password.', 401));
  }

  const isPasswordValid = await bcrypt.compare(password, userRecord.password);
  if (!isPasswordValid) {
    return next(new AppError('Invalid email or password.', 401));
  }

  const { password: _removed, ...user } = userRecord;

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);
  setAuthCookies(res, accessToken, refreshToken);

  return res.status(200).json({
    success: true,
    message: 'Logged in successfully.',
    data: { user },
  });
});

/**
 * @desc    Refresh access & refresh tokens via HttpOnly refreshToken cookie
 * @route   POST /api/v1/auth/refresh
 * @access  Public (requires valid refreshToken cookie)
 */
const refresh = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.refreshToken;

  if (!token) {
    return next(new AppError('Refresh token missing. Please log in again.', 401));
  }

  const decoded = verifyRefreshToken(token);

  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    clearAuthCookies(res);
    return next(new AppError('User belonging to this session no longer exists.', 401));
  }

  const newAccessToken = generateAccessToken(user);
  const newRefreshToken = generateRefreshToken(user);
  setAuthCookies(res, newAccessToken, newRefreshToken);

  return res.status(200).json({
    success: true,
    message: 'Session refreshed successfully.',
    data: { user },
  });
});

/**
 * @desc    Logout user and clear HttpOnly auth cookies
 * @route   POST /api/v1/auth/logout
 * @access  Public
 */
const logout = asyncHandler(async (req, res) => {
  clearAuthCookies(res);

  return res.status(200).json({
    success: true,
    message: 'Logged out successfully.',
  });
});

/**
 * @desc    Get currently authenticated user's profile
 * @route   GET /api/v1/auth/me
 * @access  Private
 */
const getMe = asyncHandler(async (req, res) => {
  return res.status(200).json({
    success: true,
    data: { user: req.user },
  });
});

/**
 * @desc    Step 1 of Forgot Password: Fetch security questions for an email
 * @route   POST /api/v1/auth/forgot-password/questions
 * @access  Public
 */
const getSecurityQuestions = asyncHandler(async (req, res, next) => {
  const { email } = req.body;

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      securityQuestion1: true,
      securityQuestion2: true,
    },
  });

  if (!user) {
    return next(new AppError('No account found with this email address.', 404));
  }

  if (!user.securityQuestion1 || !user.securityQuestion2) {
    return next(
      new AppError('Security questions are not set up for this account.', 400)
    );
  }

  return res.status(200).json({
    success: true,
    message: 'Security questions retrieved.',
    data: {
      email: user.email,
      securityQuestion1: user.securityQuestion1,
      securityQuestion2: user.securityQuestion2,
    },
  });
});

/**
 * @desc    Step 2 of Forgot Password: Verify both security answers with bcrypt
 * @route   POST /api/v1/auth/forgot-password/verify
 * @access  Public
 */
const verifySecurityAnswers = asyncHandler(async (req, res, next) => {
  const { email, securityAnswer1, securityAnswer2 } = req.body;

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      securityAnswer1: true,
      securityAnswer2: true,
    },
  });

  if (!user || !user.securityAnswer1 || !user.securityAnswer2) {
    return next(
      new AppError('Unable to verify security questions for this account.', 400)
    );
  }

  const [isAnswer1Valid, isAnswer2Valid] = await Promise.all([
    bcrypt.compare(normalizeSecurityAnswer(securityAnswer1), user.securityAnswer1),
    bcrypt.compare(normalizeSecurityAnswer(securityAnswer2), user.securityAnswer2),
  ]);

  if (!isAnswer1Valid || !isAnswer2Valid) {
    return next(
      new AppError('One or both security answers are incorrect. Please try again.', 401)
    );
  }

  const resetToken = generatePasswordResetToken(user);

  return res.status(200).json({
    success: true,
    message: 'Security answers verified successfully.',
    data: { resetToken },
  });
});

/**
 * @desc    Step 3 of Forgot Password: Set a new password using verified resetToken
 * @route   POST /api/v1/auth/forgot-password/reset
 * @access  Public (requires valid resetToken)
 */
const resetPassword = asyncHandler(async (req, res, next) => {
  const { resetToken, newPassword } = req.body;

  const decoded = verifyPasswordResetToken(resetToken);

  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    select: { id: true, email: true },
  });

  if (!user || user.email !== decoded.email) {
    return next(new AppError('Invalid or expired password reset session.', 401));
  }

  const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);

  await prisma.user.update({
    where: { id: user.id },
    data: { password: hashedPassword },
  });

  clearAuthCookies(res);

  return res.status(200).json({
    success: true,
    message: 'Password reset successfully. Please log in with your new password.',
  });
});

module.exports = {
  register,
  login,
  refresh,
  logout,
  getMe,
  getSecurityQuestions,
  verifySecurityAnswers,
  resetPassword,
};
