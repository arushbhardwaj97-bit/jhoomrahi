const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');

/**
 * @desc    Submit a safety/content report (user, listing, trip, roommate, post, message)
 * @route   POST /api/v1/reports
 * @access  Private
 */
const createReport = asyncHandler(async (req, res, next) => {
  const { targetType, targetId, reason, details } = req.body;

  if (targetType === 'USER' && targetId === req.user.id) {
    return next(new AppError('You cannot report yourself.', 400));
  }

  const report = await prisma.report.create({
    data: {
      targetType,
      targetId,
      reason,
      details: details || null,
      reporterId: req.user.id,
      status: 'OPEN',
    },
  });

  return res.status(201).json({
    success: true,
    message: 'Report submitted. Our safety team will review it shortly.',
    data: { report },
  });
});

/**
 * @desc    List reports filed by the authenticated user
 * @route   GET /api/v1/reports/mine
 * @access  Private
 */
const getMyReports = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPaginationParams(req.query);
  const where = { reporterId: req.user.id };

  const [reports, total] = await prisma.$transaction([
    prisma.report.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.report.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { reports },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

module.exports = {
  createReport,
  getMyReports,
};
