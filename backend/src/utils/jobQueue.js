/**
 * Async Background Job Queue (BullMQ / Redis when configured, with graceful
 * non-blocking in-process worker fallback so local dev and tests never crash).
 *
 * Offloads heavy/non-critical work from HTTP request paths:
 *  - `image.optimize`       WebP conversion & resize via sharp
 *  - `notification.create`  Async in-app notification persistence
 *  - `moderation.scan`      Async chat/content safety audit scanning
 *  - `otp.send`             Async OTP email delivery via Resend + circuit breaker
 */

const crypto = require('crypto');
const { logger } = require('./logger');

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_CONCURRENCY = Math.max(1, Number(process.env.QUEUE_CONCURRENCY) || 4);
const DEFAULT_MAX_PENDING = Math.max(50, Number(process.env.QUEUE_MAX_PENDING) || 5000);
const REDIS_QUEUE_KEY = process.env.QUEUE_REDIS_KEY || 'jr:jobs:pending';

let queueMode = 'in_process'; // 'bullmq' | 'redis_list' | 'in_process'
let bullQueue = null;
let bullWorker = null;
let redisClientOverride = null;
let draining = false;

const handlers = new Map();
const pendingQueue = [];
let activeWorkers = 0;
let pendingTimers = 0;
let flushScheduled = false;

const stats = {
  enqueued: 0,
  processed: 0,
  failed: 0,
  retried: 0,
  dropped: 0,
  deadLettered: 0,
};

const deadLetter = [];
const MAX_DEAD_LETTER = 100;

/**
 * Registers a job processor function for a given job name.
 * @param {string} jobName
 * @param {(payload: any, meta: { id: string, name: string, attempt: number }) => Promise<any>} handler
 */
const registerJobHandler = (jobName, handler) => {
  if (!jobName || typeof handler !== 'function') {
    throw new TypeError('Job handler requires a name and function.');
  }
  handlers.set(jobName, handler);
};

/**
 * Optionally initializes BullMQ when both `REDIS_URL` is configured and `bullmq`
 * package is installed. Gracefully falls back to Redis/in-process worker otherwise.
 */
const initJobQueue = () => {
  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (!redisUrl) {
    queueMode = 'in_process';
    return { mode: queueMode };
  }

  try {
    // Optional dependency: if BullMQ is installed in production deployments, use it directly
    const { Queue, Worker } = require('bullmq');
    const IORedis = require('ioredis');
    const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

    bullQueue = new Queue('jhoomrahi-jobs', { connection });
    bullWorker = new Worker(
      'jhoomrahi-jobs',
      async (job) => {
        const handler = handlers.get(job.name);
        if (!handler) {
          throw new Error(`No handler registered for job "${job.name}"`);
        }
        return handler(job.data, {
          id: job.id,
          name: job.name,
          attempt: (job.attemptsMade || 0) + 1,
        });
      },
      { connection, concurrency: DEFAULT_CONCURRENCY }
    );

    bullWorker.on('completed', () => {
      stats.processed += 1;
    });
    bullWorker.on('failed', (job, err) => {
      stats.failed += 1;
      logger.warn({ jobName: job?.name, jobId: job?.id, err: err?.message }, 'BullMQ job failed');
    });

    queueMode = 'bullmq';
    logger.info({ concurrency: DEFAULT_CONCURRENCY }, 'BullMQ Redis job queue initialized.');
    return { mode: queueMode };
  } catch (err) {
    // BullMQ not installed or unreachable: use lightweight in-process async queue
    // (or Redis list bridge when ioredis is injected/ready)
    queueMode = 'in_process';
    logger.info(
      { reason: err?.code === 'MODULE_NOT_FOUND' ? 'bullmq_not_installed' : err?.message },
      'Job queue using graceful non-blocking fallback worker.'
    );
    return { mode: queueMode };
  }
};

const setQueueRedisClientForTesting = (client) => {
  redisClientOverride = client;
};

const recordDeadLetter = (job, err) => {
  stats.deadLettered += 1;
  deadLetter.push({
    id: job.id,
    name: job.name,
    attempts: job.attempt,
    error: err?.message || String(err),
    failedAt: new Date().toISOString(),
  });
  if (deadLetter.length > MAX_DEAD_LETTER) deadLetter.shift();
};

