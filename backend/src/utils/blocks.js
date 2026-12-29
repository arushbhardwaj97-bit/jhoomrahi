/**
 * User block lookup helpers.
 */

/**
 * Returns true if either user has blocked the other.
 */
async function isBlockedBetween(prisma, userAId, userBId) {
  if (!userAId || !userBId || userAId === userBId) return false;
  const block = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: userAId, blockedId: userBId },
        { blockerId: userBId, blockedId: userAId },
      ],
    },
    select: { id: true },
  });
  return Boolean(block);
}

/**
 * Returns a Set of all user IDs blocked by or blocking `userId`.
 */
async function getBlockedUserIds(prisma, userId) {
  if (!userId) return new Set();
  const rows = await prisma.userBlock.findMany({
    where: {
      OR: [{ blockerId: userId }, { blockedId: userId }],
    },
    select: { blockerId: true, blockedId: true },
  });
  const set = new Set();
  for (const row of rows) {
    if (row.blockerId === userId) set.add(row.blockedId);
    else set.add(row.blockerId);
  }
  return set;
}

module.exports = {
  isBlockedBetween,
  getBlockedUserIds,
};
