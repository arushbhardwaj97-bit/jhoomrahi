const { Server } = require('socket.io');
const { z } = require('zod');
const prisma = require('./config/db');
const { verifyAccessToken } = require('./utils/jwt');
const { SAFE_USER_SELECT, resolveAuthenticatedSession } = require('./middlewares/authMiddleware');
const { PUBLIC_USER_SELECT } = require('./utils/userSelect');
const { containsPhoneNumber, enforceChatSafety } = require('./utils/chatSafety');
const { isBlockedBetween } = require('./utils/blocks');
const { logger } = require('./utils/logger');
const { enqueueJob } = require('./utils/jobQueue');

let ioInstance = null;
let socketPubClient = null;
let socketSubClient = null;

/**
 * Optionally attaches @socket.io/redis-adapter when REDIS_URL is set and package is installed.
 * Gracefully falls back to single-instance in-memory adapter without crashing.
 */
const attachOptionalRedisAdapter = (io) => {
  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (!redisUrl) return 'memory';

  try {
    const { createAdapter } = require('@socket.io/redis-adapter');
    const Redis = require('ioredis');
    socketPubClient = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
    socketSubClient = socketPubClient.duplicate();
    socketPubClient.on('error', (err) => logger.warn({ err: err.message }, 'Socket Redis pub error'));
    socketSubClient.on('error', (err) => logger.warn({ err: err.message }, 'Socket Redis sub error'));
    Promise.all([socketPubClient.connect(), socketSubClient.connect()])
      .then(() => {
        io.adapter(createAdapter(socketPubClient, socketSubClient));
        logger.info('Socket.io Redis pub/sub adapter attached for horizontal scaling.');
      })
      .catch((err) => {
        logger.warn({ err: err.message }, 'Socket Redis adapter connect failed; using memory adapter.');
      });
    return 'redis_pending';
  } catch (err) {
    logger.info(
      { reason: err?.code === 'MODULE_NOT_FOUND' ? 'redis_adapter_not_installed' : err?.message },
      'Socket.io running with single-instance adapter (install @socket.io/redis-adapter + REDIS_URL for multi-node).'
    );
    return 'memory';
  }
};

/**
 * Tracks active socket IDs per authenticated user ID.
 * Supports multiple concurrent tabs/devices for the same user.
 * @type {Map<string, Set<string>>}
 */
const onlineUsers = new Map();

/**
 * Tracks active/ringing WebRTC calls per socket ID so abrupt disconnects
 * can notify the remote peer cleanly.
 * @type {Map<string, { userId: string, peerId: string, chatId?: string }>}
 */
const activeCallSockets = new Map();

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

const rtcSessionDescriptionSchema = z
  .object({
    type: z.enum(['offer', 'answer', 'pranswer', 'rollback']),
    sdp: z.string().min(1, 'SDP payload is required.'),
  })
  .passthrough();

const socketCallUserSchema = z
  .object({
    receiverId: z.string().uuid('Invalid receiver ID format.'),
    chatId: z.string().uuid('Invalid chat ID format.'),
    offer: rtcSessionDescriptionSchema,
  })
  .strict();

const socketAcceptCallSchema = z
  .object({
    callerId: z.string().uuid('Invalid caller ID format.'),
    chatId: z.string().uuid('Invalid chat ID format.').optional(),
    answer: rtcSessionDescriptionSchema,
  })
  .strict();

const socketRejectCallSchema = z
  .object({
    callerId: z.string().uuid('Invalid caller ID format.'),
    chatId: z.string().uuid('Invalid chat ID format.').optional(),
    reason: z.string().max(64).optional(),
  })
  .strict();

const socketIceCandidateSchema = z
  .object({
    targetId: z.string().uuid('Invalid target ID format.'),
    chatId: z.string().uuid('Invalid chat ID format.').optional(),
    candidate: z
      .object({
        candidate: z.string(),
      })
      .passthrough(),
  })
  .strict();

