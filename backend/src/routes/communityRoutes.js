const express = require('express');
const validate = require('../middlewares/validate');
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

router.get('/', validate(communityQuerySchema, 'query'), getCommunities);
router.get('/:id', validate(communityIdParamSchema, 'params'), getCommunityById);
router.get('/:id/posts', validate(communityIdParamSchema, 'params'), getCommunityPosts);

router.post('/', protect, validate(createCommunitySchema), createCommunity);
router.post(
  '/:id/posts',
  protect,
  validate(communityIdParamSchema, 'params'),
  validate(createCommunityPostSchema),
  createCommunityPost
);
router.post(
  '/:id/posts/:postId/like',
  protect,
  validate(communityPostParamSchema, 'params'),
  toggleCommunityPostLike
);
router.put(
  '/:id/posts/:postId',
  protect,
  validate(communityPostParamSchema, 'params'),
  validate(updateCommunityPostSchema),
  updateCommunityPost
);
router.delete(
  '/:id/posts/:postId',
  protect,
  validate(communityPostParamSchema, 'params'),
  deleteCommunityPost
);
router.put(
  '/:id',
  protect,
  validate(communityIdParamSchema, 'params'),
  validate(updateCommunitySchema),
  updateCommunity
);
router.delete('/:id', protect, validate(communityIdParamSchema, 'params'), deleteCommunity);

router.post('/:id/join', protect, validate(communityIdParamSchema, 'params'), joinCommunity);
router.delete('/:id/leave', protect, validate(communityIdParamSchema, 'params'), leaveCommunity);

module.exports = router;