const executeJob = async (job) => {
  const handler = handlers.get(job.name);
  if (!handler) {
    stats.failed += 1;
    logger.warn({ jobName: job.name, jobId: job.id }, 'Dropped job with no registered handler');
    return;
  }

  try {
    await handler(job.payload, {
      id: job.id,
      name: job.name,
      attempt: job.attempt,
    });
    stats.processed += 1;
  } catch (err) {
    if (job.attempt <= job.maxRetries) {
      stats.retried += 1;
      job.attempt += 1;
      const delayMs = Math.min(2000, (job.backoffMs || 50) * Math.pow(2, job.attempt - 2));
      pendingTimers += 1;
      const timer = setTimeout(() => {
        pendingTimers = Math.max(0, pendingTimers - 1);
        pendingQueue.push(job);
        scheduleFlush();
      }, delayMs);
      if (typeof timer.unref === 'function') timer.unref();
      return;
    }

    stats.failed += 1;
    recordDeadLetter(job, err);
    if (process.env.NODE_ENV !== 'test') {
      logger.warn({ jobName: job.name, jobId: job.id, err: err?.message }, 'Background job exhausted retries');
    }
  }
};

const pumpQueue = () => {
  flushScheduled = false;
  while (activeWorkers < DEFAULT_CONCURRENCY && pendingQueue.length > 0) {
    const job = pendingQueue.shift();
    activeWorkers += 1;
    Promise.resolve()
      .then(() => executeJob(job))
      .finally(() => {
        activeWorkers -= 1;
        if (pendingQueue.length > 0) {
          scheduleFlush();
        }
      });
  }
};

const scheduleFlush = () => {
  if (flushScheduled) return;
  flushScheduled = true;
  setImmediate(pumpQueue);
};

/**
 * Enqueues a background job without blocking the HTTP response.
 * Returns immediately with `{ queued, id, mode }`.
 *
 * @param {string} name
 * @param {any} payload
 * @param {{ maxRetries?: number, backoffMs?: number, delayMs?: number }} [options]
 */
const enqueueJob = async (name, payload, options = {}) => {
  if (draining) {
    stats.dropped += 1;
    return { queued: false, reason: 'draining', id: null, mode: queueMode };
  }

  const id = crypto.randomUUID();
  const maxRetries = options.maxRetries !== undefined ? options.maxRetries : DEFAULT_MAX_RETRIES;
  const backoffMs = options.backoffMs !== undefined ? options.backoffMs : 50;

  // 1. BullMQ (when installed and initialized with REDIS_URL)
  if (queueMode === 'bullmq' && bullQueue) {
    try {
      const added = await bullQueue.add(name, payload, {
        jobId: id,
        attempts: maxRetries + 1,
        backoff: { type: 'exponential', delay: Math.max(100, backoffMs) },
        delay: options.delayMs || 0,
        removeOnComplete: 500,
        removeOnFail: 200,
      });
      stats.enqueued += 1;
      return { queued: true, id: added.id || id, mode: 'bullmq' };
    } catch (err) {
      logger.warn({ err: err?.message, jobName: name }, 'BullMQ enqueue failed; falling back to in-process worker');
    }
  }

  // 2. Optional Redis list push (when a test/custom Redis client is provided)
  if (redisClientOverride && typeof redisClientOverride.rpush === 'function') {
    try {
      await redisClientOverride.rpush(
        REDIS_QUEUE_KEY,
        JSON.stringify({ id, name, payload, maxRetries, backoffMs, enqueuedAt: Date.now() })
      );
      stats.enqueued += 1;
      // Still process via local worker in single-node fallback test mode unless caller disables
      if (!options.redisOnly) {
        pendingQueue.push({ id, name, payload, attempt: 1, maxRetries, backoffMs });
        scheduleFlush();
      }
      return { queued: true, id, mode: 'redis_list' };
    } catch {
      // Fall through to in-process
    }
  }

  // 3. Graceful non-blocking in-process worker fallback
  if (pendingQueue.length >= DEFAULT_MAX_PENDING) {
    stats.dropped += 1;
    logger.warn({ jobName: name, pending: pendingQueue.length }, 'In-process job queue full; dropping job');
    return { queued: false, reason: 'queue_full', id: null, mode: 'in_process' };
  }

  stats.enqueued += 1;
  const job = { id, name, payload, attempt: 1, maxRetries, backoffMs };
  if (options.delayMs > 0) {
    pendingTimers += 1;
    const timer = setTimeout(() => {
      pendingTimers = Math.max(0, pendingTimers - 1);
      pendingQueue.push(job);
      scheduleFlush();
    }, options.delayMs);
    if (typeof timer.unref === 'function') timer.unref();
  } else {
    pendingQueue.push(job);
    scheduleFlush();
  }

  return { queued: true, id, mode: 'in_process' };
};

/**
 * Waits until all currently queued & active in-process jobs settle (useful in tests & shutdown).
 */
