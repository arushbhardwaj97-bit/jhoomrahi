const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { SAFE_USER_SELECT } = require('../middlewares/authMiddleware');
const { PUBLIC_USER_SELECT, sanitizePublicRole } = require('../utils/userSelect');
const { getBlockedUserIds, isBlockedBetween } = require('../utils/blocks');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { cacheGet, cacheSet, buildCacheKey, cacheInvalidatePattern } = require('../utils/cache');
const { processBodyImages } = require('../utils/uploadSecurity');

/**
 * Helper to build a viewer-relative connection state map for a list of target user IDs.
 */
async function buildConnectionStateMap(viewerId, targetUserIds) {
  const map = new Map();
  if (!viewerId || targetUserIds.length === 0) return map;

  const connections = await prisma.connection.findMany({
    where: {
      OR: [
        { senderId: viewerId, receiverId: { in: targetUserIds } },
        { receiverId: viewerId, senderId: { in: targetUserIds } },
      ],
    },
    select: {
      id: true,
      senderId: true,
      receiverId: true,
      status: true,
    },
  });

  for (const conn of connections) {
    const isSender = conn.senderId === viewerId;
    const otherId = isSender ? conn.receiverId : conn.senderId;
    let state = 'none';
    if (conn.status === 'ACCEPTED') state = 'connected';
    else if (conn.status === 'PENDING') state = isSender ? 'pending_sent' : 'pending_received';
    else if (conn.status === 'DECLINED') state = 'declined';

    map.set(otherId, {
      connectionId: conn.id,
      status: conn.status,
      state,
      direction: isSender ? 'sent' : 'received',
    });
  }

  return map;
}

/**
 * @desc    Search registered users by name/city/college (excluding current user & blocked users)
 * @route   GET /api/v1/users/search?q=name
 * @access  Private
 */
const searchUsers = asyncHandler(async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const blockedIds = await getBlockedUserIds(prisma, req.user.id);
  const excludedIds = [req.user.id, ...Array.from(blockedIds)];

  const where = {
    id: { notIn: excludedIds },
    isBanned: false,
  };

  if (query) {
    where.OR = [
      { name: { contains: query, mode: 'insensitive' } },
      { city: { contains: query, mode: 'insensitive' } },
      { college: { contains: query, mode: 'insensitive' } },
    ];
  }

  const users = await prisma.user.findMany({
    where,
    take: 25,
    orderBy: query ? { name: 'asc' } : { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      avatar: true,
      role: true,
      city: true,
      showCity: true,
      college: true,
      isVerified: true,
      trustScore: true,
      allowConnectionRequests: true,
    },
  });

  const connMap = await buildConnectionStateMap(
    req.user.id,
    users.map((u) => u.id)
  );

  const enriched = users.map((u) => {
    const conn = connMap.get(u.id) || { connectionId: null, status: null, state: 'none', direction: null };
    return {
      id: u.id,
      name: u.name,
      avatar: u.avatar,
      role: sanitizePublicRole(u.role),
      city: u.showCity ? u.city : null,
      college: u.college,
      isVerified: u.isVerified,
      trustScore: u.trustScore,
      allowConnectionRequests: u.allowConnectionRequests,
      connection: conn,
    };
  });

  return res.status(200).json({
    success: true,
    data: { users: enriched },
  });
});

/**
 * @desc    View any user's public profile (respecting privacy controls & blocks)
 * @route   GET /api/v1/users/:id
 * @access  Public (optionally authenticated for connection/block context)
 */
