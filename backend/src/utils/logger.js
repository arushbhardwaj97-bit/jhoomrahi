const crypto = require('crypto');

let pino = null;
let pinoHttp = null;
try {
  pino = require('pino');
  pinoHttp = require('pino-http');
} catch {
  pino = null;
  pinoHttp = null;
}

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.securityAnswer1',
  '*.securityAnswer2',
  '*.resetToken',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.otpCode',
];

const createFallbackLogger = () => {
  const emit = (level, obj, msg) => {
    const payload =
      typeof obj === 'string'
        ? { level, time: new Date().toISOString(), msg: obj }
        : { level, time: new Date().toISOString(), ...obj, ...(msg ? { msg } : {}) };
    if (process.env.NODE_ENV === 'test' && level === 'info') return;
    const stream = level === 'error' || level === 'fatal' ? console.error : console.log;
    stream(JSON.stringify(payload));
  };
  return {
    trace: (o, m) => emit('trace', o, m),
    debug: (o, m) => emit('debug', o, m),
    info: (o, m) => emit('info', o, m),
    warn: (o, m) => emit('warn', o, m),
    error: (o, m) => emit('error', o, m),
    fatal: (o, m) => emit('fatal', o, m),
    child: () => createFallbackLogger(),
  };
};

const isTest = process.env.NODE_ENV === 'test';
const logger = pino
  ? pino({
      level: process.env.LOG_LEVEL || (isTest ? 'silent' : process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
      redact: {
        paths: REDACT_PATHS,
        censor: '[REDACTED]',
      },
      base: {
        service: process.env.OTEL_SERVICE_NAME || 'jhoomrahi-backend',
        env: process.env.NODE_ENV || 'development',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    })
  : createFallbackLogger();

const SAFE_REQUEST_ID_REGEX = /^[a-zA-Z0-9._-]{8,64}$/;

/**
 * Correlation/Request ID middleware.
 * Honors safe incoming `X-Request-Id` header or generates a UUIDv4.
 * Always echoes `X-Request-Id` on the response and binds `req.requestId` / `req.id`.
 */
const requestIdMiddleware = (req, res, next) => {
  const incoming = req.get('x-request-id');
  const requestId =
    incoming && SAFE_REQUEST_ID_REGEX.test(incoming.trim())
      ? incoming.trim()
      : crypto.randomUUID();
  req.id = requestId;
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  return next();
};

const httpLoggerMiddleware = pinoHttp
  ? pinoHttp({
      logger,
      genReqId: (req) => req.id || crypto.randomUUID(),
      customLogLevel: (req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        if (req.url === '/api/v1/health') return 'debug';
        return 'info';
      },
      customSuccessMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
      customErrorMessage: (req, res, err) => `${req.method} ${req.url} ${res.statusCode} - ${err.message}`,
      serializers: {
        req: (req) => ({
          id: req.id,
          method: req.method,
          url: req.url,
          remoteAddress: req.remoteAddress,
        }),
        res: (res) => ({
          statusCode: res.statusCode,
        }),
      },
    })
  : (req, res, next) => {
      const start = process.hrtime.bigint();
      res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        logger.info(
          {
            reqId: req.id,
            method: req.method,
            url: req.originalUrl,
            statusCode: res.statusCode,
            responseTimeMs: Number(ms.toFixed(2)),
          },
          'request completed'
        );
      });
      next();
    };

/**
 * Lightweight pluggable error tracking hook (Sentry/Datadog/webhook compatible).
 */
const errorTrackingHooks = [];
const registerErrorHook = (fn) => {
  if (typeof fn === 'function') errorTrackingHooks.push(fn);
};

const captureException = (err, context = {}) => {
  logger.error(
    {
      err: {
        name: err?.name,
        message: err?.message,
        code: err?.code,
        stack: err?.stack,
      },
      ...context,
    },
    'unhandled exception captured'
  );

  for (const hook of errorTrackingHooks) {
    try {
      hook(err, context);
    } catch {
      // Never let a tracking hook crash the request path
    }
  }
};

module.exports = {
  logger,
  requestIdMiddleware,
  httpLoggerMiddleware,
  registerErrorHook,
  captureException,
};
