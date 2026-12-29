const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { assertOwnerOrAdmin } = require('../utils/ownership');
const { processBodyImages } = require('../utils/uploadSecurity');
const { cacheInvalidatePattern } = require('../utils/cache');
const { createNotification } = require('../utils/notifications');

const SORT_MAP = {
  popular: { membersCount: 'desc' },
  newest: { createdAt: 'desc' },
  name: { name: 'asc' },
};

/**
 * @desc    List communities with pagination, search, and filters
 * @route   GET /api/v1/communities
 * @access  Public
 */
const getCommunities = asyncHandler(async (req, res) => {
  const { search, city, category, sortBy } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {};

  if (city) where.city = { equals: city, mode: 'insensitive' };
  if (category) where.category = { equals: category, mode: 'insensitive' };

  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { city: { contains: search, mode: 'insensitive' } },
      { category: { contains: search, mode: 'insensitive' } },
      { description: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [communities, total] = await prisma.$transaction([
    prisma.community.findMany({
      where,
      skip,
      take: limit,
      orderBy: SORT_MAP[sortBy] || SORT_MAP.popular,
      include: {
        creator: { select: PUBLIC_USER_SELECT },
        members: { select: { id: true } },
        posts: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: { author: { select: PUBLIC_USER_SELECT } },
        },
      },
    }),
    prisma.community.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { communities },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Get community by ID
 * @route   GET /api/v1/communities/:id
 * @access  Public
 */
const getCommunityById = asyncHandler(async (req, res, next) => {
  const community = await prisma.community.findUnique({
    where: { id: req.params.id },
    include: {
      creator: { select: PUBLIC_USER_SELECT },
      members: { select: PUBLIC_USER_SELECT, take: 25 },
      posts: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { author: { select: PUBLIC_USER_SELECT } },
      },
    },
  });

  if (!community) {
    return next(new AppError('Community not found.', 404));
  }

  return res.status(200).json({
    success: true,
    data: { community },
  });
});

/**
 * @desc    Create a new community (creator becomes first member)
 * @route   POST /api/v1/communities
 * @access  Private
 */
const createCommunity = asyncHandler(async (req, res) => {
  const cleanBody = await processBodyImages(req.body);
  const community = await prisma.community.create({
    data: {
      ...cleanBody,
      creatorId: req.user.id,
      membersCount: 1,
      members: {
        connect: { id: req.user.id },
      },
    },
    include: { creator: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(201).json({
    success: true,
    message: 'Community created successfully.',
    data: { community },
  });
});

/**
 * @desc    Update community details (BOLA: creatorId or ADMIN)
 * @route   PUT /api/v1/communities/:id
 * @access  Private
 */
const updateCommunity = asyncHandler(async (req, res, next) => {
  const existing = await prisma.community.findUnique({
    where: { id: req.params.id },
    select: { id: true, creatorId: true },
  });

  if (!existing) {
    return next(new AppError('Community not found.', 404));
  }

  assertOwnerOrAdmin(existing.creatorId, req.user, 'community');

  const community = await prisma.community.update({
    where: { id: req.params.id },
    data: req.body,
    include: { creator: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    message: 'Community updated successfully.',
    data: { community },
  });
});

/**
 * @desc    Delete community (BOLA: creatorId or ADMIN)
 * @route   DELETE /api/v1/communities/:id
 * @access  Private
 */
const deleteCommunity = asyncHandler(async (req, res, next) => {
  const existing = await prisma.community.findUnique({
    where: { id: req.params.id },
    select: { id: true, creatorId: true },
  });

  if (!existing) {
    return next(new AppError('Community not found.', 404));
  }

  assertOwnerOrAdmin(existing.creatorId, req.user, 'community');

  await prisma.community.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'Community deleted successfully.',
  });
});

/**
 * @desc    Join a community and atomically sync membersCount inside a transaction
 * @route   POST /api/v1/communities/:id/join
 * @access  Private
 */
const joinCommunity = asyncHandler(async (req, res) => {
  const community = await prisma.$transaction(async (tx) => {
    const target = await tx.community.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        members: { where: { id: req.user.id }, select: { id: true } },
      },
    });

    if (!target) {
      throw new AppError('Community not found.', 404);
    }

    if (target.members.length > 0) {
      throw new AppError('You are already a member of this community.', 409);
    }

    const updated = await tx.community.update({
      where: { id: req.params.id },
      data: {
        members: { connect: { id: req.user.id } },
      },
      include: {
        _count: { select: { members: true } },
      },
    });

    return tx.community.update({
      where: { id: req.params.id },
      data: { membersCount: updated._count.members },
      include: {
        creator: { select: PUBLIC_USER_SELECT },
        members: { select: { id: true } },
        posts: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: { author: { select: PUBLIC_USER_SELECT } },
        },
      },
    });
  });

  if (community.creatorId && community.creatorId !== req.user.id) {
    await createNotification(prisma, {
      userId: community.creatorId,
      type: 'SYSTEM',
      title: 'New community member',
      message: `${req.user.name} joined "${community.name}".`,
      link: `/community.html?id=${community.id}`,
      metadata: { communityId: community.id, userId: req.user.id },
    });
  }

  return res.status(200).json({
    success: true,
    message: 'Joined community successfully.',
    data: { community },
  });
});

/**
 * @desc    Leave a community and atomically sync membersCount inside a transaction
 * @route   DELETE /api/v1/communities/:id/leave
 * @access  Private
 */
const leaveCommunity = asyncHandler(async (req, res) => {
  const community = await prisma.$transaction(async (tx) => {
    const target = await tx.community.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        members: { where: { id: req.user.id }, select: { id: true } },
      },
    });

    if (!target) {
      throw new AppError('Community not found.', 404);
    }

    if (target.members.length === 0) {
      throw new AppError('You are not a member of this community.', 400);
    }

    const updated = await tx.community.update({
      where: { id: req.params.id },
      data: {
        members: { disconnect: { id: req.user.id } },
      },
      include: {
        _count: { select: { members: true } },
      },
    });

    return tx.community.update({
      where: { id: req.params.id },
      data: { membersCount: updated._count.members },
      include: {
        creator: { select: PUBLIC_USER_SELECT },
        members: { select: { id: true } },
        posts: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: { author: { select: PUBLIC_USER_SELECT } },
        },
      },
    });
  });

  return res.status(200).json({
    success: true,
    message: 'Left community successfully.',
    data: { community },
  });
});

