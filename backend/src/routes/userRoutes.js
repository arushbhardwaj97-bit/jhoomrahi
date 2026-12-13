const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const {
  userSearchQuerySchema,
  updateMeSchema,
  sessionIdParamSchema,
} = require('../validators/userValidator');
const { searchUsers, updateMyProfile } = require('../controllers/userController');
const {
  getActiveSessions,
  revokeSession,
  revokeOtherSessions,
} = require('../controllers/authController');

const router = express.Router();

router.use(protect);

router.get('/search', validate(userSearchQuerySchema, 'query'), searchUsers);
router.put('/me', validate(updateMeSchema), updateMyProfile);

router.get('/sessions', getActiveSessions);
router.delete('/sessions', revokeOtherSessions);
router.delete('/sessions/:id', validate(sessionIdParamSchema, 'params'), revokeSession);

module.exports = router;
