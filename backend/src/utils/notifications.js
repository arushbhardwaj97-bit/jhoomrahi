/**
 * Non-fatal notification creator helpers.
 * Never throws so primary user flows (connect, join trip, moderate) stay resilient.
 * Supports non-blocking dispatch via the job queue (`enqueueNotification`).
 */
const { enqueueJob } = require('./jobQueue');

async function createNotification(prisma, { userId, type, title, message, link = null, metadata = null }) {
  if (!userId || !type || !title || !message) return null;
  try {
    return await prisma.notification.create({
      data: {
        userId,
        type,
        title,
        message,
        link,
        metadata: metadata || undefined,
      },
    });
  } catch (err) {
    console.warn('[Notification] Failed to create notification:', err.message);
    return null;
  }
}

/**
 * Enqueues notification creation onto the background job queue so HTTP responses
 * do not wait on notification persistence.
 */
function enqueueNotification(payload) {
  if (!payload || !payload.userId || !payload.type || !payload.title || !payload.message) {
    return Promise.resolve({ queued: false });
  }
  return enqueueJob('notification.create', payload);
}

module.exports = {
  createNotification,
  enqueueNotification,
};
