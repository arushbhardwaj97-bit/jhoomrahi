const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { isBlockedBetween } = require('../utils/blocks');
const { createNotification } = require('../utils/notifications');

/**
 * @desc    List connections involving the authenticated user
 * @route   GET /api/v1/connections
 * @access  Private
 */
const getConnections = asyncHandler(async (req, res) => {
  const { status, direction } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {};

  if (direction === 'sent') {
    where.senderId = req.user.id;
  } else if (direction === 'received') {
    where.receiverId = req.user.id;
  } else {
    where.OR = [{ senderId: req.user.id }, { receiverId: req.user.id }];
  }

  if (status) {
    where.status = status;
  }

  const [connections, total] = await prisma.$transaction([
    prisma.connection.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: 'desc' },
      include: {
        sender: { select: PUBLIC_USER_SELECT },
        receiver: { select: PUBLIC_USER_SELECT },
      },
    }),
    prisma.connection.count({ where }),
  ]);

  const enrichedConnections = connections.map((c) => {
    const isSender = c.senderId === req.user.id;
    return {
      ...c,
      direction: isSender ? 'sent' : 'received',
      otherUser: isSender ? c.receiver : c.sender,
    };
  });

  return res.status(200).json({
    success: true,
    data: { connections: enrichedConnections },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Send a roommate/traveler connection request
 * @route   POST /api/v1/connections
 * @access  Private
 */
const sendConnectionRequest = asyncHandler(async (req, res, next) => {
  const { receiverId } = req.body;

  if (receiverId === req.user.id) {
    return next(new AppError('You cannot send a connection request to yourself.', 400));
  }

  const receiver = await prisma.user.findUnique({
    where: { id: receiverId },
    select: { id: true, name: true, isBanned: true, allowConnectionRequests: true },
  });

  if (!receiver || receiver.isBanned) {
    return next(new AppError('Target user not found.', 404));
  }

  if (await isBlockedBetween(prisma, req.user.id, receiverId)) {
    return next(new AppError('You cannot send a connection request to this user.', 403));
  }

  if (receiver.allowConnectionRequests === false) {
    return next(new AppError('This user is not accepting connection requests right now.', 403));
  }

  const existing = await prisma.connection.findFirst({
    where: {
      OR: [
        { senderId: req.user.id, receiverId },
        { senderId: receiverId, receiverId: req.user.id },
      ],
    },
    select: { id: true, status: true },
  });

  if (existing) {
    return next(
      new AppError(
        `A connection between you and this user already exists (status: ${existing.status}).`,
        409
      )
    );
  }

  const connection = await prisma.connection.create({
    data: {
      senderId: req.user.id,
      receiverId,
      status: 'PENDING',
    },
    include: {
      sender: { select: PUBLIC_USER_SELECT },
      receiver: { select: PUBLIC_USER_SELECT },
    },
  });

  await createNotification(prisma, {
    userId: receiverId,
    type: 'CONNECTION_REQUEST',
    title: 'New connection request',
    message: `${req.user.name} wants to connect with you on JhoomRahi.`,
    link: '/profile.html?tab=connections',
    metadata: { connectionId: connection.id, senderId: req.user.id },
  });

  return res.status(201).json({
    success: true,
    message: 'Connection request sent.',
    data: { connection },
  });
});

/**
 * @desc    Accept or decline a pending connection request (BOLA: receiver only)
 * @route   PATCH /api/v1/connections/:id
 * @access  Private
 */
const respondToConnection = asyncHandler(async (req, res, next) => {
  const existing = await prisma.connection.findUnique({
    where: { id: req.params.id },
    select: { id: true, receiverId: true, status: true },
  });

  if (!existing) {
    return next(new AppError('Connection request not found.', 404));
  }

  if (existing.receiverId !== req.user.id) {
    return next(
      new AppError('Forbidden: Only the recipient can accept or decline this request.', 403)
    );
  }

  if (existing.status !== 'PENDING') {
    return next(
      new AppError(`Connection request has already been ${existing.status.toLowerCase()}.`, 400)
    );
  }

  const connection = await prisma.connection.update({
    where: { id: req.params.id },
    data: { status: req.body.status },
    include: {
      sender: { select: PUBLIC_USER_SELECT },
      receiver: { select: PUBLIC_USER_SELECT },
    },
  });

  if (req.body.status === 'ACCEPTED') {
    await createNotification(prisma, {
      userId: connection.senderId,
      type: 'CONNECTION_ACCEPTED',
      title: 'Connection accepted!',
      message: `${req.user.name} accepted your connection request. You can now chat safely!`,
      link: `/user.html?id=${req.user.id}`,
      metadata: { connectionId: connection.id, userId: req.user.id },
    });
  }

  return res.status(200).json({
    success: true,
    message: `Connection request ${req.body.status.toLowerCase()}.`,
    data: { connection },
  });
});

/**
 * @desc    Withdraw or remove a connection (BOLA: sender, receiver, or ADMIN)
 * @route   DELETE /api/v1/connections/:id
 * @access  Private
 */
const deleteConnection = asyncHandler(async (req, res, next) => {
  const existing = await prisma.connection.findUnique({
    where: { id: req.params.id },
    select: { id: true, senderId: true, receiverId: true },
  });

  if (!existing) {
    return next(new AppError('Connection not found.', 404));
  }

  const isParticipant =
    existing.senderId === req.user.id || existing.receiverId === req.user.id;
  if (!isParticipant && req.user.role !== 'ADMIN') {
    return next(
      new AppError('Forbidden: You do not have permission to delete this connection.', 403)
    );
  }

  await prisma.connection.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'Connection removed successfully.',
  });
});

module.exports = {
  getConnections,
  sendConnectionRequest,
  respondToConnection,
  deleteConnection,
};
