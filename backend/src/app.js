const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const AppError = require('./utils/AppError');
const { notFound, errorHandler } = require('./middlewares/errorMiddleware');
const { apiLimiter } = require('./middlewares/rateLimiters');
const { compressionMiddleware } = require('./middlewares/compressionMiddleware');
const { csrfProtection, getAllowedOrigins } = require('./middlewares/csrfMiddleware');
const { xssSanitizeMiddleware } = require('./utils/sanitize');
const { requestIdMiddleware, httpLoggerMiddleware } = require('./utils/logger');
const { metricsMiddleware, getMetricsSnapshot } = require('./utils/metrics');
const { requestTimeoutMiddleware } = require('./utils/httpClient');
const { getCacheStatus } = require('./utils/cache');
const { getQueueStatus } = require('./utils/jobQueue');
const { getAllCircuitBreakersStatus } = require('./utils/circuitBreaker');
const prisma = require('./config/db');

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
const searchRoutes = require('./routes/searchRoutes');

const app = express();

// Reverse proxy (Render/Railway/Nginx) support
app.set('trust proxy', 1);

// 1. Correlation Request ID & Latency Metrics
app.use(requestIdMiddleware);
app.use(metricsMiddleware);

// 2. Structured Request Logging (Pino with Request ID + PII redaction)
app.use(httpLoggerMiddleware);

// 3. Hardened Security Headers (preserve cross-origin images for Vercel <-> Render)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: process.env.NODE_ENV === 'production'
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
    frameguard: { action: 'deny' },
    noSniff: true,
    hidePoweredBy: true,
  })
);

// 4. Brotli (preferred) / Gzip Compression
app.use(compressionMiddleware());

// 5. Hard Request Timeout Guard
app.use(requestTimeoutMiddleware());

// 6. CORS Whitelist (Vercel + Localhost + Env)
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || getAllowedOrigins().has(origin)) {
        return callback(null, true);
      }
      return callback(new AppError(`Origin '${origin}' is not allowed by CORS policy.`, 403));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'X-Requested-With',
      'X-Request-Id',
      'Idempotency-Key',
      'X-Idempotency-Key',
    ],
    exposedHeaders: ['X-Request-Id', 'X-Response-Time', 'X-Cache', 'X-Idempotency-Replay'],
  })
);

// 7. Global API Rate Limiting (per-route stricter limiters applied inside route modules)
app.use('/api', apiLimiter);

// 8. Body & Cookie Parsers
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));
app.use(cookieParser());

// 9. XSS & Prototype-Pollution Sanitization for JSON/query inputs
app.use(xssSanitizeMiddleware);

// 10. CSRF Protection (Origin/Referer verification + double-submit / custom header)
app.use('/api', csrfProtection);

// 11. Health & Observability Endpoints (Load Balancer Liveness + Readiness Probes)
const livenessHandler = (req, res) => {
  res.status(200).json({
    success: true,
    status: 'ok',
    environment: process.env.NODE_ENV || 'development',
    instanceId: process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || String(process.pid),
    stateless: true,
    uptimeSeconds: Math.round(process.uptime()),
    requestId: req.requestId,
    timestamp: new Date().toISOString(),
  });
};
app.get('/api/v1/health', livenessHandler);
app.get('/api/v1/health/live', livenessHandler);

const readinessHandler = async (req, res) => {
  const startedAt = Date.now();
  let dbStatus = 'ok';
  let dbError = null;
  let dbLatencyMs = 0;

  try {
    if (typeof prisma.$queryRaw === 'function') {
      await prisma.$queryRaw`SELECT 1`;
    } else if (prisma.user && typeof prisma.user.count === 'function') {
      await prisma.user.count();
    }
    dbLatencyMs = Date.now() - startedAt;
  } catch (err) {
    dbStatus = 'error';
    dbLatencyMs = Date.now() - startedAt;
    dbError = process.env.NODE_ENV === 'production' ? 'Database connectivity check failed.' : err.message;
  }

  const cache = await getCacheStatus();
  const queue = getQueueStatus();
  const circuitBreakers = getAllCircuitBreakersStatus();
  const isHealthy = dbStatus === 'ok';

  return res.status(isHealthy ? 200 : 503).json({
    success: isHealthy,
    status: isHealthy ? 'ok' : 'degraded',
    instanceId: process.env.INSTANCE_ID || process.env.RENDER_INSTANCE_ID || String(process.pid),
    db: {
      status: dbStatus,
      latencyMs: dbLatencyMs,
      ...(dbError ? { error: dbError } : {}),
    },
    cache,
    queue,
    circuitBreakers,
    timestamp: new Date().toISOString(),
  });
};
app.get('/api/v1/health/db', readinessHandler);
app.get('/api/v1/health/ready', readinessHandler);

const metricsHandler = (req, res) => {
  const snapshot = getMetricsSnapshot();
  return res.status(200).json({
    success: true,
    data: {
      ...snapshot,
      queue: getQueueStatus(),
      circuitBreakers: getAllCircuitBreakersStatus(),
    },
  });
};

app.get('/api/v1/health/metrics', metricsHandler);
app.get('/metrics', metricsHandler);

// 12. API Routes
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
app.use('/api/v1/search', searchRoutes);

// 13. 404 & Error Handler
app.use(notFound);
app.use(errorHandler);

module.exports = app;
