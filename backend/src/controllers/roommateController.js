const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { assertOwnerOrAdmin } = require('../utils/ownership');

const SORT_MAP = {
  newest: { createdAt: 'desc' },
  budget_asc: { budget: 'asc' },
  budget_desc: { budget: 'desc' },
};

/**
 * @desc    List roommate profiles with pagination, search, and lifestyle filters
 * @route   GET /api/v1/roommates
 * @access  Public
 */
const getRoommates = asyncHandler(async (req, res) => {
  const {
    search,
    city,
    minBudget,
    maxBudget,
    sleepHabit,
    foodHabit,
    cleanliness,
    seekingGender,
    hasFlat,
    sortBy,
  } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {
    moderationStatus: 'APPROVED',
  };

  if (city) where.city = { equals: city, mode: 'insensitive' };
  if (sleepHabit) where.sleepHabit = { equals: sleepHabit, mode: 'insensitive' };
  if (foodHabit) where.foodHabit = { equals: foodHabit, mode: 'insensitive' };
  if (cleanliness) where.cleanliness = { equals: cleanliness, mode: 'insensitive' };
  if (seekingGender) where.seekingGender = seekingGender;
  if (hasFlat !== undefined) where.hasFlat = hasFlat;

  if (minBudget !== undefined || maxBudget !== undefined) {
    where.budget = {
      ...(minBudget !== undefined ? { gte: minBudget } : {}),
      ...(maxBudget !== undefined ? { lte: maxBudget } : {}),
    };
  }

  if (search) {
    where.OR = [
      { city: { contains: search, mode: 'insensitive' } },
      { bio: { contains: search, mode: 'insensitive' } },
      { targetAreas: { has: search } },
      { user: { name: { contains: search, mode: 'insensitive' } } },
    ];
  }

  const [roommates, total] = await prisma.$transaction([
    prisma.roommateProfile.findMany({
      where,
      skip,
      take: limit,
      orderBy: SORT_MAP[sortBy] || SORT_MAP.newest,
      include: { user: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.roommateProfile.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { roommates },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Get the authenticated user's own roommate profile
 * @route   GET /api/v1/roommates/me
 * @access  Private
 */
const getMyRoommateProfile = asyncHandler(async (req, res, next) => {
  const roommate = await prisma.roommateProfile.findUnique({
    where: { userId: req.user.id },
    include: { user: { select: PUBLIC_USER_SELECT } },
  });

  if (!roommate) {
    return next(new AppError('You have not created a roommate profile yet.', 404));
  }

  return res.status(200).json({
    success: true,
    data: { roommate },
  });
});

/**
 * @desc    Get single roommate profile by ID
 * @route   GET /api/v1/roommates/:id
 * @access  Public
 */
const getRoommateById = asyncHandler(async (req, res, next) => {
  const roommate = await prisma.roommateProfile.findUnique({
    where: { id: req.params.id },
    include: { user: { select: PUBLIC_USER_SELECT } },
  });

  if (!roommate) {
    return next(new AppError('Roommate profile not found.', 404));
  }

  return res.status(200).json({
    success: true,
    data: { roommate },
  });
});

/**
 * @desc    Create roommate profile (one per user)
 * @route   POST /api/v1/roommates
 * @access  Private
 */
const createRoommateProfile = asyncHandler(async (req, res, next) => {
  const existing = await prisma.roommateProfile.findUnique({
    where: { userId: req.user.id },
    select: { id: true },
  });

  if (existing) {
    return next(
      new AppError('You already have a roommate profile. Update it instead.', 409)
    );
  }

  const roommate = await prisma.roommateProfile.create({
    data: {
      ...req.body,
      userId: req.user.id,
    },
    include: { user: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(201).json({
    success: true,
    message: 'Roommate profile created successfully.',
    data: { roommate },
  });
});

/**
 * @desc    Update roommate profile (BOLA: owner or ADMIN)
 * @route   PUT /api/v1/roommates/:id
 * @access  Private
 */
const updateRoommateProfile = asyncHandler(async (req, res, next) => {
  const existing = await prisma.roommateProfile.findUnique({
    where: { id: req.params.id },
    select: { id: true, userId: true },
  });

  if (!existing) {
    return next(new AppError('Roommate profile not found.', 404));
  }

  assertOwnerOrAdmin(existing.userId, req.user, 'roommate profile');

  const roommate = await prisma.roommateProfile.update({
    where: { id: req.params.id },
    data: req.body,
    include: { user: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    message: 'Roommate profile updated successfully.',
    data: { roommate },
  });
});

/**
 * @desc    Delete roommate profile (BOLA: owner or ADMIN)
 * @route   DELETE /api/v1/roommates/:id
 * @access  Private
 */
const deleteRoommateProfile = asyncHandler(async (req, res, next) => {
  const existing = await prisma.roommateProfile.findUnique({
    where: { id: req.params.id },
    select: { id: true, userId: true },
  });

  if (!existing) {
    return next(new AppError('Roommate profile not found.', 404));
  }

  assertOwnerOrAdmin(existing.userId, req.user, 'roommate profile');

  await prisma.roommateProfile.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'Roommate profile deleted successfully.',
  });
});

module.exports = {
  getRoommates,
  getMyRoommateProfile,
  getRoommateById,
  createRoommateProfile,
  updateRoommateProfile,
  deleteRoommateProfile,
};
