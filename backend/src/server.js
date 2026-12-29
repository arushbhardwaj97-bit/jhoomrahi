require('dotenv').config();

// Initialize OpenTelemetry tracing BEFORE loading Express/HTTP/Prisma
const { initTracing, shutdownTracing } = require('./utils/tracing');
initTracing();

const http = require('http');
const app = require('./app');
const prisma = require('./config/db');
const { initSocket } = require('./socket');
const { initRedis, closeRedis } = require('./utils/cache');
const { initJobQueue, closeJobQueue } = require('./utils/jobQueue');
const { logger, captureException } = require('./utils/logger');

const PORT = Number(process.env.PORT) || 5000;

const REQUIRED_ENV_VARS = ['DATABASE_URL', 'JWT_SECRET'];

const validateEnv = () => {
  const missing = REQUIRED_ENV_VARS.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
};

let server;
let io;
let shuttingDown = false;

const shutdown = async (signal, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutdown signal received; draining connections.');

  const forceExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit.');
    process.exit(exitCode || 1);
  }, 10000);
  if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

  try {
    if (io) {
      io.close();
    }

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    await Promise.allSettled([
      closeJobQueue(),
      closeRedis(),
      prisma.$disconnect(),
      shutdownTracing(),
    ]);

    logger.info('HTTP server, Socket.io, Redis, Prisma, and tracing shut down cleanly.');
    process.exit(exitCode);
  } catch (err) {
    logger.error({ err: err.message }, 'Error during graceful shutdown.');
    process.exit(1);
  }
};

process.on('uncaughtException', (err) => {
  captureException(err, { fatal: true, source: 'uncaughtException' });
  process.exit(1);
});

process.on('unhandledRejection', (err) => {
  captureException(err instanceof Error ? err : new Error(String(err)), {
    fatal: true,
    source: 'unhandledRejection',
  });
  shutdown('unhandledRejection', 1);
});

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));

const startServer = async () => {
  try {
    validateEnv();
    await prisma.$connect();
    logger.info('Connected to PostgreSQL via Prisma.');

    // Optional Redis cache & background job queue (gracefully falls back when REDIS_URL unset/unavailable)
    initRedis();
    initJobQueue();

    server = http.createServer(app);
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
    io = initSocket(server);
    logger.info('Socket.io server initialized.');

    server.listen(PORT, () => {
      logger.info(
        { port: PORT, env: process.env.NODE_ENV || 'development' },
        'JhoomRahi API & WebSockets server listening.'
      );
    });
  } catch (err) {
    captureException(err, { source: 'startServer' });
    await prisma.$disconnect().catch(() => {});
    process.exit(1);
  }
};

startServer();
