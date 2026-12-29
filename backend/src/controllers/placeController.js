const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { isGooglePlacesConfigured, fetchPlacesFromGoogle } = require('../utils/placesProvider');
const { getOrSetCache, buildCacheKey } = require('../utils/cache');

const SORT_MAP = {
  rank: [{ ratingPct: 'desc' }, { popularity: 'desc' }, { upvotes: 'desc' }],
  rating: [{ ratingPct: 'desc' }, { upvotes: 'desc' }],
  popular: [{ popularity: 'desc' }, { upvotes: 'desc' }],
  recent: [{ recencyDays: 'asc' }, { updatedAt: 'desc' }],
  newest: [{ createdAt: 'desc' }],
};

/**
 * Attaches the authenticated user's persisted vote ('up' | 'down' | null) to each place.
 */
const attachUserVotes = async (places, userId) => {
  if (!userId || places.length === 0) {
    return places.map((place) => ({ ...place, userVote: null }));
  }

  const votes = await prisma.placeVote.findMany({
    where: {
      userId,
      placeId: { in: places.map((p) => p.id) },
    },
    select: { placeId: true, voteType: true },
  });

  const voteMap = new Map(votes.map((v) => [v.placeId, v.voteType]));
  return places.map((place) => ({
    ...place,
    userVote: voteMap.get(place.id) || null,
  }));
};

/**
 * @desc    List Discover places with category, city, search, priceLevel, tag filters and pagination
 * @route   GET /api/v1/discover/places
 * @access  Public (optionally authenticated for persisted userVote)
 */
