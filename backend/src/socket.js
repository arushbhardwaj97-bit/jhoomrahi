const { Server } = require('socket.io');
const { z } = require('zod');
const prisma = require('./config/db');
const { verifyAccessToken } = require('./utils/jwt');
const { SAFE_USER_SELECT } = require('./middlewares/authMiddleware');
const { PUBLIC_USER_SELECT } = require('./utils/userSelect');

let ioInstance = null;

/**
 * Tracks active socket IDs per authenticated user ID.
 * Supports multiple concurrent tabs/devices for the same user.
 * @type {Map<string, Set<string>>}
 */
const onlineUsers = new Map();

/**
 * Zod schema validating incoming `send_message` socket payloads.
 */
const socketSendMessageSchema = z
  .object({
    chatId: z.string().uuid('Invalid chat ID format.'),
    text: z
      .string({ required_error: 'Message text is required.' })
      .trim()
      .min(1, 'Message cannot be empty.')
      .max(2000, 'Message cannot exceed 2000 characters.'),
    type: z.enum(['TEXT', 'STICKER', 'GIF', 'IMAGE']).optional().default('TEXT'),
  })
  .strict();

/**
 * Zod schema validating incoming `mark_seen` socket payloads.
 */
const socketMarkSeenSchema = z
  .object({
    chatId: z.string().uuid('Invalid chat ID format.'),
  })
  .strict();

/**
 * Regex patterns for detecting phone numbers (PII) before persisting messages.
 * Targets 10-digit Indian mobile numbers (with optional +91/91/0 prefix and separators)
 * as well as standard 10-digit formatted phone numbers without flagging rent/dates.
 */
const INDIAN_PHONE_REGEX = /(?<!\d)(?:\+?91[\s.-]?|0)?[6-9](?:[\s.-]?\d){9}(?!\d)/;
const GENERIC_PHONE_REGEX = /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;

/**
 * Checks whether message text contains a phone number.
 * @param {string} text
 * @returns {boolean}
 */
const containsPhoneNumber = (text) => {
  if (typeof text !== 'string') return false;
  return INDIAN_PHONE_REGEX.test(text) || GENERIC_PHONE_REGEX.test(text);
};

/**
 * Parses an HTTP Cookie header string into a key-value map.
 * @param {string|undefined} cookieHeader
 * @returns {Record<string, string>}
 */
const parseCookies = (cookieHeader) => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) continue;

    const key = part.slice(0, separatorIndex).trim();
    const rawValue = part.slice(separatorIndex + 1).trim();
    if (!key) continue;

    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }

  return cookies;
};

/**
 * Builds the CORS origin validator matching Express HTTP CORS configuration.
 */
const getAllowedOrigins = () =>
  (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

/**
 * Returns true if the given user currently has at least one active socket connection.
 * @param {string} userId
 * @returns {boolean}
 */
const isUserOnline = (userId) => {
  const sockets = onlineUsers.get(userId);
  return Boolean(sockets && sockets.size > 0);
};

/**
 * Registers a socket ID for a user in the online presence map.
 * @param {string} userId
 * @param {string} socketId
 */
const addOnlineSocket = (userId, socketId) => {
  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }
  onlineUsers.get(userId).add(socketId);
};

/**
 * Removes a socket ID from the online presence map when disconnected.
 * @param {string} userId
 * @param {string} socketId
 */
const removeOnlineSocket = (userId, socketId) => {
  const sockets = onlineUsers.get(userId);
  if (!sockets) return;

  sockets.delete(socketId);
  if (sockets.size === 0) {
    onlineUsers.delete(userId);
  }
};

/**
 * Ensures all currently online sockets of the given participants have joined the chat room.
 * Covers chats created via REST after participants were already connected.
 * @param {import('socket.io').Server} io
 * @param {string} chatId
 * @param {string[]} participantIds
 */
const ensureParticipantsInRoom = (io, chatId, participantIds) => {
  for (const participantId of participantIds) {
    const socketIds = onlineUsers.get(participantId);
    if (!socketIds) continue;

    for (const socketId of socketIds) {
      const targetSocket = io.sockets.sockets.get(socketId);
      if (targetSocket) {
        targetSocket.join(chatId);
      }
    }
  }
};

/**
 * Initializes and configures the Socket.io server on the given HTTP server.
 * @param {import('http').Server} httpServer
 * @returns {import('socket.io').Server}
 */
