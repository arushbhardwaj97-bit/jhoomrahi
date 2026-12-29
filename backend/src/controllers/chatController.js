const prisma = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getPaginationParams, buildPaginationMeta } = require('../utils/pagination');
const { PUBLIC_USER_SELECT } = require('../utils/userSelect');
const { enforceChatSafety } = require('../utils/chatSafety');
const { isBlockedBetween } = require('../utils/blocks');

/**
 * Verifies the chat exists and the authenticated user is a participant (BOLA).
 */
const assertChatParticipant = async (chatId, userId) => {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    select: {
      id: true,
      isGroup: true,
      participants: { select: { id: true } },
    },
  });

  if (!chat) {
    throw new AppError('Chat not found.', 404);
  }

  const isMember = chat.participants.some((p) => p.id === userId);
  if (!isMember) {
    throw new AppError('Forbidden: You are not a participant in this chat.', 403);
  }

  return chat;
};

/**
 * @desc    List chats for the authenticated user (paginated + searchable)
 * @route   GET /api/v1/chats
 * @access  Private
 */
const getChats = asyncHandler(async (req, res) => {
  const { search } = req.query;
  const { page, limit, skip } = getPaginationParams(req.query);

  const where = {
    participants: { some: { id: req.user.id } },
  };

  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { contextTag: { contains: search, mode: 'insensitive' } },
      {
        participants: {
          some: {
            AND: [
              { id: { not: req.user.id } },
              { name: { contains: search, mode: 'insensitive' } },
            ],
          },
        },
      },
    ];
  }

  const [chats, total] = await prisma.$transaction([
    prisma.chat.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: 'desc' },
      include: {
        participants: { select: PUBLIC_USER_SELECT },
      },
    }),
    prisma.chat.count({ where }),
  ]);

  return res.status(200).json({
    success: true,
    data: { chats },
    pagination: buildPaginationMeta(page, limit, total),
  });
});

/**
 * @desc    Get a single chat thread with paginated messages (BOLA: participant only)
 * @route   GET /api/v1/chats/:id
 * @access  Private
 */