const getPublicUserProfile = asyncHandler(async (req, res, next) => {
  const targetId = req.params.id;
  const viewerId = req.user?.id || null;
  const isSelf = viewerId === targetId;
  const isAdmin = req.user?.role === 'ADMIN';

  const { page, limit, skip } = getPaginationParams(req.query);
  const cacheableAnon = !viewerId && page === 1 && !req.query.limit;
  const profileCacheKey = buildCacheKey('users:public', { id: targetId });

  if (cacheableAnon) {
    const cached = await cacheGet(profileCacheKey);
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      return res.status(200).json({ success: true, data: cached });
    }
  }

  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: {
      id: true,
      name: true,
      avatar: true,
      role: true,
      isVerified: true,
      trustScore: true,
      streakCount: true,
      city: true,
      college: true,
      bio: true,
      interests: true,
      isPrivate: true,
      showCity: true,
      showSaved: true,
      allowConnectionRequests: true,
      isBanned: true,
      createdAt: true,
    },
  });

  if (!target) {
    return next(new AppError('User profile not found.', 404));
  }

  let blockedByMe = false;
  let blockedByThem = false;
  let connection = { connectionId: null, status: null, state: 'none', direction: null };

  if (viewerId && !isSelf) {
    const blocks = await prisma.userBlock.findMany({
      where: {
        OR: [
          { blockerId: viewerId, blockedId: targetId },
          { blockerId: targetId, blockedId: viewerId },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    blockedByMe = blocks.some((b) => b.blockerId === viewerId);
    blockedByThem = blocks.some((b) => b.blockerId === targetId);

    if (!blockedByMe && !blockedByThem) {
      const connMap = await buildConnectionStateMap(viewerId, [targetId]);
      connection = connMap.get(targetId) || connection;
    } else {
      connection = { connectionId: null, status: null, state: 'blocked', direction: null };
    }
  }

  const canSeeFullProfile =
    isSelf ||
    isAdmin ||
    (!blockedByThem && (!target.isPrivate || connection.state === 'connected'));

  let ownedPGs = [];
  let hostedTrips = [];
  let roommateProfile = null;
  let connectionsList = [];
  let totalAcceptedConnections = 0;

  if (canSeeFullProfile && !target.isBanned) {
    const approvedFilter = isSelf || isAdmin ? {} : { moderationStatus: 'APPROVED' };
    const connWhere = {
      status: 'ACCEPTED',
      OR: [{ senderId: targetId }, { receiverId: targetId }],
    };

    const [pgs, trips, roommate, acceptedConns, acceptedCount] = await prisma.$transaction([
      prisma.pG.findMany({
        where: { ownerId: targetId, ...approvedFilter },
        take: 12,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          area: true,
          city: true,
          rent: true,
          images: true,
          isVerified: true,
          rating: true,
          isDemoData: true,
          dataSource: true,
          moderationStatus: true,
        },
      }),
      prisma.trip.findMany({
        where: { hostId: targetId, ...approvedFilter },
        take: 12,
        orderBy: { startDate: 'asc' },
        select: {
          id: true,
          title: true,
          destination: true,
          startDate: true,
          endDate: true,
          budget: true,
          coverImage: true,
          totalSlots: true,
          _count: { select: { participants: true } },
        },
      }),
      prisma.roommateProfile.findFirst({
        where: { userId: targetId, ...approvedFilter },
        select: {
          id: true,
          sleepHabit: true,
          foodHabit: true,
          cleanliness: true,
          budget: true,
          city: true,
          targetAreas: true,
          seekingGender: true,
          hasFlat: true,
          moveInDate: true,
          bio: true,
          hobbies: true,
        },
      }),
      prisma.connection.findMany({
        where: connWhere,
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          sender: { select: PUBLIC_USER_SELECT },
          receiver: { select: PUBLIC_USER_SELECT },
        },
      }),
      prisma.connection.count({ where: connWhere }),
    ]);

    ownedPGs = pgs;
    hostedTrips = trips;
    roommateProfile = roommate;
    totalAcceptedConnections = typeof acceptedCount === 'number' ? acceptedCount : acceptedConns.length;

    const peerUsers = acceptedConns.map((c) => (c.senderId === targetId ? c.receiver : c.sender));
    const viewerConnMap = viewerId
      ? await buildConnectionStateMap(
          viewerId,
          peerUsers.map((p) => p.id).filter((id) => id !== viewerId)
        )
      : new Map();

    connectionsList = peerUsers.map((peer) => ({
      ...peer,
      isSelf: peer.id === viewerId,
      connection:
        peer.id === viewerId
          ? { connectionId: null, status: null, state: 'self', direction: null }
          : viewerConnMap.get(peer.id) || {
              connectionId: null,
              status: null,
              state: 'none',
              direction: null,
            },
    }));
  }

  const responseData = {
    user: {
      id: target.id,
      name: target.name,
      avatar: target.avatar,
      role: sanitizePublicRole(target.role),
      isVerified: target.isVerified,
      trustScore: target.trustScore,
      streakCount: target.streakCount,
      city: isSelf || isAdmin || target.showCity ? target.city : null,
      college: canSeeFullProfile ? target.college : null,
      bio: canSeeFullProfile ? target.bio : null,
      interests: canSeeFullProfile ? target.interests : [],
      isPrivate: target.isPrivate,
      allowConnectionRequests: target.allowConnectionRequests,
      isBanned: target.isBanned,
      createdAt: target.createdAt,
    },
    isSelf,
    canSeeFullProfile,
    blockedByMe,
    blockedByThem,
    connection,
    ownedPGs,
    hostedTrips,
    roommateProfile,
    connections: connectionsList,
    counts: {
      pgs: ownedPGs.length,
      trips: hostedTrips.length,
      connections: totalAcceptedConnections,
    },
    connectionsPagination: buildPaginationMeta(page, limit, totalAcceptedConnections),
  };

  if (cacheableAnon && !target.isPrivate && !target.isBanned) {
    await cacheSet(profileCacheKey, responseData, 120);
    res.setHeader('X-Cache', 'MISS');
  }

  return res.status(200).json({
    success: true,
    data: responseData,
  });
});

