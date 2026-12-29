const express = require('express');
const validate = require('../middlewares/validate');
const { protect, optionalProtect } = require('../middlewares/authMiddleware');
const {
  userIdParamSchema,
  userSearchQuerySchema,
  blockUserSchema,
  updateMeSchema,
  sessionIdParamSchema,
} = require('../validators/userValidator');
const {
  searchUsers,
  getPublicUserProfile,
  updateMyProfile,
  getBlockedUsers,
  blockUser,
  unblockUser,
} = require('../controllers/userController');
const {
  getActiveSessions,
  revokeSession,
  revokeOtherSessions,
} = require('../controllers/authController');

const router = express.Router();

// Private authenticated routes (placed before /:id so static paths match first)
router.get('/search', protect, validate(userSearchQuerySchema, 'query'), searchUsers);
router.put('/me', protect, validate(updateMeSchema), updateMyProfile);
router.get('/blocked', protect, getBlockedUsers);

router.get('/sessions', protect, getActiveSessions);
router.delete('/sessions', protect, revokeOtherSessions);
router.delete('/sessions/:id', protect, validate(sessionIdParamSchema, 'params'), revokeSession);

// Block / unblock
router.post('/:id/block', protect, validate(userIdParamSchema, 'params'), validate(blockUserSchema), blockUser);
router.delete('/:id/block', protect, validate(userIdParamSchema, 'params'), unblockUser);

// Public user profile view (respects privacy settings & viewer connection context)
router.get('/:id', optionalProtect, validate(userIdParamSchema, 'params'), getPublicUserProfile);

module.exports = router;
