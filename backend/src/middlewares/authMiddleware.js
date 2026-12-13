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
  avatar: true,
  city: true,
  bio: true,
  createdAt: true,
};

/**
 * Protects routes by verifying the JWT access token from the HttpOnly cookie.
 */
const protect = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.accessToken;

  if (!token) {
    return next(new AppError('Authentication required. Please log in.', 401));
  }

  const decoded = verifyAccessToken(token);

  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    return next(new AppError('The account associated with this session no longer exists.', 401));
  }

  req.user = user;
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
    const user = await prisma.user.findUnique({
      where: { id: decoded.sub },
      select: SAFE_USER_SELECT,
    });
    if (user) {
      req.user = user;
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
  SAFE_USER_SELECT,
};
