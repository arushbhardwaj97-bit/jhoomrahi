const { PrismaClient } = require('@prisma/client');
const { logger } = require('../utils/logger');

const globalForPrisma = globalThis;

const createPrismaClient = () => {
  const client = new PrismaClient({
    log:
      process.env.NODE_ENV === 'development'
        ? [
            { emit: 'event', level: 'query' },
            { emit: 'stdout', level: 'warn' },
            { emit: 'stdout', level: 'error' },
          ]
        : [{ emit: 'event', level: 'error' }],
  });

  const slowQueryThresholdMs = Number(process.env.SLOW_QUERY_THRESHOLD_MS) || 500;
  if (typeof client.$on === 'function') {
    if (process.env.NODE_ENV === 'development') {
      client.$on('query', (e) => {
        if (e.duration >= slowQueryThresholdMs) {
          logger.warn({ durationMs: e.duration, target: e.target }, 'Slow Prisma query detected');
        }
      });
    }
    if (process.env.NODE_ENV !== 'development') {
      client.$on('error', (e) => {
        logger.error({ target: e.target, message: e.message }, 'Prisma error event');
      });
    }
  }

  return client;
};

const prisma = globalForPrisma.__prisma || createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__prisma = prisma;
}

module.exports = prisma;
