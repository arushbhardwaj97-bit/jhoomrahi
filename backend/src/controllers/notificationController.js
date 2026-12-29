const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');

/**
 * @desc    List notifications for the authenticated user (enriched with live connection request status)
 * @route   GET /api/v1/notifications
 * @access  Private
 */
const getNotifications = asyncHandler(async (req, res) => {
  const unreadOnly = req.query.unreadOnly === 'true';
  const { page, limit, skip } = getPaginationParams(req.query);
  const where = { userId: req.user.id };
  if (unreadOnly) where.isRead = false;

  const [notifications, total, unreadCount] = await prisma.$transaction([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({
      where: { userId: req.user.id, isRead: false },
    }),
  ]);

  // Enrich CONNECTION_REQUEST notifications with live connection status & safe sender info
  const connectionIds = [];
  const senderIds = [];
  for (const n of notifications) {
    if (n.type === 'CONNECTION_REQUEST' && n.metadata && typeof n.metadata === 'object') {
      if (n.metadata.connectionId) connectionIds.push(n.metadata.connectionId);
      if (n.metadata.senderId) senderIds.push(n.metadata.senderId);
    }
  }

  let connectionMap = new Map();
  let senderMap = new Map();

  if (connectionIds.length > 0 && typeof prisma.connection?.findMany === 'function') {
    const conns = await prisma.connection.findMany({
      where: {
        id: { in: Array.from(new Set(connectionIds)) },
        receiverId: req.user.id,
      },
      select: { id: true, status: true, senderId: true },
    });
    connectionMap = new Map(conns.map((c) => [c.id, c]));
  }

  if (senderIds.length > 0 && typeof prisma.user?.findMany === 'function') {
    const senders = await prisma.user.findMany({
      where: {
        id: { in: Array.from(new Set(senderIds)) },
        isBanned: false,
      },
      select: PUBLIC_USER_SELECT,
    });
    senderMap = new Map(senders.map((u) => [u.id, u]));
  }

  const enriched = notifications.map((n) => {
    if (n.type !== 'CONNECTION_REQUEST') return n;
    const meta = n.metadata && typeof n.metadata === 'object' ? n.metadata : {};
    const liveConn = meta.connectionId ? connectionMap.get(meta.connectionId) : null;
    const sender = meta.senderId ? senderMap.get(meta.senderId) : null;
    return {
      ...n,
      connectionId: meta.connectionId || null,
      connectionStatus: liveConn ? liveConn.status : 'MISSING',
      sender: sender || (meta.senderId
        ? {
            id: meta.senderId,
            name: meta.senderName || 'Member',
            avatar: meta.senderAvatar || null,
            isVerified: false,
          }
        : null),
    };
  });

  return res.status(200).json({
    success: true,
    data: { notifications: enriched, unreadCount },
    pagination: buildPaginationMeta(page, limit, total),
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
