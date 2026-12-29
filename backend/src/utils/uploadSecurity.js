/**
 * File upload validation (MIME, extension, size, magic bytes) and WebP optimization pipeline.
 * Rejects SVGs, executables, disguised HTML, and oversized images.
 */

const AppError = require('./AppError');

const DEFAULT_MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_UPLOAD_BYTES) || 5 * 1024 * 1024;
const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_WEBP_QUALITY = 82;

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

const DATA_URI_PARSE_REGEX = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\r\n]+)$/i;

let sharpLib = null;
let sharpChecked = false;
const getSharp = () => {
  if (!sharpChecked) {
    sharpChecked = true;
    try {
      sharpLib = require('sharp');
    } catch {
      sharpLib = null;
    }
  }
  return sharpLib;
};

/**
 * Detects real image format from magic byte signatures.
 * @param {Buffer} buffer
 * @returns {'jpeg'|'png'|'gif'|'webp'|null}
 */
const detectImageMagicType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // GIF: GIF87a or GIF89a
  const gifHeader = buffer.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return 'gif';
  }

  // WebP: RIFF....WEBP
  const riff = buffer.subarray(0, 4).toString('ascii');
  const webp = buffer.subarray(8, 12).toString('ascii');
  if (riff === 'RIFF' && webp === 'WEBP') {
    return 'webp';
  }

  return null;
};

const mimeToMagicType = (mime) => {
  const m = String(mime || '').toLowerCase().trim();
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpeg';
  if (m === 'image/png') return 'png';
  if (m === 'image/gif') return 'gif';
  if (m === 'image/webp') return 'webp';
  return null;
};

/**
 * Validates raw image buffer against MIME allowlist, extension allowlist, size limit, and magic bytes.
 * @param {Buffer} buffer
 * @param {{ mime?: string, filename?: string, maxBytes?: number }} [meta]
 * @returns {{ valid: boolean, detectedType: string, sizeBytes: number }}
 */
const validateImageBuffer = (buffer, meta = {}) => {
  const maxBytes = meta.maxBytes || DEFAULT_MAX_IMAGE_BYTES;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError('Image file is empty or invalid.', 400);
  }

  if (buffer.length > maxBytes) {
    throw new AppError(`Image exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))}MB).`, 400);
  }

  if (meta.mime) {
    const normalizedMime = String(meta.mime).toLowerCase().trim();
    if (!ALLOWED_IMAGE_MIMES.has(normalizedMime)) {
      throw new AppError(`Unsupported image MIME type: ${normalizedMime}.`, 400);
    }
  }

  if (meta.filename) {
    const ext = String(meta.filename).split('.').pop()?.toLowerCase() || '';
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      throw new AppError(`Unsupported image file extension: .${ext}`, 400);
    }
  }

  const detectedType = detectImageMagicType(buffer);
  if (!detectedType) {
    throw new AppError('Invalid image file signature (magic bytes check failed).', 400);
  }

  if (meta.mime) {
    const expectedType = mimeToMagicType(meta.mime);
    if (expectedType && expectedType !== detectedType) {
      throw new AppError(
        `Image content mismatch: declared ${meta.mime}, detected ${detectedType}.`,
        400
      );
    }
  }

  return { valid: true, detectedType, sizeBytes: buffer.length };
};

/**
 * Converts a validated image Buffer to WebP using sharp (resizing oversized images & stripping EXIF).
 * Falls back gracefully to original buffer if sharp is unavailable.
 * @param {Buffer} buffer
 * @param {{ maxDimension?: number, quality?: number, detectedType?: string }} [options]
 * @returns {Promise<{ buffer: Buffer, mime: string, converted: boolean }>}
 */
const convertBufferToWebp = async (buffer, options = {}) => {
  const sharp = getSharp();
  const maxDimension = options.maxDimension || DEFAULT_MAX_DIMENSION;
  const quality = options.quality || DEFAULT_WEBP_QUALITY;
  const detectedType = options.detectedType || detectImageMagicType(buffer);

  // Preserve GIF animation safely if GIF
  if (detectedType === 'gif') {
    return { buffer, mime: 'image/gif', converted: false };
  }

  if (!sharp) {
    const fallbackMime = detectedType ? `image/${detectedType}` : 'image/webp';
    return { buffer, mime: fallbackMime, converted: false };
  }

  const outputBuffer = await sharp(buffer, { limitInputPixels: 40_000_000 })
    .rotate() // auto-orient and strip EXIF metadata by default
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality, effort: 4 })
    .toBuffer();

  return { buffer: outputBuffer, mime: 'image/webp', converted: true };
};

/**
 * Validates a base64 image data URI (MIME, size, magic bytes) and converts it to WebP.
 * Passes safe HTTP(S) URLs through untouched.
 * @param {string} value
 * @param {Object} [options]
 * @returns {Promise<string>}
 */
const processImageValue = async (value, options = {}) => {
  if (typeof value !== 'string' || !value.trim()) return value;
  const trimmed = value.trim();

  // Pass HTTP(S) URLs through after protocol validation
  if (!trimmed.startsWith('data:')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new AppError('Image URL must use http or https protocol.', 400);
      }
      return trimmed;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('Invalid image URL.', 400);
    }
  }

  const match = DATA_URI_PARSE_REGEX.exec(trimmed);
  if (!match) {
    throw new AppError('Invalid or unsupported base64 image data URI.', 400);
  }

  const declaredMime = match[1].toLowerCase();
  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');

  const validation = validateImageBuffer(buffer, {
    mime: declaredMime,
    maxBytes: options.maxBytes || DEFAULT_MAX_IMAGE_BYTES,
  });

  if (options.convertToWebp === false) {
    return `data:${declaredMime};base64,${buffer.toString('base64')}`;
  }

  const result = await convertBufferToWebp(buffer, {
    ...options,
    detectedType: validation.detectedType,
  });

  return `data:${result.mime};base64,${result.buffer.toString('base64')}`;
};

/**
 * Processes all image fields (`avatar`, `image`, `coverImage`, `coverImg`, `images[]`) in an object.
 * @param {Object} body
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
const processBodyImages = async (body, options = {}) => {
  if (!body || typeof body !== 'object') return body;
  const next = { ...body };

  for (const field of ['avatar', 'image', 'coverImage', 'coverImg']) {
    if (typeof next[field] === 'string' && next[field].startsWith('data:')) {
      next[field] = await processImageValue(next[field], options);
    }
  }

  if (Array.isArray(next.images)) {
    const processed = [];
    for (const img of next.images) {
      if (typeof img === 'string' && img.startsWith('data:')) {
        processed.push(await processImageValue(img, options));
      } else {
        processed.push(img);
      }
    }
    next.images = processed;
  }

  return next;
};

module.exports = {
  ALLOWED_IMAGE_MIMES,
  ALLOWED_IMAGE_EXTENSIONS,
  DEFAULT_MAX_IMAGE_BYTES,
  detectImageMagicType,
  validateImageBuffer,
  convertBufferToWebp,
  processImageValue,
  processBodyImages,
};
