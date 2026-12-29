const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * @desc    List notifications for the authenticated user
 * @route   GET /api/v1/notifications
 * @access  Private
 */
const getNotifications = asyncHandler(async (req, res) => {
  const unreadOnly = req.query.unreadOnly === 'true';
  const where = { userId: req.user.id };
  if (unreadOnly) where.isRead = false;

  const [notifications, unreadCount] = await prisma.$transaction([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 40,
    }),
    prisma.notification.count({
      where: { userId: req.user.id, isRead: false },
    }),
  ]);

  return res.status(200).json({
    success: true,
    data: { notifications, unreadCount },
  });
});

/**
 * @desc    Mark a single notification as read
 * @route   PATCH /api/v1/notifications/:id/read
 * @access  Private
 */
const markNotificationRead = asyncHandler(async (req, res, next) => {
  const existing = await prisma.notification.findUnique({
    where: { id: req.params.id },
    select: { id: true, userId: true },
  });

  if (!existing) {
    return next(new AppError('Notification not found.', 404));
  }
  if (existing.userId !== req.user.id) {
    return next(new AppError('Forbidden.', 403));
  }

  const notification = await prisma.notification.update({
    where: { id: existing.id },
    data: { isRead: true },
  });

  return res.status(200).json({
    success: true,
    data: { notification },
  });
});

/**
 * @desc    Mark all notifications as read for current user
 * @route   PATCH /api/v1/notifications/read-all
 * @access  Private
 */
const markAllNotificationsRead = asyncHandler(async (req, res) => {
  await prisma.notification.updateMany({
    where: { userId: req.user.id, isRead: false },
    data: { isRead: true },
  });

  return res.status(200).json({
    success: true,
    message: 'All notifications marked as read.',
  });
});

module.exports = {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
};
