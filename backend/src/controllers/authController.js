const {
  hashPassword,
  verifyPasswordWithMigration,
} = require('../utils/password');
const { issueCsrfCookie } = require('../middlewares/csrfMiddleware');
const { logger } = require('../utils/logger');
const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  extractSessionIdFromCookies,
  setAuthCookies,
  clearAuthCookies,
} = require('../utils/jwt');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');
const { disconnectUserSessions } = require('../socket');

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
const normalizeSecurityAnswer = (answer) => String(answer || '').trim().toLowerCase();

/**
 * Extracts normalized user-agent and client IP address from the incoming request.
 */
const extractClientMeta = (req) => {
  const rawUserAgent =
    typeof req.get === 'function' ? req.get('user-agent') : req.headers?.['user-agent'];
  const userAgent = rawUserAgent ? String(rawUserAgent).slice(0, 512) : null;

  const ip = req.ip || req.headers?.['x-forwarded-for'] || 'Unknown';
  const normalizedIp = Array.isArray(ip) ? ip[0] : String(ip).split(',')[0].trim();
  const ipAddress = normalizedIp.replace(/^::ffff:/, '').slice(0, 64) || 'Unknown';

  return { userAgent, ipAddress };
};

/**
 * Creates a persistent device Session record, embeds sessionId into the JWT
 * payloads, and attaches HttpOnly auth cookies to the response.
 */
const createSessionAndIssueTokens = async (req, res, user) => {
  const { userAgent, ipAddress } = extractClientMeta(req);

  const session = await prisma.session.create({
    data: {
      userId: user.id,
      userAgent,
      ipAddress,
    },
    select: {
      id: true,
      userAgent: true,
      ipAddress: true,
      createdAt: true,
      lastActiveAt: true,
    },
  });

  const tokenUser = {
    id: user.id,
    role: user.role || 'USER',
  };

  const accessToken = generateAccessToken(tokenUser, session.id);
  const refreshToken = generateRefreshToken(tokenUser, session.id);
  setAuthCookies(res, accessToken, refreshToken);
  const csrfToken = issueCsrfCookie(res, req.cookies?.csrfToken);

  return { session, csrfToken };
};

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

  const normalizedEmail = normalizeEmail(email);

  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });

  if (existingUser) {
    return next(new AppError('An account with this email already exists.', 409));
  }

  // SECURITY FIX: Never allow public self-registration as ADMIN/SUPERADMIN.
  // Prisma UserRole enum values: STUDENT | PROFESSIONAL | OWNER | ADMIN
  const ALLOWED_SELF_REGISTER_ROLES = ['STUDENT', 'PROFESSIONAL', 'OWNER'];
  const requestedRole = String(role || 'STUDENT').trim().toUpperCase();
  const safeRole = ALLOWED_SELF_REGISTER_ROLES.includes(requestedRole) ? requestedRole : 'STUDENT';

  const [hashedPassword, hashedAnswer1, hashedAnswer2] = await Promise.all([
    hashPassword(password),
    hashPassword(normalizeSecurityAnswer(securityAnswer1)),
    hashPassword(normalizeSecurityAnswer(securityAnswer2)),
  ]);

  const user = await prisma.user.create({
    data: {
      name: String(name || '').trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role: safeRole,
      city,
      avatar,
      securityQuestion1,
      securityAnswer1: hashedAnswer1,
      securityQuestion2,
      securityAnswer2: hashedAnswer2,
    },
    select: SAFE_USER_SELECT,
  });

  const { csrfToken } = await createSessionAndIssueTokens(req, res, user);

  return res.status(201).json({
    success: true,
    message: 'Account registered successfully.',
    data: { user, csrfToken },
  });
});

/**
 * @desc    Authenticate user and set HttpOnly auth cookies
 * @route   POST /api/v1/auth/login
 * @access  Public
 */
