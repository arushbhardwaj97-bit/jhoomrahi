/**
 * Public user Prisma select — intentionally EXCLUDES `role`, `email`, `password`,
 * and all admin/moderation fields so ADMIN status can NEVER leak publicly.
 */
const PUBLIC_USER_SELECT = {
  id: true,
  name: true,
  avatar: true,
  isVerified: true,
  trustScore: true,
};

/**
 * Internal/admin-only user select when moderation tools explicitly need role.
 */
const ADMIN_USER_SELECT = {
  ...PUBLIC_USER_SELECT,
  role: true,
};

/**
 * Masks privileged roles so public API payloads never reveal ADMIN status.
 * @param {string|null|undefined} role
 * @returns {string}
 */
const sanitizePublicRole = (role) => {
  const upper = String(role || '').trim().toUpperCase();
  if (!upper || upper === 'ADMIN' || upper === 'SUPERADMIN') {
    return 'MEMBER';
  }
  return upper;
};

/**
 * Sanitizes a user object before returning in any public API response.
 */
const sanitizePublicUser = (user) => {
  if (!user || typeof user !== 'object') return user;
  const copy = { ...user };
  if ('role' in copy) {
    copy.role = sanitizePublicRole(copy.role);
  }
  delete copy.password;
  delete copy.securityAnswer1;
  delete copy.securityAnswer2;
  return copy;
};

module.exports = {
  PUBLIC_USER_SELECT,
  ADMIN_USER_SELECT,
  sanitizePublicRole,
  sanitizePublicUser,
};
