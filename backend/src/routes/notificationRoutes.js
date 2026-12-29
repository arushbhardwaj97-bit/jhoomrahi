const express = require('express');
const { z } = require('zod');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} = require('../controllers/notificationController');

const notificationIdParamSchema = z.object({
  id: z.string().uuid('Invalid notification ID format.'),
});

const router = express.Router();

router.use(protect);

router.get('/', getNotifications);
router.patch('/read-all', markAllNotificationsRead);
router.patch('/:id/read', validate(notificationIdParamSchema, 'params'), markNotificationRead);

module.exports = router;