const initSocket = (httpServer) => {
  const allowedOrigins = getAllowedOrigins();

  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`Origin '${origin}' is not allowed by CORS policy.`));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  // 1. Socket Handshake Authentication Middleware (HttpOnly JWT Cookie)
  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie);
      const token = cookies.accessToken;

      if (!token) {
        return next(new Error('Authentication required. Please log in.'));
      }

      const decoded = verifyAccessToken(token);

      const user = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: SAFE_USER_SELECT,
      });

      if (!user) {
        return next(new Error('The account associated with this session no longer exists.'));
      }

      socket.user = user;
      return next();
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return next(new Error('Authentication token has expired.'));
      }
      if (err.name === 'JsonWebTokenError') {
        return next(new Error('Invalid authentication token.'));
      }
      return next(new Error('Authentication failed.'));
    }
  });

  // 2. Connection, Room Membership & Real-Time Events
  io.on('connection', async (socket) => {
    const userId = socket.user.id;
    addOnlineSocket(userId, socket.id);

    try {
      // Join all active chat rooms for this user
      const activeChats = await prisma.chat.findMany({
        where: {
          participants: { some: { id: userId } },
        },
        select: { id: true },
      });

      for (const chat of activeChats) {
        socket.join(chat.id);
      }

      console.log(
        `[Socket] User ${socket.user.name} (${userId}) connected (${socket.id}) and joined ${activeChats.length} chat room(s).`
      );
    } catch (err) {
      console.error(`[Socket] Failed to join rooms for user ${userId}:`, err.message);
      socket.emit('socket_error', {
        message: 'Failed to load your active chat rooms.',
      });
    }

    // 3. Real-time Messaging & Server-Side PII Blocking
    socket.on('send_message', async (payload, ack) => {
      const sendAck = typeof ack === 'function' ? ack : null;

      try {
        const parsed = socketSendMessageSchema.safeParse(payload);
        if (!parsed.success) {
          const validationError = {
            reason: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid message payload.',
          };
          socket.emit('message_error', validationError);
          if (sendAck) sendAck({ success: false, ...validationError });
          return;
        }

        const { chatId, text, type } = parsed.data;

        // Verify chat exists and sender is a participant (BOLA protection)
        const chat = await prisma.chat.findUnique({
          where: { id: chatId },
          select: {
            id: true,
            participants: { select: { id: true } },
          },
        });

        if (!chat) {
          const notFoundError = { chatId, reason: 'NOT_FOUND', message: 'Chat not found.' };
          socket.emit('message_error', notFoundError);
          if (sendAck) sendAck({ success: false, ...notFoundError });
          return;
        }

        const participantIds = chat.participants.map((p) => p.id);
        if (!participantIds.includes(userId)) {
          const forbiddenError = {
            chatId,
            reason: 'FORBIDDEN',
            message: 'Forbidden: You are not a participant in this chat.',
          };
          socket.emit('message_error', forbiddenError);
          if (sendAck) sendAck({ success: false, ...forbiddenError });
          return;
        }

        // Server-side PII Blocking (Phone numbers)
        if (containsPhoneNumber(text)) {
          const blockedPayload = {
            chatId,
            reason: 'PII_DETECTED',
            message:
              'Sharing phone numbers is blocked for your safety. Keep conversations inside JhoomRahi!',
          };
          socket.emit('message_blocked', blockedPayload);
          if (sendAck) sendAck({ success: false, blocked: true, ...blockedPayload });
          return;
        }

        // Ensure all online participants are in the room (handles newly created chats)
        ensureParticipantsInRoom(io, chatId, participantIds);

        // Determine delivery status based on whether any receiver is online
        const receiverIds = participantIds.filter((id) => id !== userId);
        const isReceiverOnline = receiverIds.some((id) => isUserOnline(id));
        const messageStatus = isReceiverOnline ? 'DELIVERED' : 'SENT';

        // Persist message and update chat preview atomically
        const [newMessage] = await prisma.$transaction([
          prisma.message.create({
            data: {
              chatId,
              senderId: userId,
              text,
              type,
              status: messageStatus,
            },
            include: {
              sender: { select: PUBLIC_USER_SELECT },
            },
          }),
          prisma.chat.update({
            where: { id: chatId },
            data: { lastMessage: text },
          }),
        ]);

        // Broadcast to all participants in the chat room
        io.to(chatId).emit('receive_message', newMessage);
        if (sendAck) sendAck({ success: true, data: { message: newMessage } });
      } catch (err) {
        console.error(`[Socket] send_message error for user ${userId}:`, err);
        const serverError = {
          reason: 'SERVER_ERROR',
          message: 'Failed to send message. Please try again.',
        };
        socket.emit('message_error', serverError);
        if (sendAck) sendAck({ success: false, ...serverError });
      }
    });

    // 4. Real-time Typing Indicators (BOLA-checked room broadcast)
    socket.on('typing', async (payload = {}) => {
      try {
        const chatId = typeof payload === 'string' ? payload : payload?.chatId;
        if (!chatId || !z.string().uuid().safeParse(chatId).success) {
          return;
        }

        if (!socket.rooms.has(chatId)) {
          const isParticipant = await prisma.chat.findFirst({
            where: {
              id: chatId,
              participants: { some: { id: userId } },
            },
            select: { id: true },
          });
          if (!isParticipant) return;
          socket.join(chatId);
        }

        socket.to(chatId).emit('typing', {
          chatId,
          userId,
          userName: socket.user.name,
          isTyping: payload?.isTyping !== false,
        });
      } catch (err) {
        console.error(`[Socket] typing error for user ${userId}:`, err.message);
      }
    });

    socket.on('stop_typing', (payload = {}) => {
      const chatId = typeof payload === 'string' ? payload : payload?.chatId;
      if (!chatId || !socket.rooms.has(chatId)) return;

      socket.to(chatId).emit('typing', {
        chatId,
        userId,
        userName: socket.user.name,
        isTyping: false,
      });
    });

    // 5. Real-time Message Seen Status (Read Receipts)
    socket.on('mark_seen', async (payload = {}, ack) => {
      const sendAck = typeof ack === 'function' ? ack : null;

      try {
        const normalizedPayload =
          typeof payload === 'string' ? { chatId: payload } : payload;
        const parsed = socketMarkSeenSchema.safeParse(normalizedPayload);

        if (!parsed.success) {
          const validationError = {
            reason: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid mark_seen payload.',
          };
          socket.emit('socket_error', validationError);
          if (sendAck) sendAck({ success: false, ...validationError });
          return;
        }

        const { chatId } = parsed.data;

        // Verify chat exists and reader is a participant (BOLA protection)
        const chat = await prisma.chat.findUnique({
          where: { id: chatId },
          select: {
            id: true,
            participants: { select: { id: true } },
          },
        });

        if (!chat) {
          const notFoundError = { chatId, reason: 'NOT_FOUND', message: 'Chat not found.' };
          if (sendAck) sendAck({ success: false, ...notFoundError });
          return;
        }

        const participantIds = chat.participants.map((p) => p.id);
        if (!participantIds.includes(userId)) {
          const forbiddenError = {
            chatId,
            reason: 'FORBIDDEN',
            message: 'Forbidden: You are not a participant in this chat.',
          };
          socket.emit('socket_error', forbiddenError);
          if (sendAck) sendAck({ success: false, ...forbiddenError });
          return;
        }

        ensureParticipantsInRoom(io, chatId, participantIds);

        const seenAt = new Date();
        const result = await prisma.message.updateMany({
          where: {
            chatId,
            senderId: { not: userId },
            seenAt: null,
          },
          data: {
            seenAt,
            status: 'READ',
          },
        });

        if (result.count > 0) {
          const seenPayload = {
            chatId,
            seenByUserId: userId,
            seenAt: seenAt.toISOString(),
            updatedCount: result.count,
          };

          // Emit to all other participants in the chat room (including the sender)
          socket.to(chatId).emit('messages_seen', seenPayload);
        }

        if (sendAck) {
          sendAck({
            success: true,
            data: {
              chatId,
              seenAt: seenAt.toISOString(),
              updatedCount: result.count,
            },
          });
        }
      } catch (err) {
        console.error(`[Socket] mark_seen error for user ${userId}:`, err);
        const serverError = {
          reason: 'SERVER_ERROR',
          message: 'Failed to mark messages as seen.',
        };
        socket.emit('socket_error', serverError);
        if (sendAck) sendAck({ success: false, ...serverError });
      }
    });

    socket.on('disconnect', (reason) => {
      removeOnlineSocket(userId, socket.id);
      console.log(
        `[Socket] User ${socket.user.name} (${userId}) disconnected (${socket.id}): ${reason}`
      );
    });
  });

  ioInstance = io;
  return io;
};

/**
 * Returns the active Socket.io Server instance if initialized.
 * @returns {import('socket.io').Server|null}
 */
const getIO = () => ioInstance;

module.exports = {
  initSocket,
  getIO,
  isUserOnline,
  containsPhoneNumber,
};