/**
 * @desc    List posts in a community feed
 * @route   GET /api/v1/communities/:id/posts
 * @access  Public
 */
const getCommunityPosts = asyncHandler(async (req, res, next) => {
  const community = await prisma.community.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });

  if (!community) {
    return next(new AppError('Community not found.', 404));
  }

  const { page, limit, skip } = getPaginationParams(req.query);
  const where = { communityId: req.params.id, moderationStatus: 'APPROVED' };

  const [posts, total] = await prisma.$transaction([
    prisma.communityPost.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: { author: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.communityPost.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { posts },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Create a new post inside a community feed
 * @route   POST /api/v1/communities/:id/posts
 * @access  Private
 */
const createCommunityPost = asyncHandler(async (req, res, next) => {
  const community = await prisma.community.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });

  if (!community) {
    return next(new AppError('Community not found.', 404));
  }

  const cleanBody = await processBodyImages(req.body);
  const { content, tags, image, images } = cleanBody;
  const resolvedImage = image || (Array.isArray(images) && images.length > 0 ? images[0] : null);

  const post = await prisma.communityPost.create({
    data: {
      communityId: req.params.id,
      authorId: req.user.id,
      content,
      tags: Array.isArray(tags) ? tags : [],
      image: resolvedImage,
    },
    include: {
      author: { select: PUBLIC_USER_SELECT },
    },
  });
  await cacheInvalidatePattern(`jr:community:posts:*${req.params.id}*`);

  return res.status(201).json({
    success: true,
    message: 'Post published to community feed.',
    data: { post },
  });
});

/**
 * @desc    Increment or decrement likesCount on a community post
 * @route   POST /api/v1/communities/:id/posts/:postId/like
 * @access  Private
 */
const toggleCommunityPostLike = asyncHandler(async (req, res, next) => {
  const existing = await prisma.communityPost.findFirst({
    where: {
      id: req.params.postId,
      communityId: req.params.id,
    },
    select: { id: true, likesCount: true },
  });

  if (!existing) {
    return next(new AppError('Community post not found.', 404));
  }

  const action = req.body?.action === 'unlike' ? 'unlike' : 'like';
  const nextLikes = action === 'unlike' ? Math.max(0, existing.likesCount - 1) : existing.likesCount + 1;

  const post = await prisma.communityPost.update({
    where: { id: existing.id },
    data: { likesCount: nextLikes },
    include: { author: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    data: { post },
  });
});

/**
 * @desc    Update a community post (BOLA: author or ADMIN)
 * @route   PUT /api/v1/communities/:id/posts/:postId
 * @access  Private
 */
const updateCommunityPost = asyncHandler(async (req, res, next) => {
  const existing = await prisma.communityPost.findFirst({
    where: {
      id: req.params.postId,
      communityId: req.params.id,
    },
    select: { id: true, authorId: true },
  });

  if (!existing) {
    return next(new AppError('Community post not found.', 404));
  }

  assertOwnerOrAdmin(existing.authorId, req.user, 'community post');

  const cleanBody = await processBodyImages(req.body);
  const post = await prisma.communityPost.update({
    where: { id: existing.id },
    data: cleanBody,
    include: { author: { select: PUBLIC_USER_SELECT } },
  });
  await cacheInvalidatePattern(`jr:community:posts:*${req.params.id}*`);

  return res.status(200).json({
    success: true,
    message: 'Post updated successfully.',
    data: { post },
  });
});

/**
 * @desc    Delete a community post (BOLA: author or ADMIN)
 * @route   DELETE /api/v1/communities/:id/posts/:postId
 * @access  Private
 */
const deleteCommunityPost = asyncHandler(async (req, res, next) => {
  const existing = await prisma.communityPost.findFirst({
    where: {
      id: req.params.postId,
      communityId: req.params.id,
    },
    select: { id: true, authorId: true },
  });

  if (!existing) {
    return next(new AppError('Community post not found.', 404));
  }

  assertOwnerOrAdmin(existing.authorId, req.user, 'community post');

  await prisma.communityPost.delete({ where: { id: existing.id } });
  await cacheInvalidatePattern(`jr:community:posts:*${req.params.id}*`);

  return res.status(200).json({
    success: true,
    message: 'Post deleted successfully.',
  });
});

module.exports = {
  getCommunities,
  getCommunityById,
  createCommunity,
  updateCommunity,
  deleteCommunity,
  joinCommunity,
  leaveCommunity,
  getCommunityPosts,
  createCommunityPost,
  updateCommunityPost,
  deleteCommunityPost,
  toggleCommunityPostLike,
};
