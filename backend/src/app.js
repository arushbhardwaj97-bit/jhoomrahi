const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const AppError = require('./utils/AppError');
const { notFound, errorHandler } = require('./middlewares/errorMiddleware');
const authRoutes = require('./routes/authRoutes');
const pgRoutes = require('./routes/pgRoutes');
const roommateRoutes = require('./routes/roommateRoutes');
const tripRoutes = require('./routes/tripRoutes');
const communityRoutes = require('./routes/communityRoutes');
const connectionRoutes = require('./routes/connectionRoutes');
const chatRoutes = require('./routes/chatRoutes');
const userRoutes = require('./routes/userRoutes');
const placeRoutes = require('./routes/placeRoutes');
const reportRoutes = require('./routes/reportRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();

// Reverse proxy (Render/Railway/Nginx) support
app.set('trust proxy', 1);

// 1. Security Headers (cross-origin images allow karo taaki Vercel pe images load ho)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// 2. CORS Whitelist (Vercel + Localhost + Env)
const getAllowedOrigins = () => {
  const rawEnv = [process.env.CORS_ORIGIN, process.env.CORS_ALLOWED_ORIGINS]
    .filter(Boolean)
    .join(',');
  const envOrigins = rawEnv
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Array.from(
    new Set([
      'https://jhoomrahi.vercel.app',
      'http://localhost:5500',
      'http://127.0.0.1:5500',
      ...envOrigins,
    ])
  );
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || getAllowedOrigins().includes(origin)) {
        return callback(null, true);
      }
      return callback(new AppError(`Origin '${origin}' is not allowed by CORS policy.`, 403));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// 3. Logging
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// 4. Rate Limiting
const apiLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    status: 'fail',
    message: 'Too many requests from this IP. Please try again later.',
  },
});
app.use('/api', apiLimiter);

// 5. Parsers (sirf ek baar)
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(cookieParser());

// 6. Health Check
app.get('/api/v1/health', (req, res) => {
  res.status(200).json({
    success: true,
    status: 'ok',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
  });
});

// 7. API Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/pgs', pgRoutes);
app.use('/api/v1/roommates', roommateRoutes);
app.use('/api/v1/trips', tripRoutes);
app.use('/api/v1/communities', communityRoutes);
app.use('/api/v1/connections', connectionRoutes);
app.use('/api/v1/chats', chatRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/discover', placeRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/admin', adminRoutes);

// 8. 404 & Error Handler
app.use(notFound);
app.use(errorHandler);

module.exports = app;