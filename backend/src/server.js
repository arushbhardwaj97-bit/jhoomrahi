require('dotenv').config();

const http = require('http');
const app = require('./app');
const prisma = require('./config/db');
const { initSocket } = require('./socket');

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

const shutdown = async (signal, exitCode = 0) => {
  console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);

  if (io) {
    io.close();
  }

  if (server) {
    server.close(async () => {
      await prisma.$disconnect();
      console.log('[Server] HTTP server, Socket.io, and database connections closed.');
      process.exit(exitCode);
    });
  } else {
    await prisma.$disconnect();
    process.exit(exitCode);
  }
};

process.on('uncaughtException', (err) => {
  console.error('[Fatal] Uncaught Exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (err) => {
  console.error('[Fatal] Unhandled Rejection:', err);
  shutdown('unhandledRejection', 1);
});

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));

const startServer = async () => {
  try {
    validateEnv();
    await prisma.$connect();
    console.log('[Database] Connected to PostgreSQL via Prisma.');

    server = http.createServer(app);
    io = initSocket(server);
    console.log('[Socket] Socket.io server initialized.');

    server.listen(PORT, () => {
      console.log(
        `[Server] JhoomRahi API & WebSockets running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`
      );
    });
  } catch (err) {
    console.error('[Startup Error]', err.message);
    await prisma.$disconnect();
    process.exit(1);
  }
};

startServer();
