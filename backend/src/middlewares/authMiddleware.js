const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { verifyAccessToken } = require('../utils/jwt');

const SAFE_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  isVerified: true,
  trustScore: true,
  streakCount: true,
  lastStreakDate: true,
  avatar: true,
  city: true,
  college: true,
  bio: true,
  interests: true,
  onboardingCompleted: true,
  isPrivate: true,
  showCity: true,
  showSaved: true,
  allowConnectionRequests: true,
  warningCount: true,
  isBanned: true,
  banReason: true,
  createdAt: true,
};

const LAST_ACTIVE_THROTTLE_MS = 60 * 1000;

/**
 * Resolves the user and validates that the Session referenced by decoded.sessionId
 * still exists and belongs to the token subject.
 *
 * @param {{ sub?: string, sessionId?: string }} decoded
 */
const resolveAuthenticatedSession = async (decoded) => {
  if (
    !decoded?.sub ||
    typeof decoded.sub !== 'string' ||
    !decoded?.sessionId ||
    typeof decoded.sessionId !== 'string'
  ) {
    return null;
  }

  let session;
  try {
    session = await prisma.session.findUnique({
      where: { id: decoded.sessionId },
      select: {
        id: true,
        userId: true,
        lastActiveAt: true,
        user: { select: SAFE_USER_SELECT },
      },
    });
  } catch {
    return null;
  }

  if (!session || session.userId !== decoded.sub || !session.user) {
    return null;
  }

  const lastActiveMs = session.lastActiveAt ? new Date(session.lastActiveAt).getTime() : 0;
  if (Date.now() - lastActiveMs > LAST_ACTIVE_THROTTLE_MS) {
    prisma.session
      .update({
        where: { id: session.id },
        data: { lastActiveAt: new Date() },
      })
      .catch(() => {});
  }

  return { user: session.user, sessionId: session.id };
};

/**
 * Protects routes by verifying the JWT access token from the HttpOnly cookie
 * and confirming the underlying device session has not been revoked.
 */
const protect = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.accessToken;

  if (!token) {
    return next(new AppError('Authentication required. Please log in.', 401));
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch {
    return next(
      new AppError('Invalid or expired authentication token. Please log in again.', 401)
    );
  }

  if (!decoded?.sessionId) {
    return next(
      new AppError('Session is invalid or missing. Please log in again.', 401)
    );
  }

  const resolved = await resolveAuthenticatedSession(decoded);

  if (!resolved) {
    return next(
      new AppError('Session is invalid or has been revoked. Please log in again.', 401)
    );
  }

  if (resolved.user.isBanned) {
    return next(
      new AppError(
        resolved.user.banReason || 'Your account has been suspended for policy violations.',
        403
      )
    );
  }

  req.user = resolved.user;
  req.sessionId = resolved.sessionId;
  return next();
});

/**
 * Optionally attaches req.user if a valid accessToken cookie is present.
 * Continues cleanly as a guest when unauthenticated or token is invalid.
 */
const optionalProtect = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.accessToken;
  if (!token) {
    return next();
  }

  try {
    const decoded = verifyAccessToken(token);
    const resolved = await resolveAuthenticatedSession(decoded);
    if (resolved) {
      req.user = resolved.user;
      req.sessionId = resolved.sessionId;
    }
  } catch {
    // Ignore invalid/expired token for optional auth routes
  }

  return next();
});

/**
 * Restricts route access to specific user roles.
 * @param {...string} allowedRoles
 */
const restrictTo = (...allowedRoles) => (req, res, next) => {
  if (!req.user || !allowedRoles.includes(req.user.role)) {
    return next(new AppError('You do not have permission to perform this action.', 403));
  }
  return next();
};

module.exports = {
  protect,
  optionalProtect,
  restrictTo,
  resolveAuthenticatedSession,
  SAFE_USER_SELECT,
};
