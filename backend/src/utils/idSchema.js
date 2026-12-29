const { z } = require('zod');

/**
 * Matches standard UUIDs and safe slug identifiers (e.g. "demo-pg-hyd-gb-04", "place-food-blr-01").
 * Rejects SQL injection chars, path traversal, quotes, whitespace, and overly short/long inputs.
 */
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,64}$/;

const safeIdSchema = (label = 'ID') =>
  z
    .string({ required_error: `${label} is required.` })
    .trim()
    .regex(SAFE_ID_REGEX, `Invalid ${label} format.`);

module.exports = {
  SAFE_ID_REGEX,
  safeIdSchema,
};
