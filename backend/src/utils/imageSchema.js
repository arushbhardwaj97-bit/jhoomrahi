const { z } = require('zod');

const DATA_IMAGE_REGEX = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/i;

/**
 * Validates an image reference as either an HTTP(S) URL or a Base64 image data URI.
 */
const imageStringSchema = z
  .string()
  .trim()
  .max(5 * 1024 * 1024, 'Image payload is too large (max 5MB).')
  .refine(
    (val) => {
      if (!val) return false;
      if (DATA_IMAGE_REGEX.test(val)) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Image must be a valid HTTP(S) URL or Base64 image string.' }
  );

module.exports = {
  imageStringSchema,
};
