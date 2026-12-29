const express = require('express');
const validate = require('../middlewares/validate');
const { protect, restrictTo } = require('../middlewares/authMiddleware');
const {
  uuidParamSchema,
  moderateSchema,
  updateReportSchema,
  updateUserSafetySchema,
} = require('../validators/adminValidator');
const {
  getAdminStats,
  getModerationQueue,
  moderatePG,
  moderateTrip,
  moderatePost,
  updateReport,
  getAdminUsers,
  updateUserSafety,
} = require('../controllers/adminController');

const router = express.Router();

router.use(protect, restrictTo('ADMIN'));

router.get('/stats', getAdminStats);
router.get('/moderation', getModerationQueue);
router.get('/users', getAdminUsers);

router.patch('/pgs/:id/moderate', validate(uuidParamSchema, 'params'), validate(moderateSchema), moderatePG);
router.patch('/trips/:id/moderate', validate(uuidParamSchema, 'params'), validate(moderateSchema), moderateTrip);
router.patch('/posts/:id/moderate', validate(uuidParamSchema, 'params'), validate(moderateSchema), moderatePost);
router.patch('/reports/:id', validate(uuidParamSchema, 'params'), validate(updateReportSchema), updateReport);
router.patch('/users/:id/safety', validate(uuidParamSchema, 'params'), validate(updateUserSafetySchema), updateUserSafety);

module.exports = router;
