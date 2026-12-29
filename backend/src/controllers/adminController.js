const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { createNotification } = require('../utils/notifications');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { cacheInvalidatePattern } = require('../utils/cache');

/**
 * @desc    Overview stats for Admin & Moderation dashboard
 * @route   GET /api/v1/admin/stats
 * @access  Admin
 */
const getAdminStats = asyncHandler(async (req, res) => {
  const [
    totalUsers,
    bannedUsers,
    verifiedUsers,
    pendingPGs,
    totalPGs,
    pendingTrips,
    pendingPosts,
    openReports,
    safetyEvents,
  ] = await prisma.$transaction([
    prisma.user.count(),
    prisma.user.count({ where: { isBanned: true } }),
    prisma.user.count({ where: { isVerified: true } }),
    prisma.pG.count({ where: { moderationStatus: 'PENDING' } }),
    prisma.pG.count(),
    prisma.trip.count({ where: { moderationStatus: 'PENDING' } }),
    prisma.communityPost.count({ where: { moderationStatus: 'PENDING' } }),
    prisma.report.count({ where: { status: { in: ['OPEN', 'REVIEWED'] } } }),
    prisma.chatSafetyEvent.count(),
  ]);

  return res.status(200).json({
    success: true,
    data: {
      stats: {
        totalUsers,
        bannedUsers,
        verifiedUsers,
        pendingPGs,
        totalPGs,
        pendingTrips,
        pendingPosts,
        openReports,
        safetyEvents,
        totalPendingModeration: pendingPGs + pendingTrips + pendingPosts,
      },
    },
  });
});

/**
 * @desc    Fetch moderation queue (PGs, Trips, Community Posts, Reports, Safety Events)
 * @route   GET /api/v1/admin/moderation
 * @access  Admin
 */