const waitForQueueIdle = async (timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (
    (pendingQueue.length > 0 || activeWorkers > 0 || pendingTimers > 0) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return pendingQueue.length === 0 && activeWorkers === 0 && pendingTimers === 0;
};

const closeJobQueue = async () => {
  draining = true;
  await waitForQueueIdle(5000);
  const closers = [];
  if (bullWorker) closers.push(bullWorker.close().catch(() => {}));
  if (bullQueue) closers.push(bullQueue.close().catch(() => {}));
  await Promise.allSettled(closers);
  bullWorker = null;
  bullQueue = null;
  draining = false;
};

const getQueueStatus = () => ({
  mode: queueMode,
  pending: pendingQueue.length,
  active: activeWorkers,
  scheduledRetries: pendingTimers,
  registeredHandlers: Array.from(handlers.keys()),
  stats: { ...stats },
  recentDeadLetters: deadLetter.slice(-5),
});

const resetQueueStatsForTesting = () => {
  stats.enqueued = 0;
  stats.processed = 0;
  stats.failed = 0;
  stats.retried = 0;
  stats.dropped = 0;
  stats.deadLettered = 0;
  deadLetter.length = 0;
  pendingQueue.length = 0;
  activeWorkers = 0;
  pendingTimers = 0;
  flushScheduled = false;
  draining = false;
};

// ---------------------------------------------------------------------------
// Built-in Domain Job Handlers
// ---------------------------------------------------------------------------

/**
 * Async Notification Creator (`notification.create`).
 */
registerJobHandler('notification.create', async (payload) => {
  const prisma = require('../config/db');
  if (!payload || !payload.userId || !payload.type || !payload.title || !payload.message) return null;
  if (!prisma.notification || typeof prisma.notification.create !== 'function') return null;

  return prisma.notification.create({
    data: {
      userId: payload.userId,
      type: payload.type,
      title: payload.title,
      message: payload.message,
      link: payload.link || null,
      metadata: payload.metadata || undefined,
    },
  });
});

/**
 * Async Image WebP Optimization (`image.optimize`).
 * Converts a data URI to WebP and optionally updates a DB model field.
 */
registerJobHandler('image.optimize', async (payload) => {
  const { processImageValue } = require('./uploadSecurity');
  if (!payload || !payload.dataUri) return null;
  const optimized = await processImageValue(payload.dataUri, payload.options || {});

  if (payload.model && payload.recordId && payload.field) {
    const prisma = require('../config/db');
    const delegate = prisma[payload.model];
    if (delegate && typeof delegate.update === 'function') {
      await delegate.update({
        where: { id: payload.recordId },
        data: { [payload.field]: optimized },
      });
    }
  }
  return { optimizedBytes: optimized ? optimized.length : 0 };
});

/**
 * Async Moderation / Chat Safety Scan (`moderation.scan`).
 * Audits content for phone/email/UPI/link leaks without blocking writes.
 */
registerJobHandler('moderation.scan', async (payload) => {
  const { inspectChatMessage } = require('./chatSafety');
  if (!payload || typeof payload.text !== 'string') return { safe: true };

  const result = inspectChatMessage(payload.text);
  if (!result.safe && payload.userId) {
    const prisma = require('../config/db');
    if (prisma.chatSafetyEvent && typeof prisma.chatSafetyEvent.create === 'function') {
      await prisma.chatSafetyEvent.create({
        data: {
          userId: payload.userId,
          chatId: payload.chatId || null,
          violationType: result.primaryType,
          snippetRedacted: result.redactedSnippet,
          actionTaken: payload.actionTaken || 'ASYNC_FLAG',
        },
      }).catch(() => {});
    }
  }
  return result;
});

/**
 * Async OTP Email Sender (`otp.send`) wrapped in `otpEmailBreaker`.
 */
registerJobHandler('otp.send', async (payload) => {
  const { Resend } = require('resend');
  const { otpEmailBreaker } = require('./circuitBreaker');
  if (!payload || !payload.to || !payload.html) return null;
  if (!process.env.RESEND_API_KEY) {
    logger.warn({ to: '[REDACTED]' }, 'otp.send skipped: RESEND_API_KEY not configured');
    return { skipped: true };
  }
  const resend = new Resend(process.env.RESEND_API_KEY);
  return otpEmailBreaker.execute(async () => {
    const res = await resend.emails.send({
      from: payload.from || 'onboarding@resend.dev',
      to: payload.to,
      subject: payload.subject || 'Your JhoomRahi Verification Code',
      html: payload.html,
    });
    if (res?.error) {
      throw new Error(res.error.message || 'Resend API returned an error');
    }
    return res;
  });
});

module.exports = {
  initJobQueue,
  closeJobQueue,
  registerJobHandler,
  enqueueJob,
  waitForQueueIdle,
  getQueueStatus,
  setQueueRedisClientForTesting,
  resetQueueStatsForTesting,
};
