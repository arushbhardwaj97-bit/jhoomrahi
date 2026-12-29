const AppError = require('../utils/AppError');
const { captureException, logger } = require('../utils/logger');

/**
 * Handles unmatched routes by forwarding a 404 AppError.
 */
const notFound = (req, res, next) => {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
};

/**
 * Normalizes known Prisma, JWT, Zod, and JSON parsing errors into clean responses.
 */
const normalizeError = (err) => {
  if (err instanceof AppError) {
    return err;
  }

  // Malformed JSON request body
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return new AppError('Invalid JSON payload in request body.', 400);
  }

  // Payload too large
  if (err.type === 'entity.too.large' || err.status === 413) {
    return new AppError('Request payload is too large.', 413);
  }

  // Zod validation error (if thrown directly inside a handler)
  if (err.name === 'ZodError' && Array.isArray(err.issues)) {
    const errors = err.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }));
    return new AppError('Validation failed.', 400, errors);
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return new AppError('Invalid authentication token.', 401);
  }
  if (err.name === 'TokenExpiredError') {
    return new AppError('Authentication token has expired.', 401);
  }

  // Prisma known request errors
  if (err.code === 'P2002') {
    const target = Array.isArray(err.meta?.target)
      ? err.meta.target.join(', ')
      : err.meta?.target || 'field';
    return new AppError(`Duplicate value for ${target}.`, 409);
  }
  if (err.code === 'P2025') {
    return new AppError('Requested resource was not found.', 404);
  }
  if (err.code === 'P2003') {
    return new AppError('Invalid reference to a related resource.', 400);
  }

  return err;
};

/**
 * Global Express error handling middleware.
 * Hides stack traces and internal error messages in production.
 */
const errorHandler = (err, req, res, next) => {
  const normalized = normalizeError(err);
  const isProduction = process.env.NODE_ENV === 'production';

  const statusCode = normalized.statusCode || 500;
  const status = normalized.status || (`${statusCode}`.startsWith('4') ? 'fail' : 'error');
  const isOperational = Boolean(normalized.isOperational);

  const context = {
    requestId: req.requestId || req.id,
    method: req.method,
    url: req.originalUrl,
    statusCode,
    userId: req.user?.id || null,
  };

  if (!isOperational || statusCode >= 500) {
    captureException(err, context);
  } else {
    logger.warn({ ...context, message: normalized.message }, 'Operational request error');
  }

  const responsePayload = {
    success: false,
    status,
    requestId: req.requestId || req.id,
    message:
      isProduction && !isOperational
        ? 'Internal server error. Please try again later.'
        : normalized.message || 'Internal server error.',
  };

  if (normalized.errors) {
    responsePayload.errors = normalized.errors;
  }

  if (!isProduction) {
    responsePayload.stack = err.stack;
  }

  res.status(statusCode).json(responsePayload);
};

module.exports = {
  notFound,
  errorHandler,
};