/**
 * @desc    Update authenticated user's profile & privacy settings
 * @route   PUT /api/v1/users/me
 * @access  Private
 */
const updateMyProfile = asyncHandler(async (req, res) => {
  const cleanBody = await processBodyImages(req.body);
  const user = await prisma.user.update({
    where: { id: req.user.id },
    data: cleanBody,
    select: SAFE_USER_SELECT,
  });

  await cacheInvalidatePattern(`jr:users:public:*${encodeURIComponent(req.user.id)}*`);

  return res.status(200).json({
    success: true,
    message: 'Profile updated successfully.',
    data: { user },
  });
});

/**
 * @desc    List users blocked by the authenticated user
 * @route   GET /api/v1/users/blocked
 * @access  Private
 */
const getBlockedUsers = asyncHandler(async (req, res) => {
  const blocks = await prisma.userBlock.findMany({
    where: { blockerId: req.user.id },
    orderBy: { createdAt: 'desc' },
    include: {
      blocked: { select: PUBLIC_USER_SELECT },
    },
  });

  return res.status(200).json({
    success: true,
    data: {
      blockedUsers: blocks.map((b) => ({
        blockId: b.id,
        reason: b.reason,
        createdAt: b.createdAt,
        user: b.blocked,
      })),
    },
  });
});

/**
 * @desc    Block a user (also removes any existing connection between both users)
 * @route   POST /api/v1/users/:id/block
 * @access  Private
 */
const blockUser = asyncHandler(async (req, res, next) => {
  const targetId = req.params.id;
  if (targetId === req.user.id) {
    return next(new AppError('You cannot block yourself.', 400));
  }

  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, name: true },
  });
  if (!target) {
    return next(new AppError('Target user not found.', 404));
  }

  const existing = await prisma.userBlock.findUnique({
    where: { blockerId_blockedId: { blockerId: req.user.id, blockedId: targetId } },
    select: { id: true },
  });
  if (existing) {
    return res.status(200).json({
      success: true,
      message: `${target.name} is already blocked.`,
      data: { blocked: true, userId: targetId },
    });
  }

  await prisma.$transaction([
    prisma.userBlock.create({
      data: {
        blockerId: req.user.id,
        blockedId: targetId,
        reason: req.body?.reason || null,
      },
    }),
    prisma.connection.deleteMany({
      where: {
        OR: [
          { senderId: req.user.id, receiverId: targetId },
          { senderId: targetId, receiverId: req.user.id },
        ],
      },
    }),
  ]);

  return res.status(201).json({
    success: true,
    message: `${target.name} has been blocked.`,
    data: { blocked: true, userId: targetId },
  });
});

/**
 * @desc    Unblock a previously blocked user
 * @route   DELETE /api/v1/users/:id/block
 * @access  Private
 */
const unblockUser = asyncHandler(async (req, res, next) => {
  const targetId = req.params.id;
  const existing = await prisma.userBlock.findUnique({
    where: { blockerId_blockedId: { blockerId: req.user.id, blockedId: targetId } },
    select: { id: true },
  });

  if (!existing) {
    return next(new AppError('User is not blocked.', 404));
  }

  await prisma.userBlock.delete({ where: { id: existing.id } });

  return res.status(200).json({
    success: true,
    message: 'User unblocked successfully.',
    data: { blocked: false, userId: targetId },
  });
});

/**
 * Returns YYYY-MM-DD UTC date string for daily visit deduplication.
 */
function getVisitDayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/**
 * @desc    Record a profile visit for an authenticated non-self viewer (deduped per viewer per day)
 * @route   POST /api/v1/users/:id/visit
 * @access  Private
 */
