const prisma = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');

/**
 * @desc    Search registered users by name (excluding current user)
 * @route   GET /api/v1/users/search?q=name
 * @access  Private
 */
const searchUsers = asyncHandler(async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const where = {
    id: { not: req.user.id },
  };

  if (query) {
    where.name = {
      contains: query,
      mode: 'insensitive',
    };
  }

  const users = await prisma.user.findMany({
    where,
    take: 20,
    orderBy: query ? { name: 'asc' } : { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      avatar: true,
      role: true,
    },
  });

  return res.status(200).json({
    success: true,
    data: { users },
  });
});

/**
 * @desc    Update authenticated user's profile
 * @route   PUT /api/v1/users/me
 * @access  Private
 */
const updateMyProfile = asyncHandler(async (req, res) => {
  const user = await prisma.user.update({
    where: { id: req.user.id },
    data: req.body,
    select: SAFE_USER_SELECT,
  });

  return res.status(200).json({
    success: true,
    message: 'Profile updated successfully.',
    data: { user },
  });
});

module.exports = {
  searchUsers,
  updateMyProfile,
};