const getPlaces = asyncHandler(async (req, res) => {
  const { category, city, search, priceLevel, tag, sortBy } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {};

  if (category && category !== 'all') {
    where.category = { equals: category, mode: 'insensitive' };
  }

  if (city && city.toLowerCase() !== 'all') {
    where.city = { equals: city, mode: 'insensitive' };
  }

  if (priceLevel !== undefined) {
    where.priceLevel = priceLevel;
  }

  if (tag && tag.toLowerCase() !== 'all') {
    where.tags = { has: tag };
  }

  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { area: { contains: search, mode: 'insensitive' } },
      { city: { contains: search, mode: 'insensitive' } },
      { tagline: { contains: search, mode: 'insensitive' } },
      { description: { contains: search, mode: 'insensitive' } },
      { tags: { has: search } },
    ];
  }

  const [rawPlaces, total] = await prisma.$transaction([
    prisma.place.findMany({
      where,
      skip,
      take: limit,
      orderBy: SORT_MAP[sortBy] || SORT_MAP.rank,
    }),
    prisma.place.count({ where }),
  ]);

  const places = await attachUserVotes(rawPlaces, req.user?.id);

  return res.status(200).json({
    success: true,
    data: { places },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    List top trending Discover places across categories
 * @route   GET /api/v1/discover/trending
 * @access  Public
 */
const getTrendingPlaces = asyncHandler(async (req, res) => {
  const { value: rawPlaces, hit } = await getOrSetCache('discover:trending', 180, () =>
    prisma.place.findMany({
      take: 6,
      orderBy: [{ popularity: 'desc' }, { ratingPct: 'desc' }, { upvotes: 'desc' }],
    })
  );

  const places = await attachUserVotes(rawPlaces, req.user?.id);
  res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');

  return res.status(200).json({
    success: true,
    data: { places },
  });
});

/**
 * @desc    Get single Discover place by ID
 * @route   GET /api/v1/discover/places/:id
 * @access  Public (optionally authenticated for persisted userVote)
 */
const getPlaceById = asyncHandler(async (req, res, next) => {
  const place = await prisma.place.findUnique({
    where: { id: req.params.id },
  });

  if (!place) {
    return next(new AppError('Place not found.', 404));
  }

  const [enrichedPlace] = await attachUserVotes([place], req.user?.id);

  return res.status(200).json({
    success: true,
    data: { place: enrichedPlace },
  });
});

/**
 * Computes next upvote/downvote counts and resulting user vote when toggling or switching.
 */
const computeNextVoteState = (currentUpvotes, currentDownvotes, existingVote, incomingVote) => {
  let upvotes = currentUpvotes;
  let downvotes = currentDownvotes;
  let nextVote = incomingVote;

  if (existingVote === incomingVote) {
    // Toggle off existing vote
    if (incomingVote === 'up') upvotes = Math.max(0, upvotes - 1);
    if (incomingVote === 'down') downvotes = Math.max(0, downvotes - 1);
    nextVote = null;
  } else {
    // Undo prior vote if switching sides
    if (existingVote === 'up') upvotes = Math.max(0, upvotes - 1);
    if (existingVote === 'down') downvotes = Math.max(0, downvotes - 1);

    if (incomingVote === 'up') upvotes += 1;
    if (incomingVote === 'down') downvotes += 1;
    nextVote = incomingVote;
  }

  return { upvotes, downvotes, nextVote };
};

/**
 * @desc    Upvote or downvote a Discover place (supports toggle & vote switching)
 * @route   POST /api/v1/discover/places/:id/vote
 * @access  Public (persists per-user vote record when authenticated)
 */
const votePlace = asyncHandler(async (req, res) => {
  const { voteType, previousVote } = req.body;
  const placeId = req.params.id;
  const userId = req.user?.id || null;

  const result = await prisma.$transaction(async (tx) => {
    const place = await tx.place.findUnique({
      where: { id: placeId },
      select: { id: true, upvotes: true, downvotes: true },
    });

    if (!place) {
      throw new AppError('Place not found.', 404);
    }

    let existingVote = previousVote;

    if (userId) {
      const storedVote = await tx.placeVote.findUnique({
        where: { userId_placeId: { userId, placeId } },
        select: { id: true, voteType: true },
      });
      existingVote = storedVote ? storedVote.voteType : null;

      const nextState = computeNextVoteState(
        place.upvotes,
        place.downvotes,
        existingVote,
        voteType
      );

      if (nextState.nextVote === null && storedVote) {
        await tx.placeVote.delete({ where: { id: storedVote.id } });
      } else if (storedVote) {
        await tx.placeVote.update({
          where: { id: storedVote.id },
          data: { voteType: nextState.nextVote },
        });
      } else if (nextState.nextVote !== null) {
        await tx.placeVote.create({
          data: { userId, placeId, voteType: nextState.nextVote },
        });
      }

      const updatedPlace = await tx.place.update({
        where: { id: placeId },
        data: { upvotes: nextState.upvotes, downvotes: nextState.downvotes },
      });

      return {
        place: { ...updatedPlace, userVote: nextState.nextVote },
        userVote: nextState.nextVote,
      };
    }

    const nextState = computeNextVoteState(
      place.upvotes,
      place.downvotes,
      existingVote,
      voteType
    );

    const updatedPlace = await tx.place.update({
      where: { id: placeId },
      data: { upvotes: nextState.upvotes, downvotes: nextState.downvotes },
    });

    return {
      place: { ...updatedPlace, userVote: nextState.nextVote },
      userVote: nextState.nextVote,
    };
  });

  const actionMessage =
    result.userVote === 'up'
      ? 'Place upvoted successfully.'
      : result.userVote === 'down'
      ? 'Place downvoted successfully.'
      : 'Vote removed successfully.';

  return res.status(200).json({
    success: true,
    message: actionMessage,
    data: result,
  });
});

/**
 * @desc    List real Indian cities with localities count, colleges count, and provenance metadata
 * @route   GET /api/v1/discover/cities
 * @access  Public
 */
const getCities = asyncHandler(async (req, res) => {
  const { value: cities, hit } = await getOrSetCache('discover:cities', 600, () =>
    prisma.city.findMany({
      orderBy: { name: 'asc' },
      include: {
        localities: { orderBy: { name: 'asc' } },
        colleges: { orderBy: { name: 'asc' } },
        _count: { select: { localities: true, colleges: true } },
      },
    })
  );

  res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');

  return res.status(200).json({
    success: true,
    data: {
      cities,
      meta: {
        totalCities: cities.length,
        livePlacesEnabled: isGooglePlacesConfigured(),
        note: isGooglePlacesConfigured()
          ? 'Live Google Places API integration enabled.'
          : 'Serving curated public reference data. Configure GOOGLE_MAPS_API_KEY for live Google Places enrichment.',
      },
    },
  });
});

/**
 * @desc    Get detailed city guide by slug (localities, colleges, top places, PG counts)
 * @route   GET /api/v1/discover/cities/:slug
 * @access  Public
 */
const getCityBySlug = asyncHandler(async (req, res, next) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const cacheKey = buildCacheKey('discover:city', { slug });

  const { value: cachedPayload, hit } = await getOrSetCache(cacheKey, 300, async () => {
    const city = await prisma.city.findUnique({
      where: { slug },
      include: {
        localities: { orderBy: { name: 'asc' } },
        colleges: { orderBy: { name: 'asc' } },
      },
    });

    if (!city) {
      return null;
    }

    const [places, pgCount, tripCount] = await prisma.$transaction([
      prisma.place.findMany({
        where: { city: { equals: city.name, mode: 'insensitive' } },
        take: 12,
        orderBy: [{ ratingPct: 'desc' }, { popularity: 'desc' }],
      }),
      prisma.pG.count({
        where: { city: { equals: city.name, mode: 'insensitive' }, moderationStatus: 'APPROVED' },
      }),
      prisma.trip.count({
        where: {
          OR: [
            { originCity: { equals: city.name, mode: 'insensitive' } },
            { destination: { contains: city.name, mode: 'insensitive' } },
          ],
          moderationStatus: 'APPROVED',
        },
      }),
    ]);

    return {
      city,
      places,
      stats: { pgCount, tripCount, placeCount: places.length },
    };
  });

  if (!cachedPayload) {
    return next(new AppError('City guide not found.', 404));
  }

  res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');

  return res.status(200).json({
    success: true,
    data: cachedPayload,
  });
});

/**
 * @desc    Query live Google Places API if configured, otherwise clearly disclose fallback
 * @route   GET /api/v1/discover/live-places?q=...
 * @access  Public
 */
const searchLivePlaces = asyncHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q) {
    return res.status(400).json({
      success: false,
      status: 'fail',
      message: 'Query parameter q is required.',
    });
  }

  if (!isGooglePlacesConfigured()) {
    return res.status(200).json({
      success: true,
      data: {
        liveAvailable: false,
        dataSource: 'curated_seed',
        isDemoData: true,
        places: [],
        message: 'GOOGLE_MAPS_API_KEY is not configured; using clearly labeled curated catalog data.',
      },
    });
  }

  const places = await fetchPlacesFromGoogle({ textQuery: q, maxResultCount: 10 });
  if (places === null) {
    return res.status(200).json({
      success: true,
      data: {
        liveAvailable: false,
        fallbackReason: 'upstream_circuit_open',
        dataSource: 'curated_seed',
        isDemoData: true,
        places: [],
        message: 'Live Google Places API is temporarily unavailable; serving curated catalog fallback.',
      },
    });
  }
  return res.status(200).json({
    success: true,
    data: {
      liveAvailable: true,
      dataSource: 'google_places',
      isDemoData: false,
      places,
    },
  });
});

module.exports = {
  getPlaces,
  getTrendingPlaces,
  getPlaceById,
  votePlace,
  getCities,
  getCityBySlug,
  searchLivePlaces,
};