const socketEndCallSchema = z
  .object({
    targetId: z.string().uuid('Invalid target ID format.'),
    chatId: z.string().uuid('Invalid chat ID format.').optional(),
    reason: z.string().max(64).optional(),
  })
  .strict();

/**
 * Phone number detection is delegated to ./utils/chatSafety (`containsPhoneNumber`).
 */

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
const getAllowedOrigins = () => {
  const rawEnv = [process.env.CORS_ORIGIN, process.env.CORS_ALLOWED_ORIGINS]
    .filter(Boolean)
    .join(',');
  const envOrigins = rawEnv
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Array.from(
    new Set([
      'https://jhoomrahi.vercel.app',
      'http://localhost:5500',
      'http://127.0.0.1:5500',
      ...envOrigins,
    ])
  );
};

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
 * Emits a socket event to all active sockets belonging to a user,
 * optionally excluding a specific socket ID (e.g., the originating device).
 * @param {import('socket.io').Server} io
 * @param {string} targetUserId
 * @param {string} event
 * @param {any} data
 * @param {string|null} [excludeSocketId=null]
 * @returns {boolean} True if at least one active socket received the event
 */
const emitToUser = (io, targetUserId, event, data, excludeSocketId = null) => {
  const socketIds = onlineUsers.get(targetUserId);
  if (!socketIds || socketIds.size === 0) return false;

  let delivered = false;
  for (const socketId of socketIds) {
    if (excludeSocketId && socketId === excludeSocketId) continue;
    const targetSocket = io.sockets.sockets.get(socketId);
    if (targetSocket) {
      targetSocket.emit(event, data);
      delivered = true;
    }
  }
  return delivered;
};

/**
 * Disconnects live Socket.io connections belonging to revoked device sessions.
 * @param {string} userId
 * @param {{ sessionId?: string, excludeSessionId?: string }} [options]
 */
const disconnectUserSessions = (userId, options = {}) => {
  if (!ioInstance || !userId) return;
  const socketIds = onlineUsers.get(userId);
  if (!socketIds || socketIds.size === 0) return;

  const { sessionId = null, excludeSessionId = null } = options;

  for (const socketId of Array.from(socketIds)) {
    const targetSocket = ioInstance.sockets.sockets.get(socketId);
    if (!targetSocket) continue;

    const matchesTarget = sessionId && targetSocket.sessionId === sessionId;
    const matchesOthers = excludeSessionId && targetSocket.sessionId !== excludeSessionId;
    const matchesAll = !sessionId && !excludeSessionId;

    if (matchesTarget || matchesOthers || matchesAll) {
      targetSocket.emit('session_revoked', {
        message: 'Your session was logged out from another device.',
      });
      targetSocket.disconnect(true);
    }
  }
};

const getUtcDayStartMs = (dateInput) => {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

/**
 * Updates a sender's Snapchat-style daily messaging streak on `send_message`:
 * - Same UTC day: do nothing
 * - Yesterday: increment streakCount by 1 and update lastStreakDate
 * - Older or null: reset streakCount to 1 and update lastStreakDate
 *
 * @param {string} userId
 * @param {Date} [now=new Date()]
 * @returns {Promise<{ updated: boolean, streakCount: number, lastStreakDate: Date|null }>}
 */
const updateUserMessagingStreak = async (userId, now = new Date()) => {
  const userRecord = await prisma.user.findUnique({
    where: { id: userId },
    select: { streakCount: true, lastStreakDate: true },
  });

  if (!userRecord) {
    return { updated: false, streakCount: 0, lastStreakDate: null };
  }

  const currentCount = Number(userRecord.streakCount) || 0;
  const todayStartMs = getUtcDayStartMs(now);
  const lastStartMs = userRecord.lastStreakDate
    ? getUtcDayStartMs(userRecord.lastStreakDate)
    : null;

  let nextStreakCount = currentCount;
  let shouldUpdate = false;

  if (lastStartMs === null) {
    nextStreakCount = 1;
    shouldUpdate = true;
  } else {
    const diffDays = Math.round((todayStartMs - lastStartMs) / 86400000);
    if (diffDays === 1) {
      nextStreakCount = currentCount + 1;
      shouldUpdate = true;
    } else if (diffDays > 1) {
      nextStreakCount = 1;
      shouldUpdate = true;
    }
    // diffDays <= 0 (today): do nothing
  }

  if (!shouldUpdate) {
    return {
      updated: false,
      streakCount: currentCount,
      lastStreakDate: userRecord.lastStreakDate,
    };
  }

  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: {
      streakCount: nextStreakCount,
      lastStreakDate: now,
    },
    select: { streakCount: true, lastStreakDate: true },
  });

  return {
    updated: true,
    streakCount: updatedUser.streakCount,
    lastStreakDate: updatedUser.lastStreakDate,
  };
};

