const bcrypt = require('bcrypt');
const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  verifySignupToken,
  setAuthCookies,
  clearAuthCookies,
} = require('../utils/jwt');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');

const BCRYPT_SALT_ROUNDS = Number(process.env.BCRYPT_SALT_ROUNDS) || 12;

/**
 * @desc    Register a new user account and issue HttpOnly auth cookies
 * @route   POST /api/v1/auth/register
 * @access  Public
 */
const register = asyncHandler(async (req, res, next) => {
  const { name, email, password, role, city, avatar, signupToken } = req.body;

  let isEmailVerified = false;
  if (signupToken) {
    const decoded = verifySignupToken(signupToken);
    if (decoded.email !== email) {
      return next(
        new AppError('Signup verification token does not match the provided email.', 400)
      );
    }
    isEmailVerified = true;
  }

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existingUser) {
    return next(new AppError('An account with this email already exists.', 409));
  }

  const hashedPassword = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

  const user = await prisma.user.create({
    data: {
      name,
      email,
      password: hashedPassword,
      role,
      city,
      avatar,
      isVerified: isEmailVerified,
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

module.exports = {
  register,
  login,
  refresh,
  logout,
  getMe,
};
