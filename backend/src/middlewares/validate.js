const AppError = require('../utils/AppError');

/**
 * Middleware factory that validates req[target] against a Zod schema.
 * Replaces req[target] with parsed/sanitized data on success.
 *
 * @param {import('zod').ZodTypeAny} schema
 * @param {'body' | 'query' | 'params'} [target='body']
 */
const validate = (schema, target = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[target]);

  if (!result.success) {
    const formattedErrors = result.error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join('.') : target,
      message: issue.message,
    }));

    return next(new AppError('Validation failed.', 400, formattedErrors));
  }

  req[target] = result.data;
  return next();
};

module.exports = validate;
