const express = require('express');
const rateLimit = require('express-rate-limit');
const validate = require('../middlewares/validate');
const { protect } = require('../middlewares/authMiddleware');
const {
  registerSchema,
  loginSchema,
  forgotPasswordQuestionsSchema,
  verifySecurityAnswersSchema,
  resetPasswordSchema,
} = require('../utils/authValidator');
const {
  register,
  login,
  refresh,
  logout,
  getMe,
  getSecurityQuestions,
  verifySecurityAnswers,
  resetPassword,
} = require('../controllers/authController');

const router = express.Router();

// Stricter rate limiting on authentication endpoints to mitigate brute-force attacks
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    status: 'fail',
    message: 'Too many authentication attempts. Please try again after 15 minutes.',
  },
});

router.post('/register', authLimiter, validate(registerSchema), register);
router.post('/login', authLimiter, validate(loginSchema), login);
router.post(
  '/forgot-password/questions',
  authLimiter,
  validate(forgotPasswordQuestionsSchema),
  getSecurityQuestions
);
router.post(
  '/forgot-password/verify',
  authLimiter,
  validate(verifySecurityAnswersSchema),
  verifySecurityAnswers
);
router.post(
  '/forgot-password/reset',
  authLimiter,
  validate(resetPasswordSchema),
  resetPassword
);
router.post('/refresh', authLimiter, refresh);
router.post('/logout', logout);
router.get('/me', protect, getMe);

module.exports = router;
