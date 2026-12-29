const express = require('express');
const validate = require('../middlewares/validate');
const { searchLimiter, writeLimiter } = require('../middlewares/rateLimiters');
const { idempotency } = require('../middlewares/idempotencyMiddleware');
const { protect } = require('../middlewares/authMiddleware');
const {
  communityIdParamSchema,
  communityPostParamSchema,
  createCommunitySchema,
  updateCommunitySchema,
  createCommunityPostSchema,
  updateCommunityPostSchema,
  communityQuerySchema,
} = require('../validators/communityValidator');
const {
  getCommunities,
  getCommunityById,
  createCommunity,
  updateCommunity,
  deleteCommunity,
  joinCommunity,
  leaveCommunity,
  getCommunityPosts,
  createCommunityPost,
  updateCommunityPost,
  deleteCommunityPost,
  toggleCommunityPostLike,
} = require('../controllers/communityController');

const router = express.Router();

router.get('/', searchLimiter, validate(communityQuerySchema, 'query'), getCommunities);
router.get('/:id', validate(communityIdParamSchema, 'params'), getCommunityById);
router.get('/:id/posts', searchLimiter, validate(communityIdParamSchema, 'params'), getCommunityPosts);

router.post('/', protect, writeLimiter, idempotency(), validate(createCommunitySchema), createCommunity);
router.post(
  '/:id/posts',
  protect,
  writeLimiter,
  idempotency(),
  validate(communityIdParamSchema, 'params'),
  validate(createCommunityPostSchema),
  createCommunityPost
);
router.post(
  '/:id/posts/:postId/like',
  protect,
  writeLimiter,
  validate(communityPostParamSchema, 'params'),
  toggleCommunityPostLike
);
router.put(
  '/:id/posts/:postId',
  protect,
  writeLimiter,
  validate(communityPostParamSchema, 'params'),
  validate(updateCommunityPostSchema),
  updateCommunityPost
);
router.delete(
  '/:id/posts/:postId',
  protect,
  writeLimiter,
  validate(communityPostParamSchema, 'params'),
  deleteCommunityPost
);
router.put(
  '/:id',
  protect,
  writeLimiter,
  validate(communityIdParamSchema, 'params'),
  validate(updateCommunitySchema),
  updateCommunity
);
router.delete('/:id', protect, writeLimiter, validate(communityIdParamSchema, 'params'), deleteCommunity);

router.post('/:id/join', protect, writeLimiter, idempotency(), validate(communityIdParamSchema, 'params'), joinCommunity);
router.delete('/:id/leave', protect, writeLimiter, validate(communityIdParamSchema, 'params'), leaveCommunity);

module.exports = router;
