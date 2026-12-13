const AppError = require('./AppError');

/**
 * Enforces BOLA ownership check: only the resource owner/creator or an ADMIN may proceed.
 * @param {string} ownerId
 * @param {{ id: string, role: string }} user
 * @param {string} [resourceLabel='resource']
 */
const assertOwnerOrAdmin = (ownerId, user, resourceLabel = 'resource') => {
  if (!user || (ownerId !== user.id && user.role !== 'ADMIN')) {
    throw new AppError(`Forbidden: You do not have permission to modify this ${resourceLabel}.`, 403);
  }
};

module.exports = {
  assertOwnerOrAdmin,
};
