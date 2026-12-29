/**
 * Non-fatal notification creator helper.
 * Never throws so primary user flows (connect, join trip, moderate) stay resilient.
 */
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

module.exports = {
  createNotification,
};