const getModerationQueue = asyncHandler(async (req, res) => {
  const statusFilter = req.query.status;
  const pgWhere = statusFilter ? { moderationStatus: statusFilter } : {};
  const { page, limit, skip } = getPaginationParams(req.query);

  const [pgs, trips, posts, reports, safetyEvents] = await prisma.$transaction([
    prisma.pG.findMany({
      where: pgWhere,
      orderBy: [{ moderationStatus: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: limit,
      include: { owner: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.trip.findMany({
      where: pgWhere,
      orderBy: [{ moderationStatus: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: limit,
      include: { host: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.communityPost.findMany({
      where: pgWhere,
      orderBy: [{ moderationStatus: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: limit,
      include: {
        author: { select: PUBLIC_USER_SELECT },
        community: { select: { id: true, name: true } },
      },
    }),
    prisma.report.findMany({
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: limit,
      include: { reporter: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.chatSafetyEvent.findMany({
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: { user: { select: { id: true, name: true, email: true, warningCount: true, isBanned: true } } },
    }),
  ]);

  return res.status(200).json({
    success: true,
    data: { pgs, trips, posts, reports, safetyEvents },
    pagination: buildPaginationMeta(page, limit, Math.max(pgs.length, trips.length, posts.length, reports.length, safetyEvents.length) + skip),
  });
});

/**
 * @desc    Approve/Reject or toggle Verified badge on a PG listing
 * @route   PATCH /api/v1/admin/pgs/:id/moderate
 * @access  Admin
 */
const moderatePG = asyncHandler(async (req, res, next) => {
  const existing = await prisma.pG.findUnique({
    where: { id: req.params.id },
    select: { id: true, title: true, ownerId: true, isVerified: true },
  });

  if (!existing) {
    return next(new AppError('PG listing not found.', 404));
  }

  const data = {};
  if (req.body.moderationStatus !== undefined) {
    data.moderationStatus = req.body.moderationStatus;
    if (req.body.moderationStatus === 'APPROVED') {
      data.rejectionReason = null;
      data.lastVerifiedAt = new Date();
    } else if (req.body.moderationStatus === 'REJECTED') {
      data.rejectionReason = req.body.rejectionReason || 'Did not meet listing quality guidelines.';
    }
  }
  if (req.body.isVerified !== undefined) {
    data.isVerified = req.body.isVerified;
    if (req.body.isVerified) data.lastVerifiedAt = new Date();
  }

  const pg = await prisma.pG.update({
    where: { id: existing.id },
    data,
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  await Promise.all([
    cacheInvalidatePattern('jr:pgs:*'),
    cacheInvalidatePattern('jr:discover:city:*'),
  ]);

  if (req.body.moderationStatus === 'APPROVED') {
    await createNotification(prisma, {
      userId: existing.ownerId,
      type: 'MODERATION_APPROVED',
      title: 'Listing approved!',
      message: `Your listing "${existing.title}" is now live on JhoomRahi.`,
      link: `/stay/detail.html?id=${existing.id}`,
    });
  } else if (req.body.moderationStatus === 'REJECTED') {
    await createNotification(prisma, {
      userId: existing.ownerId,
      type: 'MODERATION_REJECTED',
      title: 'Listing needs updates',
      message: `Your listing "${existing.title}" was rejected: ${data.rejectionReason}`,
      link: `/stay/post.html?edit=${existing.id}`,
    });
  } else if (req.body.isVerified === true && !existing.isVerified) {
    await createNotification(prisma, {
      userId: existing.ownerId,
      type: 'VERIFICATION_GRANTED',
      title: 'Verified badge granted!',
      message: `Your listing "${existing.title}" has received the JhoomRahi Verified badge.`,
      link: `/stay/detail.html?id=${existing.id}`,
    });
  }

  return res.status(200).json({
    success: true,
    message: 'PG moderation status updated.',
    data: { pg },
  });
});

/**
 * @desc    Approve/Reject a Trip
 * @route   PATCH /api/v1/admin/trips/:id/moderate
 * @access  Admin
 */
const moderateTrip = asyncHandler(async (req, res, next) => {
  const existing = await prisma.trip.findUnique({
    where: { id: req.params.id },
    select: { id: true, title: true, hostId: true },
  });
  if (!existing) return next(new AppError('Trip not found.', 404));

  const data = {
    ...(req.body.moderationStatus ? { moderationStatus: req.body.moderationStatus } : {}),
    rejectionReason:
      req.body.moderationStatus === 'REJECTED'
        ? req.body.rejectionReason || 'Violates community travel guidelines.'
        : null,
  };
  if (req.body.moderationStatus === 'APPROVED') data.lastVerifiedAt = new Date();

  const trip = await prisma.trip.update({
    where: { id: existing.id },
    data,
    include: { host: { select: PUBLIC_USER_SELECT } },
  });

  if (req.body.moderationStatus === 'APPROVED' || req.body.moderationStatus === 'REJECTED') {
    await createNotification(prisma, {
      userId: existing.hostId,
      type: req.body.moderationStatus === 'APPROVED' ? 'MODERATION_APPROVED' : 'MODERATION_REJECTED',
      title: req.body.moderationStatus === 'APPROVED' ? 'Trip approved!' : 'Trip rejected',
      message:
        req.body.moderationStatus === 'APPROVED'
          ? `Your trip "${existing.title}" is now visible to travelers.`
          : `Your trip "${existing.title}" was rejected: ${data.rejectionReason}`,
      link: `/travel/detail.html?id=${existing.id}`,
    });
  }

  return res.status(200).json({
    success: true,
    message: 'Trip moderation status updated.',
    data: { trip },
  });
});

/**
 * @desc    Approve/Reject a Community Post
 * @route   PATCH /api/v1/admin/posts/:id/moderate
 * @access  Admin
 */
const moderatePost = asyncHandler(async (req, res, next) => {
  const existing = await prisma.communityPost.findUnique({
    where: { id: req.params.id },
    select: { id: true, authorId: true },
  });
  if (!existing) return next(new AppError('Community post not found.', 404));

  const post = await prisma.communityPost.update({
    where: { id: existing.id },
    data: {
      ...(req.body.moderationStatus ? { moderationStatus: req.body.moderationStatus } : {}),
      rejectionReason:
        req.body.moderationStatus === 'REJECTED'
          ? req.body.rejectionReason || 'Removed by moderation.'
          : null,
    },
    include: { author: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    message: 'Post moderation status updated.',
    data: { post },
  });
});

/**
 * @desc    Update/resolve a safety report (optionally banning target user)
 * @route   PATCH /api/v1/admin/reports/:id
 * @access  Admin
 */
const updateReport = asyncHandler(async (req, res, next) => {
  const existing = await prisma.report.findUnique({
    where: { id: req.params.id },
    select: { id: true, targetType: true, targetId: true, reason: true },
  });
  if (!existing) return next(new AppError('Report not found.', 404));

  const report = await prisma.report.update({
    where: { id: existing.id },
    data: {
      status: req.body.status,
      adminNotes: req.body.adminNotes || null,
      resolvedById: req.user.id,
      resolvedAt: ['RESOLVED', 'DISMISSED'].includes(req.body.status) ? new Date() : null,
    },
  });

  if (req.body.banTargetUser && existing.targetType === 'USER') {
    await prisma.user.updateMany({
      where: { id: existing.targetId, role: { not: 'ADMIN' } },
      data: {
        isBanned: true,
        bannedAt: new Date(),
        banReason: req.body.adminNotes || `Suspended after report: ${existing.reason}`,
      },
    });
  }

  return res.status(200).json({
    success: true,
    message: 'Report updated.',
    data: { report },
  });
});

/**
 * @desc    List users for admin safety management
 * @route   GET /api/v1/admin/users
 * @access  Admin
 */
const getAdminUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPaginationParams(req.query);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const where = q
    ? {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { city: { contains: q, mode: 'insensitive' } },
        ],
      }
    : {};

  const [users, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ isBanned: 'desc' }, { warningCount: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        city: true,
        isVerified: true,
        trustScore: true,
        warningCount: true,
        isBanned: true,
        banReason: true,
        createdAt: true,
      },
    }),
    prisma.user.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { users },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Ban, unban, verify, or reset warnings for a user
 * @route   PATCH /api/v1/admin/users/:id/safety
 * @access  Admin
 */
const updateUserSafety = asyncHandler(async (req, res, next) => {
  const existing = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: { id: true, role: true },
  });
  if (!existing) return next(new AppError('User not found.', 404));
  if (existing.role === 'ADMIN' && req.body.isBanned) {
    return next(new AppError('Cannot ban an admin account.', 400));
  }

  const data = {};
  if (req.body.isBanned !== undefined) {
    data.isBanned = req.body.isBanned;
    data.bannedAt = req.body.isBanned ? new Date() : null;
    data.banReason = req.body.isBanned
      ? req.body.banReason || 'Suspended by administrator.'
      : null;
  }
  if (req.body.isVerified !== undefined) {
    data.isVerified = req.body.isVerified;
  }
  if (req.body.resetWarnings) {
    data.warningCount = 0;
  }

  const user = await prisma.user.update({
    where: { id: existing.id },
    data,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isVerified: true,
      warningCount: true,
      isBanned: true,
      banReason: true,
    },
  });

  if (req.body.isVerified === true) {
    await createNotification(prisma, {
      userId: user.id,
      type: 'VERIFICATION_GRANTED',
      title: 'Profile verified!',
      message: 'Your JhoomRahi profile now displays a Verified badge.',
      link: `/user.html?id=${user.id}`,
    });
  }

  return res.status(200).json({
    success: true,
    message: 'User safety status updated.',
    data: { user },
  });
});

module.exports = {
  getAdminStats,
  getModerationQueue,
  moderatePG,
  moderateTrip,
  moderatePost,
  updateReport,
  getAdminUsers,
  updateUserSafety,
};
