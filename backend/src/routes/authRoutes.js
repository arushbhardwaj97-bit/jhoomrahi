const express = require('express');
const { authLimiter } = require('../middlewares/rateLimiters');
const { issueCsrfCookie } = require('../middlewares/csrfMiddleware');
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

// CSRF token issuer (supports Vercel <-> Render cross-site double-submit / header flow)
router.get('/csrf-token', (req, res) => {
  const csrfToken = issueCsrfCookie(res, req.cookies?.csrfToken);
  return res.status(200).json({
    success: true,
    data: { csrfToken },
  });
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