const login = asyncHandler(async (req, res, next) => {
  const { email, password } = req.body;
  const normalizedEmail = normalizeEmail(email);

  const userRecord = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      ...SAFE_USER_SELECT,
      password: true,
      isBanned: true,
      banReason: true,
    },
  });

  if (!userRecord) {
    return next(new AppError('Invalid email or password.', 401));
  }

  const passwordCheck = await verifyPasswordWithMigration(password, userRecord.password);
  if (!passwordCheck.valid) {
    return next(new AppError('Invalid email or password.', 401));
  }

  if (userRecord.isBanned) {
    return next(
      new AppError(
        userRecord.banReason || 'Your account has been suspended for policy violations.',
        403
      )
    );
  }

  // Transparent migration: upgrade legacy bcrypt or outdated Argon2 hashes to current Argon2id params
  if (passwordCheck.needsRehash) {
    try {
      const upgradedHash = await hashPassword(password);
      await prisma.user.update({
        where: { id: userRecord.id },
        data: { password: upgradedHash },
      });
      logger.info(
        { userId: userRecord.id, fromAlgorithm: passwordCheck.algorithm },
        'Transparently rehashed user password to Argon2id.'
      );
    } catch (rehashErr) {
      logger.warn(
        { userId: userRecord.id, err: rehashErr.message },
        'Failed to transparently rehash password to Argon2id; login proceeded.'
      );
    }
  }

  const { password: _removed, ...user } = userRecord;

  const { csrfToken } = await createSessionAndIssueTokens(req, res, user);

  return res.status(200).json({
    success: true,
    message: 'Logged in successfully.',
    data: { user, csrfToken },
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

  if (!decoded.sessionId) {
    clearAuthCookies(res);
    return next(new AppError('Session is invalid or has expired. Please log in again.', 401));
  }

  const session = await prisma.session.findUnique({
    where: { id: decoded.sessionId },
    select: {
      id: true,
      userId: true,
      user: { select: SAFE_USER_SELECT },
    },
  });

  if (!session || session.userId !== decoded.sub || !session.user) {
    clearAuthCookies(res);
    return next(new AppError('Session has been revoked or no longer exists.', 401));
  }

  if (session.user.isBanned) {
    clearAuthCookies(res);
    return next(
      new AppError(
        session.user.banReason || 'Your account has been suspended for policy violations.',
        403
      )
    );
  }

  await prisma.session.update({
    where: { id: session.id },
    data: { lastActiveAt: new Date() },
  });

  const newAccessToken = generateAccessToken(session.user, session.id);
  const newRefreshToken = generateRefreshToken(session.user, session.id);
  setAuthCookies(res, newAccessToken, newRefreshToken);
  const csrfToken = issueCsrfCookie(res, req.cookies?.csrfToken);

  return res.status(200).json({
    success: true,
    message: 'Session refreshed successfully.',
    data: { user: session.user, csrfToken },
  });
});

/**
 * @desc    Logout user, revoke current device session, and clear HttpOnly auth cookies
 * @route   POST /api/v1/auth/logout
 * @access  Public
 */