const getChatById = asyncHandler(async (req, res) => {
  await assertChatParticipant(req.params.id, req.user.id);

  const { page, limit, skip } = getPaginationParams(req.query);

  const [chat, messages, totalMessages] = await prisma.$transaction([
    prisma.chat.findUnique({
      where: { id: req.params.id },
      include: {
        participants: { select: PUBLIC_USER_SELECT },
      },
    }),
    prisma.message.findMany({
      where: { chatId: req.params.id },
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: { sender: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.message.count({ where: { chatId: req.params.id } }),
  ]);

  return res.status(200).json({
    success: true,
    data: {
      chat,
      messages: messages.reverse(),
    },
    pagination: buildPaginationMeta(page, limit, totalMessages),
  });
});

/**
 * @desc    Create a 1-on-1 or group chat (deduplicates 1-on-1 chats)
 * @route   POST /api/v1/chats
 * @access  Private
 */
const createChat = asyncHandler(async (req, res, next) => {
  const { participantId, participantIds, name, contextTag, isGroup } = req.body;

  const targetIds = Array.isArray(participantIds) && participantIds.length > 0
    ? participantIds
    : (participantId ? [participantId] : []);

  const uniqueParticipantIds = Array.from(new Set([req.user.id, ...targetIds]));

  if (uniqueParticipantIds.length < 2) {
    return next(new AppError('A chat requires at least one other participant.', 400));
  }

  const existingUsers = await prisma.user.findMany({
    where: { id: { in: uniqueParticipantIds } },
    select: { id: true },
  });

  if (existingUsers.length !== uniqueParticipantIds.length) {
    return next(new AppError('One or more participant IDs do not exist.', 404));
  }

  // Deduplicate 1-on-1 direct chats & check blocks
  if (!isGroup && uniqueParticipantIds.length === 2) {
    const otherUserId = uniqueParticipantIds.find((id) => id !== req.user.id);
    if (await isBlockedBetween(prisma, req.user.id, otherUserId)) {
      return next(new AppError('Messaging is unavailable because one of you has blocked the other.', 403));
    }

    const existingDirectChat = await prisma.chat.findFirst({
      where: {
        isGroup: false,
        AND: [
          { participants: { some: { id: req.user.id } } },
          { participants: { some: { id: otherUserId } } },
        ],
      },
      include: {
        participants: { select: PUBLIC_USER_SELECT },
      },
    });

    if (existingDirectChat) {
      return res.status(200).json({
        success: true,
        message: 'Existing chat thread retrieved.',
        data: { chat: existingDirectChat },
      });
    }
  }

  const chat = await prisma.chat.create({
    data: {
      name: isGroup ? name : undefined,
      contextTag,
      isGroup: isGroup || uniqueParticipantIds.length > 2,
      participants: {
        connect: uniqueParticipantIds.map((id) => ({ id })),
      },
    },
    include: {
      participants: { select: PUBLIC_USER_SELECT },
    },
  });

  return res.status(201).json({
    success: true,
    message: 'Chat created successfully.',
    data: { chat },
  });
});

/**
 * @desc    Send a message inside a chat (REST persistence; BOLA: participant only)
 * @route   POST /api/v1/chats/:id/messages
 * @access  Private
 */
const sendMessage = asyncHandler(async (req, res) => {
  const chat = await assertChatParticipant(req.params.id, req.user.id);

  // Enforce block checks for direct 1-on-1 chats
  if (!chat.isGroup && chat.participants.length === 2) {
    const other = chat.participants.find((p) => p.id !== req.user.id);
    if (other && (await isBlockedBetween(prisma, req.user.id, other.id))) {
      throw new AppError('You cannot send messages in this conversation because a user is blocked.', 403);
    }
  }

  const { text, type } = req.body;
  const normalizedType = String(type || 'TEXT').toUpperCase();

  if (normalizedType === 'TEXT') {
    const safety = await enforceChatSafety(prisma, req.user, text, req.params.id);
    if (safety.blocked) {
      return res.status(safety.isBanned ? 403 : 400).json({
        success: false,
        status: 'fail',
        code: safety.isBanned ? 'ACCOUNT_BANNED' : 'CHAT_SAFETY_VIOLATION',
        message: safety.message,
        data: {
          violations: safety.violations,
          actionTaken: safety.actionTaken,
          warningCount: safety.warningCount,
          isBanned: safety.isBanned,
        },
      });
    }
  }

  const [message] = await prisma.$transaction([
    prisma.message.create({
      data: {
        chatId: req.params.id,
        senderId: req.user.id,
        text,
        type,
        status: 'SENT',
      },
      include: { sender: { select: PUBLIC_USER_SELECT } },
    }),
    prisma.chat.update({
      where: { id: req.params.id },
      data: { lastMessage: text },
    }),
  ]);

  return res.status(201).json({
    success: true,
    message: 'Message sent.',
    data: { message },
  });
});

/**
 * @desc    Delete a chat thread (BOLA: participant or ADMIN)
 * @route   DELETE /api/v1/chats/:id
 * @access  Private
 */
const deleteChat = asyncHandler(async (req, res, next) => {
  const existing = await prisma.chat.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      participants: { select: { id: true } },
    },
  });

  if (!existing) {
    return next(new AppError('Chat not found.', 404));
  }

  const isMember = existing.participants.some((p) => p.id === req.user.id);
  if (!isMember && req.user.role !== 'ADMIN') {
    return next(
      new AppError('Forbidden: You do not have permission to delete this chat.', 403)
    );
  }

  await prisma.chat.delete({ where: { id: req.params.id } });

  return res.status(200).json({
    success: true,
    message: 'Chat deleted successfully.',
  });
});

module.exports = {
  getChats,
  getChatById,
  createChat,
  sendMessage,
  deleteChat,
};
