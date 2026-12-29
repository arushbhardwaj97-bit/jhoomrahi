const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { assertOwnerOrAdmin } = require('../utils/ownership');
const { createNotification } = require('../utils/notifications');
const { processBodyImages } = require('../utils/uploadSecurity');

const normalizeTripInput = (body = {}) => {
  const { image, images, ...rest } = body;
  if (!rest.coverImage) {
    if (image) rest.coverImage = image;
    else if (Array.isArray(images) && images.length > 0) rest.coverImage = images[0];
  }
  return rest;
};

const SORT_MAP = {
  soonest: { startDate: 'asc' },
  newest: { createdAt: 'desc' },
  budget_asc: { budget: 'asc' },
  budget_desc: { budget: 'desc' },
};

/**
 * @desc    List trips with pagination, search, and filters
 * @route   GET /api/v1/trips
 * @access  Public
 */
const getTrips = asyncHandler(async (req, res) => {
  const { search, destination, originCity, vibe, maxBudget, startAfter, sortBy } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {
    moderationStatus: 'APPROVED',
  };

  if (destination) where.destination = { contains: destination, mode: 'insensitive' };
  if (originCity) where.originCity = { equals: originCity, mode: 'insensitive' };
  if (vibe) where.vibe = { contains: vibe, mode: 'insensitive' };
  if (maxBudget !== undefined) where.budget = { lte: maxBudget };
  if (startAfter) where.startDate = { gte: startAfter };

  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { destination: { contains: search, mode: 'insensitive' } },
      { originCity: { contains: search, mode: 'insensitive' } },
      { vibe: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [trips, total] = await prisma.$transaction([
    prisma.trip.findMany({
      where,
      skip,
      take: limit,
      orderBy: SORT_MAP[sortBy] || SORT_MAP.soonest,
      include: {
        host: { select: PUBLIC_USER_SELECT },
        participants: { select: PUBLIC_USER_SELECT },
        _count: { select: { participants: true } },
      },
    }),
    prisma.trip.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { trips },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    List trips joined or hosted by the authenticated user
 * @route   GET /api/v1/trips/joined
 * @access  Private
 */
const getJoinedTrips = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPaginationParams(req.query);
  const where = {
    OR: [
      { hostId: req.user.id },
      { participants: { some: { id: req.user.id } } },
    ],
  };

  const [trips, total] = await prisma.$transaction([
    prisma.trip.findMany({
      where,
      skip,
      take: limit,
      orderBy: { startDate: 'asc' },
      include: {
        host: { select: PUBLIC_USER_SELECT },
        participants: { select: PUBLIC_USER_SELECT },
        _count: { select: { participants: true } },
      },
    }),
    prisma.trip.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { trips },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Get trip details including host & squad participants
 * @route   GET /api/v1/trips/:id
 * @access  Public
 */
const getTripById = asyncHandler(async (req, res, next) => {
  const trip = await prisma.trip.findUnique({
    where: { id: req.params.id },
    include: {
      host: { select: PUBLIC_USER_SELECT },
      participants: { select: PUBLIC_USER_SELECT },
    },
  });

  if (!trip) {
    return next(new AppError('Trip not found.', 404));
  }

  return res.status(200).json({
    success: true,
    data: { trip },
  });
});

/**
 * @desc    Create a new trip (host is automatically added as first participant)
 * @route   POST /api/v1/trips
 * @access  Private
 */
const createTrip = asyncHandler(async (req, res) => {
  const tripData = await processBodyImages(normalizeTripInput(req.body));
  const trip = await prisma.trip.create({
    data: {
      ...tripData,
      hostId: req.user.id,
      participants: {
        connect: { id: req.user.id },
      },
    },
    include: {
      host: { select: PUBLIC_USER_SELECT },
      participants: { select: PUBLIC_USER_SELECT },
    },
  });

  return res.status(201).json({
    success: true,
    message: 'Trip created successfully.',
    data: { trip },
  });
});

/**
 * @desc    Update trip details (BOLA: host or ADMIN)
 * @route   PUT /api/v1/trips/:id
 * @access  Private
 */
const updateTrip = asyncHandler(async (req, res, next) => {
  const existing = await prisma.trip.findUnique({
    where: { id: req.params.id },
    select: { id: true, hostId: true, startDate: true, endDate: true },
  });

  if (!existing) {
    return next(new AppError('Trip not found.', 404));
  }

  assertOwnerOrAdmin(existing.hostId, req.user, 'trip');

  const nextStart = req.body.startDate || existing.startDate;
  const nextEnd = req.body.endDate || existing.endDate;
  if (nextEnd < nextStart) {
    return next(new AppError('End date must be on or after start date.', 400));
  }

  const tripData = await processBodyImages(normalizeTripInput(req.body));

  const trip = await prisma.trip.update({
    where: { id: req.params.id },
    data: tripData,
    include: {
      host: { select: PUBLIC_USER_SELECT },
      participants: { select: PUBLIC_USER_SELECT },
    },
  });

  return res.status(200).json({
    success: true,
    message: 'Trip updated successfully.',
    data: { trip },
  });
});

/**
 * @desc    Delete a trip (BOLA: host or ADMIN)
 * @route   DELETE /api/v1/trips/:id
 * @access  Private
 */
const deleteTrip = asyncHandler(async (req, res, next) => {
  const existing = await prisma.trip.findUnique({
    where: { id: req.params.id },
    select: { id: true, hostId: true },
  });

  if (!existing) {
    return next(new AppError('Trip not found.', 404));
  }

  assertOwnerOrAdmin(existing.hostId, req.user, 'trip');

  await prisma.trip.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'Trip deleted successfully.',
  });
});

/**
 * @desc    Join a trip squad (checks capacity atomically)
 * @route   POST /api/v1/trips/:id/join
 * @access  Private
 */
const joinTrip = asyncHandler(async (req, res, next) => {
  const trip = await prisma.$transaction(async (tx) => {
    const target = await tx.trip.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        totalSlots: true,
        participants: { select: { id: true } },
      },
    });

    if (!target) {
      throw new AppError('Trip not found.', 404);
    }

    const alreadyJoined = target.participants.some((p) => p.id === req.user.id);
    if (alreadyJoined) {
      throw new AppError('You are already part of this trip squad.', 409);
    }

    if (target.participants.length >= target.totalSlots) {
      throw new AppError('This trip squad is already full.', 400);
    }

    return tx.trip.update({
      where: { id: req.params.id },
      data: {
        participants: { connect: { id: req.user.id } },
      },
      include: {
        host: { select: PUBLIC_USER_SELECT },
        participants: { select: PUBLIC_USER_SELECT },
      },
    });
  });

  if (trip.hostId && trip.hostId !== req.user.id) {
    await createNotification(prisma, {
      userId: trip.hostId,
      type: 'TRIP_JOINED',
      title: 'New squad member joined!',
      message: `${req.user.name} joined your trip "${trip.title}".`,
      link: `/travel/detail.html?id=${trip.id}`,
      metadata: { tripId: trip.id, userId: req.user.id },
    });
  }

  return res.status(200).json({
    success: true,
    message: 'Joined trip squad successfully.',
    data: { trip },
  });
});

/**
 * @desc    Leave a trip squad
 * @route   DELETE /api/v1/trips/:id/leave
 * @access  Private
 */
const leaveTrip = asyncHandler(async (req, res, next) => {
  const trip = await prisma.$transaction(async (tx) => {
    const target = await tx.trip.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        hostId: true,
        participants: { select: { id: true } },
      },
    });

    if (!target) {
      throw new AppError('Trip not found.', 404);
    }

    if (target.hostId === req.user.id) {
      throw new AppError('Trip host cannot leave their own trip. Delete it instead.', 400);
    }

    const isMember = target.participants.some((p) => p.id === req.user.id);
    if (!isMember) {
      throw new AppError('You are not a participant of this trip.', 400);
    }

    return tx.trip.update({
      where: { id: req.params.id },
      data: {
        participants: { disconnect: { id: req.user.id } },
      },
      include: {
        host: { select: PUBLIC_USER_SELECT },
        participants: { select: PUBLIC_USER_SELECT },
      },
    });
  });

  return res.status(200).json({
    success: true,
    message: 'Left trip squad successfully.',
    data: { trip },
  });
});

module.exports = {
  getTrips,
  getJoinedTrips,
  getTripById,
  createTrip,
  updateTrip,
  deleteTrip,
  joinTrip,
  leaveTrip,
};