const recordProfileVisit = asyncHandler(async (req, res, next) => {
  const targetId = req.params.id;
  const viewerId = req.user.id;

  if (targetId === viewerId) {
    return res.status(200).json({
      success: true,
      data: { recorded: false, reason: 'self_view' },
    });
  }

  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, isBanned: true },
  });

  if (!target || target.isBanned) {
    return next(new AppError('User profile not found.', 404));
  }

  // Respect blocks strictly — blocked interactions neither record nor leak existence
  if (await isBlockedBetween(prisma, viewerId, targetId)) {
    return res.status(200).json({
      success: true,
      data: { recorded: false, reason: 'blocked' },
    });
  }

  const visitDay = getVisitDayKey();

  const existing = await prisma.profileVisit.findUnique({
    where: {
      viewerId_viewedUserId_visitDay: {
        viewerId,
        viewedUserId: targetId,
        visitDay,
      },
    },
    select: { id: true },
  });

  if (existing) {
    return res.status(200).json({
      success: true,
      data: { recorded: false, deduped: true, visitDay },
    });
  }

  await prisma.profileVisit.upsert({
    where: {
      viewerId_viewedUserId_visitDay: {
        viewerId,
        viewedUserId: targetId,
        visitDay,
      },
    },
    update: { visitedAt: new Date() },
    create: {
      viewerId,
      viewedUserId: targetId,
      visitDay,
    },
  });

  return res.status(201).json({
    success: true,
    data: { recorded: true, deduped: false, visitDay },
  });
});

/**
 * @desc    Get profile view count and recent visitors for the authenticated user
 *          (respects blocks, bans, viewer privacy `isPrivate`, and masks ADMIN role)
 * @route   GET /api/v1/users/me/visits
 * @access  Private
 */
const getMyProfileVisits = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { page, limit, skip } = getPaginationParams(req.query);
  const blockedIds = await getBlockedUserIds(prisma, userId);
  const blockedList = Array.from(blockedIds);

  const visibleWhere = {
    viewedUserId: userId,
    ...(blockedList.length > 0 ? { viewerId: { notIn: blockedList } } : {}),
    viewer: {
      isBanned: false,
      isPrivate: false,
    },
  };

  const countWhere = {
    viewedUserId: userId,
    ...(blockedList.length > 0 ? { viewerId: { notIn: blockedList } } : {}),
    viewer: {
      isBanned: false,
    },
  };

  const [visits, visibleTotal, totalVisits, distinctViewerRows] = await prisma.$transaction([
    prisma.profileVisit.findMany({
      where: visibleWhere,
      skip,
      take: limit,
      orderBy: { visitedAt: 'desc' },
      include: {
        viewer: {
          select: {
            ...PUBLIC_USER_SELECT,
            role: true,
            city: true,
            showCity: true,
            isPrivate: true,
          },
        },
      },
    }),
    prisma.profileVisit.count({ where: visibleWhere }),
    prisma.profileVisit.count({ where: countWhere }),
    prisma.profileVisit.findMany({
      where: countWhere,
      distinct: ['viewerId'],
      select: { viewerId: true },
    }),
  ]);

  const hiddenPrivateViews = Math.max(0, totalVisits - visibleTotal);

  const viewerIds = visits.map((v) => v.viewerId);
  const connMap = await buildConnectionStateMap(userId, viewerIds);

  const recentVisitors = visits.map((v) => {
    const viewer = v.viewer || {};
    return {
      id: v.id,
      visitDay: v.visitDay,
      visitedAt: v.visitedAt,
      viewer: {
        id: viewer.id,
        name: viewer.name,
        avatar: viewer.avatar,
        role: sanitizePublicRole(viewer.role),
        city: viewer.showCity ? viewer.city : null,
        isVerified: Boolean(viewer.isVerified),
        trustScore: viewer.trustScore ?? 50,
      },
      connection: connMap.get(viewer.id) || {
        connectionId: null,
        status: null,
        state: 'none',
        direction: null,
      },
    };
  });

  return res.status(200).json({
    success: true,
    data: {
      totalVisits,
      uniqueViewers: Array.isArray(distinctViewerRows) ? distinctViewerRows.length : 0,
      hiddenPrivateViews,
      recentVisitors,
    },
    pagination: buildPaginationMeta(page, limit, visibleTotal),
  });
});

module.exports = {
  searchUsers,
  getPublicUserProfile,
  updateMyProfile,
  getBlockedUsers,
  blockUser,
  unblockUser,
  recordProfileVisit,
  getMyProfileVisits,
  getVisitDayKey,
  buildConnectionStateMap,
  isBlockedBetween,
};