/**
 * Clears active call tracking entries for a pair of users.
 * @param {string} userA
 * @param {string} userB
 */
const clearActiveCallForPair = (userA, userB) => {
  for (const [sockId, entry] of activeCallSockets.entries()) {
    const isPair =
      (entry.userId === userA && entry.peerId === userB) ||
      (entry.userId === userB && entry.peerId === userA);
    if (isPair) {
      activeCallSockets.delete(sockId);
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
    transports: ['websocket', 'polling'],
  });

  attachOptionalRedisAdapter(io);

  // 1. Socket Handshake Authentication Middleware (HttpOnly JWT Cookie)
  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie);
      const token = cookies.accessToken;

      if (!token) {
        return next(new Error('Authentication required. Please log in.'));
      }

      const decoded = verifyAccessToken(token);
      const resolved = await resolveAuthenticatedSession(decoded);

      if (!resolved) {
        return next(new Error('Session is invalid or has been revoked. Please log in again.'));
      }

      socket.user = resolved.user;
      socket.sessionId = resolved.sessionId;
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

        // Check if sender is banned or blocked by/blocking the peer in 1-on-1 chat
        if (socket.user?.isBanned) {
          const bannedPayload = {
            chatId,
            reason: 'ACCOUNT_BANNED',
            message: socket.user.banReason || 'Your account has been suspended.',
          };
          socket.emit('message_blocked', bannedPayload);
          if (sendAck) sendAck({ success: false, blocked: true, ...bannedPayload });
          return;
        }

        if (!chat.isGroup && participantIds.length === 2) {
          const peerId = participantIds.find((id) => id !== userId);
          if (peerId && (await isBlockedBetween(prisma, userId, peerId))) {
            const blockedUserPayload = {
              chatId,
              reason: 'USER_BLOCKED',
              message: 'Messaging is unavailable because one of you has blocked the other.',
            };
            socket.emit('message_blocked', blockedUserPayload);
            if (sendAck) sendAck({ success: false, blocked: true, ...blockedUserPayload });
            return;
          }
        }

        // Server-side Safety Filtering (Phone, Email, UPI ID, External Links + Warn/Ban policy)
        if (type === 'TEXT') {
          const safety = await enforceChatSafety(prisma, socket.user, text, chatId);
          if (safety.blocked) {
            socket.user.warningCount = safety.warningCount;
            if (safety.isBanned) socket.user.isBanned = true;
            const blockedPayload = {
              chatId,
              reason: safety.isBanned ? 'ACCOUNT_BANNED' : 'CHAT_SAFETY_VIOLATION',
              violations: safety.violations,
              actionTaken: safety.actionTaken,
              warningCount: safety.warningCount,
              isBanned: safety.isBanned,
              message: safety.message,
            };
            socket.emit('message_blocked', blockedPayload);
            if (safety.isBanned) {
              socket.emit('account_banned', { message: safety.message });
              socket.disconnect(true);
            }
            if (sendAck) sendAck({ success: false, blocked: true, ...blockedPayload });
            return;
          }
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

        // Update Snapchat-style daily messaging streak for sender
        let streakCount = socket.user.streakCount ?? 0;
        try {
          const streakResult = await updateUserMessagingStreak(userId);
          streakCount = streakResult.streakCount;
          if (streakResult.updated) {
            socket.user.streakCount = streakResult.streakCount;
            socket.user.lastStreakDate = streakResult.lastStreakDate;
            emitToUser(io, userId, 'streak_updated', {
              streakCount: streakResult.streakCount,
              lastStreakDate: streakResult.lastStreakDate
                ? new Date(streakResult.lastStreakDate).toISOString()
                : new Date().toISOString(),
            });
          }
        } catch (streakErr) {
          console.error(`[Socket] Failed to update streak for user ${userId}:`, streakErr.message);
        }

        // Broadcast to all participants in the chat room
        io.to(chatId).emit('receive_message', newMessage);
        if (sendAck) sendAck({ success: true, data: { message: newMessage, streakCount } });

        // Non-blocking async audit scan via job queue (never delays message delivery)
        if (type === 'TEXT') {
          void enqueueJob('moderation.scan', {
            userId,
            chatId,
            text,
            actionTaken: 'ASYNC_AUDIT',
          });
        }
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

    // 6. Real-Time WebRTC Audio Call Signaling (Masked — No Phone Numbers)
    socket.on('call_user', async (payload = {}, ack) => {
      const sendAck = typeof ack === 'function' ? ack : null;

      try {
        const parsed = socketCallUserSchema.safeParse(payload);
        if (!parsed.success) {
          const errPayload = {
            reason: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message || 'Invalid call_user payload.',
          };
          socket.emit('socket_error', errPayload);
          if (sendAck) sendAck({ success: false, ...errPayload });
          return;
        }

        const { receiverId, chatId, offer } = parsed.data;

        if (receiverId === userId) {
          const selfErr = {
            reason: 'INVALID_TARGET',
            message: 'You cannot call yourself.',
          };
          if (sendAck) sendAck({ success: false, ...selfErr });
          return;
        }

        // Verify both caller and receiver are participants of this chat (BOLA check)
        const chat = await prisma.chat.findUnique({
          where: { id: chatId },
          select: {
            id: true,
            participants: { select: { id: true } },
          },
        });

        if (!chat) {
          const notFound = { reason: 'NOT_FOUND', message: 'Chat not found.' };
          if (sendAck) sendAck({ success: false, ...notFound });
          return;
        }

        const participantIds = chat.participants.map((p) => p.id);
        if (!participantIds.includes(userId) || !participantIds.includes(receiverId)) {
          const forbidden = {
            reason: 'FORBIDDEN',
            message: 'Forbidden: Both users must be participants in this chat.',
          };
          socket.emit('socket_error', forbidden);
          if (sendAck) sendAck({ success: false, ...forbidden });
          return;
        }

        if (!isUserOnline(receiverId)) {
          const offlinePayload = {
            receiverId,
            chatId,
            reason: 'OFFLINE',
            message: 'User is currently offline and cannot receive calls.',
          };
          socket.emit('call_unavailable', offlinePayload);
          if (sendAck) sendAck({ success: false, ...offlinePayload });
          return;
        }

        activeCallSockets.set(socket.id, { userId, peerId: receiverId, chatId });

        const delivered = emitToUser(io, receiverId, 'incoming_call', {
          callerId: userId,
          callerName: socket.user.name,
          callerAvatar: socket.user.avatar || null,
          chatId,
          offer,
        });

        if (!delivered) {
          activeCallSockets.delete(socket.id);
          const offlinePayload = {
            receiverId,
            chatId,
            reason: 'OFFLINE',
            message: 'User is currently offline and cannot receive calls.',
          };
          socket.emit('call_unavailable', offlinePayload);
          if (sendAck) sendAck({ success: false, ...offlinePayload });
          return;
        }

        if (sendAck) sendAck({ success: true });
      } catch (err) {
        console.error(`[Socket] call_user error for user ${userId}:`, err);
        const serverError = {
          reason: 'SERVER_ERROR',
          message: 'Failed to initiate masked call.',
        };
        if (sendAck) sendAck({ success: false, ...serverError });
      }
    });

    socket.on('accept_call', (payload = {}, ack) => {
      const sendAck = typeof ack === 'function' ? ack : null;
      const parsed = socketAcceptCallSchema.safeParse(payload);

      if (!parsed.success) {
        const errPayload = {
          reason: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid accept_call payload.',
        };
        if (sendAck) sendAck({ success: false, ...errPayload });
        return;
      }

      const { callerId, chatId, answer } = parsed.data;
      activeCallSockets.set(socket.id, { userId, peerId: callerId, chatId });

      const delivered = emitToUser(io, callerId, 'accept_call', {
        receiverId: userId,
        receiverName: socket.user.name,
        chatId,
        answer,
      });

      if (!delivered) {
        clearActiveCallForPair(userId, callerId);
        if (sendAck) {
          sendAck({
            success: false,
            reason: 'CALLER_OFFLINE',
            message: 'Caller disconnected before call could connect.',
          });
        }
        return;
      }

      // Notify receiver's other logged-in devices/tabs so they stop ringing
      emitToUser(
        io,
        userId,
        'call_answered_elsewhere',
        {
          callerId,
          chatId,
          answeredBySocketId: socket.id,
          message: 'Call answered on another device',
        },
        socket.id
      );

      if (sendAck) sendAck({ success: true });
    });

    socket.on('reject_call', (payload = {}) => {
      const parsed = socketRejectCallSchema.safeParse(payload);
      if (!parsed.success) return;

      const { callerId, chatId, reason } = parsed.data;
      clearActiveCallForPair(userId, callerId);

      emitToUser(io, callerId, 'reject_call', {
        receiverId: userId,
        receiverName: socket.user.name,
        chatId,
        reason: reason || 'rejected',
      });

      // Clear ringing state across all of the receiver's other devices
      emitToUser(
        io,
        userId,
        'reject_call',
        {
          callerId,
          receiverId: userId,
          chatId,
          reason: reason || 'rejected',
          cancelledElsewhere: true,
        },
        socket.id
      );
    });

    socket.on('ice_candidate', (payload = {}) => {
      const parsed = socketIceCandidateSchema.safeParse(payload);
      if (!parsed.success) return;

      const { targetId, chatId, candidate } = parsed.data;
      emitToUser(io, targetId, 'ice_candidate', {
        fromUserId: userId,
        chatId,
        candidate,
      });
    });

    socket.on('end_call', (payload = {}) => {
      const parsed = socketEndCallSchema.safeParse(payload);
      if (!parsed.success) return;

      const { targetId, chatId, reason } = parsed.data;
      clearActiveCallForPair(userId, targetId);

      emitToUser(io, targetId, 'end_call', {
        fromUserId: userId,
        chatId,
        reason: reason || 'ended',
      });

      // Clear active/ringing state across all of the caller/ender's other devices
      emitToUser(
        io,
        userId,
        'end_call',
        {
          fromUserId: userId,
          targetId,
          chatId,
          reason: reason || 'ended',
          syncedFromOtherDevice: true,
        },
        socket.id
      );
    });

    socket.on('disconnect', (reason) => {
      const callEntry = activeCallSockets.get(socket.id);
      if (callEntry) {
        activeCallSockets.delete(socket.id);
        const stillInCallWithPeer = Array.from(activeCallSockets.values()).some(
          (entry) => entry.userId === userId && entry.peerId === callEntry.peerId
        );
        if (!stillInCallWithPeer) {
          clearActiveCallForPair(userId, callEntry.peerId);
          emitToUser(io, callEntry.peerId, 'end_call', {
            fromUserId: userId,
            chatId: callEntry.chatId,
            reason: 'disconnected',
          });
          emitToUser(
            io,
            userId,
            'end_call',
            {
              fromUserId: userId,
              targetId: callEntry.peerId,
              chatId: callEntry.chatId,
              reason: 'disconnected',
              syncedFromOtherDevice: true,
            },
            socket.id
          );
        }
      }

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
  disconnectUserSessions,
  updateUserMessagingStreak,
};
