const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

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
  const reports = await prisma.report.findMany({
    where: { reporterId: req.user.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  return res.status(200).json({
    success: true,
    data: { reports },
  });
});

module.exports = {
  createReport,
  getMyReports,
};
