const express = require('express');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const { userSearchQuerySchema, updateMeSchema } = require('../validators/userValidator');
const { searchUsers, updateMyProfile } = require('../controllers/userController');

const router = express.Router();

router.use(protect);

router.get('/search', validate(userSearchQuerySchema, 'query'), searchUsers);
router.put('/me', validate(updateMeSchema), updateMyProfile);

module.exports = router;