const logout = asyncHandler(async (req, res) => {
  const sessionId = extractSessionIdFromCookies(req.cookies);
  if (sessionId) {
    await prisma.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
    if (req.user?.id) {
      disconnectUserSessions(req.user.id, { sessionId });
    }
  }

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
  const normalizedEmail = normalizeEmail(email);

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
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
    return next(new AppError('Security questions are not set up for this account.', 400));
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
 * @desc    Step 2 of Forgot Password: Verify both security answers
 * @route   POST /api/v1/auth/forgot-password/verify
 * @access  Public
 */
const verifySecurityAnswers = asyncHandler(async (req, res, next) => {
  const { email, securityAnswer1, securityAnswer2 } = req.body;
  const normalizedEmail = normalizeEmail(email);

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      email: true,
      securityAnswer1: true,
      securityAnswer2: true,
    },
  });

  if (!user || !user.securityAnswer1 || !user.securityAnswer2) {
    return next(new AppError('Unable to verify security questions for this account.', 400));
  }

  const normA1 = normalizeSecurityAnswer(securityAnswer1);
  const normA2 = normalizeSecurityAnswer(securityAnswer2);
  const [check1, check2] = await Promise.all([
    verifyPasswordWithMigration(normA1, user.securityAnswer1),
    verifyPasswordWithMigration(normA2, user.securityAnswer2),
  ]);

  if (!check1.valid || !check2.valid) {
    return next(
      new AppError('One or both security answers are incorrect. Please try again.', 401)
    );
  }

  // Transparently migrate legacy bcrypt security answers to Argon2id
  if (check1.needsRehash || check2.needsRehash) {
    const updateData = {};
    if (check1.needsRehash) updateData.securityAnswer1 = await hashPassword(normA1);
    if (check2.needsRehash) updateData.securityAnswer2 = await hashPassword(normA2);
    await prisma.user.update({ where: { id: user.id }, data: updateData }).catch(() => {});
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

  if (!user || user.email !== normalizeEmail(decoded.email)) {
    return next(new AppError('Invalid or expired password reset session.', 401));
  }

  const hashedPassword = await hashPassword(newPassword);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    }),
    prisma.session.deleteMany({
      where: { userId: user.id },
    }),
  ]);

  disconnectUserSessions(user.id);
  clearAuthCookies(res);

  return res.status(200).json({
    success: true,
    message: 'Password reset successfully. Please log in with your new password.',
  });
});

/**
 * @desc    List all active device sessions for the authenticated user
 * @route   GET /api/v1/users/sessions
 * @access  Private
 */
const getActiveSessions = asyncHandler(async (req, res) => {
  const sessions = await prisma.session.findMany({
    where: { userId: req.user.id },
    orderBy: { lastActiveAt: 'desc' },
    select: {
      id: true,
      userAgent: true,
      ipAddress: true,
      createdAt: true,
      lastActiveAt: true,
    },
  });

  const formattedSessions = sessions.map((session) => ({
    ...session,
    isCurrent: session.id === req.sessionId,
  }));

  return res.status(200).json({
    success: true,
    data: {
      sessions: formattedSessions,
      currentSessionId: req.sessionId,
    },
  });
});

/**
 * @desc    Revoke a specific device session belonging to the authenticated user
 * @route   DELETE /api/v1/users/sessions/:id
 * @access  Private
 */
const revokeSession = asyncHandler(async (req, res, next) => {
  const { id } = req.params;

  const existingSession = await prisma.session.findFirst({
    where: {
      id,
      userId: req.user.id,
    },
    select: { id: true },
  });

  if (!existingSession) {
    return next(new AppError('Session not found.', 404));
  }

  await prisma.session.delete({
    where: { id: existingSession.id },
  });

  disconnectUserSessions(req.user.id, { sessionId: existingSession.id });

  const revokedCurrentSession = existingSession.id === req.sessionId;
  if (revokedCurrentSession) {
    clearAuthCookies(res);
  }

  return res.status(200).json({
    success: true,
    message: revokedCurrentSession
      ? 'Current session revoked successfully.'
      : 'Device session revoked successfully.',
    data: {
      revokedSessionId: existingSession.id,
      revokedCurrentSession,
    },
  });
});

/**
 * @desc    Revoke all active device sessions except the current one
 * @route   DELETE /api/v1/users/sessions
 * @access  Private
 */
const revokeOtherSessions = asyncHandler(async (req, res) => {
  const result = await prisma.session.deleteMany({
    where: {
      userId: req.user.id,
      id: { not: req.sessionId },
    },
  });

  disconnectUserSessions(req.user.id, { excludeSessionId: req.sessionId });

  return res.status(200).json({
    success: true,
    message:
      result.count > 0
        ? `Logged out of ${result.count} other device(s).`
        : 'No other active device sessions found.',
    data: {
      revokedCount: result.count,
    },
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
  getActiveSessions,
  revokeSession,
  revokeOtherSessions,
  createSessionAndIssueTokens,
};