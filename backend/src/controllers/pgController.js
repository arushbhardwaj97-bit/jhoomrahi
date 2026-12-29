const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { assertOwnerOrAdmin } = require('../utils/ownership');
const { calculateDistanceKm, isValidLatLng } = require('../utils/geo');

const normalizePgInput = (body = {}) => {
  const { image, ...rest } = body;
  if (image) {
    rest.images = Array.isArray(rest.images) && rest.images.length > 0 ? rest.images : [image];
  }
  return rest;
};

const SORT_MAP = {
  newest: { createdAt: 'desc' },
  rent_asc: { rent: 'asc' },
  rent_desc: { rent: 'desc' },
  rating: { rating: 'desc' },
};

/**
 * @desc    List PGs with pagination, search, and multi-field filtering
 * @route   GET /api/v1/pgs
 * @access  Public
 */
const getPGs = asyncHandler(async (req, res) => {
  const {
    search,
    city,
    area,
    type,
    gender,
    minRent,
    maxRent,
    amenity,
    verifiedOnly,
    lat,
    lng,
    maxDistanceKm,
    sortBy,
  } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {
    moderationStatus: 'APPROVED',
  };

  if (city) where.city = { equals: city, mode: 'insensitive' };
  if (area) where.area = { contains: area, mode: 'insensitive' };
  if (type) where.type = { equals: type, mode: 'insensitive' };
  if (gender) where.gender = gender;
  if (verifiedOnly !== undefined) where.isVerified = verifiedOnly;
  if (amenity) where.amenities = { has: amenity };

  if (minRent !== undefined || maxRent !== undefined) {
    where.rent = {
      ...(minRent !== undefined ? { gte: minRent } : {}),
      ...(maxRent !== undefined ? { lte: maxRent } : {}),
    };
  }

  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { tagline: { contains: search, mode: 'insensitive' } },
      { area: { contains: search, mode: 'insensitive' } },
      { city: { contains: search, mode: 'insensitive' } },
      { nearbyColleges: { has: search } },
    ];
  }

  const hasOrigin = isValidLatLng(lat, lng);
  const needsGeoPostSort = hasOrigin && (sortBy === 'distance' || maxDistanceKm !== undefined);

  if (needsGeoPostSort) {
    const allPgs = await prisma.pG.findMany({
      where,
      orderBy: SORT_MAP.newest,
      include: { owner: { select: PUBLIC_USER_SELECT } },
    });

    let enriched = allPgs.map((pg) => ({
      ...pg,
      distanceKm: calculateDistanceKm(lat, lng, pg.latitude, pg.longitude),
    }));

    if (maxDistanceKm !== undefined) {
      enriched = enriched.filter((pg) => pg.distanceKm !== null && pg.distanceKm <= maxDistanceKm);
    }

    if (sortBy === 'distance') {
      enriched.sort((a, b) => {
        if (a.distanceKm === null && b.distanceKm === null) return 0;
        if (a.distanceKm === null) return 1;
        if (b.distanceKm === null) return -1;
        return a.distanceKm - b.distanceKm;
      });
    }

    const total = enriched.length;
    const paginated = enriched.slice(skip, skip + limit);

    return res.status(200).json({
      success: true,
      data: { pgs: paginated },
      pagination: buildPaginationMeta(page, limit, total),
    });
  }

  const [rawPgs, total] = await prisma.$transaction([
    prisma.pG.findMany({
      where,
      skip,
      take: limit,
      orderBy: SORT_MAP[sortBy] || SORT_MAP.newest,
      include: { owner: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.pG.count({ where }),
  ]);

  const pgs = hasOrigin
    ? rawPgs.map((pg) => ({
        ...pg,
        distanceKm: calculateDistanceKm(lat, lng, pg.latitude, pg.longitude),
      }))
    : rawPgs.map((pg) => ({ ...pg, distanceKm: null }));

  return res.status(200).json({
    success: true,
    data: { pgs },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    List PGs created by the authenticated user (includes PENDING / REJECTED)
 * @route   GET /api/v1/pgs/mine
 * @access  Private
 */
const getMyPGs = asyncHandler(async (req, res) => {
  const pgs = await prisma.pG.findMany({
    where: { ownerId: req.user.id },
    orderBy: { createdAt: 'desc' },
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    data: { pgs },
  });
});

/**
 * @desc    Get single PG listing by ID
 * @route   GET /api/v1/pgs/:id
 * @access  Public
 */
const getPGById = asyncHandler(async (req, res, next) => {
  const pg = await prisma.pG.findUnique({
    where: { id: req.params.id },
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  if (!pg) {
    return next(new AppError('PG listing not found.', 404));
  }

  return res.status(200).json({
    success: true,
    data: { pg },
  });
});

/**
 * @desc    Create a new PG listing
 * @route   POST /api/v1/pgs
 * @access  Private
 */
const createPG = asyncHandler(async (req, res) => {
  const pgData = normalizePgInput(req.body);
  const isAdmin = req.user.role === 'ADMIN';
  const pg = await prisma.pG.create({
    data: {
      ...pgData,
      ownerId: req.user.id,
      dataSource: 'user_submitted',
      isDemoData: false,
      moderationStatus: isAdmin ? 'APPROVED' : 'PENDING',
      isVerified: isAdmin ? true : false,
      lastVerifiedAt: isAdmin ? new Date() : null,
    },
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(201).json({
    success: true,
    message: isAdmin
      ? 'PG listing published successfully.'
      : 'PG listing submitted and queued for verification.',
    data: { pg },
  });
});

/**
 * @desc    Update a PG listing (BOLA: owner or ADMIN)
 * @route   PUT /api/v1/pgs/:id
 * @access  Private
 */
const updatePG = asyncHandler(async (req, res, next) => {
  const existing = await prisma.pG.findUnique({
    where: { id: req.params.id },
    select: { id: true, ownerId: true },
  });

  if (!existing) {
    return next(new AppError('PG listing not found.', 404));
  }

  assertOwnerOrAdmin(existing.ownerId, req.user, 'PG listing');

  const pgData = normalizePgInput(req.body);

  const pg = await prisma.pG.update({
    where: { id: req.params.id },
    data: pgData,
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    message: 'PG listing updated successfully.',
    data: { pg },
  });
});

/**
 * @desc    Delete a PG listing (BOLA: owner or ADMIN)
 * @route   DELETE /api/v1/pgs/:id
 * @access  Private
 */
const deletePG = asyncHandler(async (req, res, next) => {
  const existing = await prisma.pG.findUnique({
    where: { id: req.params.id },
    select: { id: true, ownerId: true },
  });

  if (!existing) {
    return next(new AppError('PG listing not found.', 404));
  }

  assertOwnerOrAdmin(existing.ownerId, req.user, 'PG listing');

  await prisma.pG.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'PG listing deleted successfully.',
  });
});

/**
 * @desc    List PGs saved/shortlisted by the authenticated user
 * @route   GET /api/v1/pgs/saved
 * @access  Private
 */
const getSavedPGs = asyncHandler(async (req, res) => {
  const pgs = await prisma.pG.findMany({
    where: {
      savedBy: { some: { id: req.user.id } },
    },
    orderBy: { createdAt: 'desc' },
    include: { owner: { select: PUBLIC_USER_SELECT } },
  });

  return res.status(200).json({
    success: true,
    data: { pgs },
  });
});

/**
 * @desc    Save / shortlist a PG listing
 * @route   POST /api/v1/pgs/:id/save
 * @access  Private
 */
const savePG = asyncHandler(async (req, res, next) => {
  const existing = await prisma.pG.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });

  if (!existing) {
    return next(new AppError('PG listing not found.', 404));
  }

  await prisma.pG.update({
    where: { id: req.params.id },
    data: {
      savedBy: { connect: { id: req.user.id } },
    },
  });

  return res.status(200).json({
    success: true,
    message: 'PG saved to shortlist.',
    data: { pgId: req.params.id, saved: true },
  });
});

/**
 * @desc    Remove a PG listing from shortlist
 * @route   DELETE /api/v1/pgs/:id/save
 * @access  Private
 */
const unsavePG = asyncHandler(async (req, res, next) => {
  const existing = await prisma.pG.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });

  if (!existing) {
    return next(new AppError('PG listing not found.', 404));
  }

  await prisma.pG.update({
    where: { id: req.params.id },
    data: {
      savedBy: { disconnect: { id: req.user.id } },
    },
  });

  return res.status(200).json({
    success: true,
    message: 'PG removed from shortlist.',
    data: { pgId: req.params.id, saved: false },
  });
});

module.exports = {
  getPGs,
  getMyPGs,
  getPGById,
  getSavedPGs,
  savePG,
  unsavePG,
  createPG,
  updatePG,
  deletePG,
};
