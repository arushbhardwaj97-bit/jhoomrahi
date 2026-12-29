/**
 * Native Node.js zlib Brotli + Gzip compression middleware.
 * Prefers Brotli (`br`) when the client sends `Accept-Encoding: br`,
 * falls back to `gzip`, and skips small/already-compressed/streaming responses.
 */

const zlib = require('zlib');

const COMPRESSIBLE_CONTENT_TYPE = /^(?:text\/|application\/(?:json|javascript|xml|x-www-form-urlencoded)|image\/svg\+xml)/i;
const MIN_COMPRESS_BYTES = 1024;

const chooseEncoding = (acceptEncoding) => {
  const header = String(acceptEncoding || '').toLowerCase();
  if (header.includes('br')) return 'br';
  if (header.includes('gzip')) return 'gzip';
  return null;
};

const compressionMiddleware = (options = {}) => {
  const threshold = Number.isFinite(options.threshold) ? options.threshold : MIN_COMPRESS_BYTES;

  return (req, res, next) => {
    if (req.method === 'HEAD') return next();
    const encoding = chooseEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();

    // Ensure Vary header includes Accept-Encoding for CDN/proxy caches
    const existingVary = res.getHeader('Vary');
    if (!existingVary) {
      res.setHeader('Vary', 'Accept-Encoding');
    } else if (!String(existingVary).toLowerCase().includes('accept-encoding')) {
      res.setHeader('Vary', `${existingVary}, Accept-Encoding`);
    }

    const originalEnd = res.end.bind(res);
    const originalWrite = res.write.bind(res);
    const chunks = [];
    let isStreaming = false;

    const shouldCompress = (totalLength) => {
      if (res.getHeader('Content-Encoding')) return false;
      if (res.statusCode === 204 || res.statusCode === 304) return false;
      if (totalLength < threshold) return false;
      const contentType = String(res.getHeader('Content-Type') || '');
      return COMPRESSIBLE_CONTENT_TYPE.test(contentType);
    };

    res.write = (chunk, enc, cb) => {
      if (res.headersSent) {
        isStreaming = true;
        return originalWrite(chunk, enc, cb);
      }
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
      }
      if (typeof cb === 'function') cb();
      return true;
    };

    res.end = (chunk, enc, cb) => {
      if (isStreaming || res.headersSent) {
        return originalEnd(chunk, enc, cb);
      }

      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
      }

      const body = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);

      if (!shouldCompress(body.length)) {
        return originalEnd(body, undefined, cb);
      }

      const compressDone = (err, compressed) => {
        if (err || !compressed || compressed.length >= body.length) {
          return originalEnd(body, undefined, cb);
        }
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Content-Length', compressed.length);
        return originalEnd(compressed, undefined, cb);
      };

      if (encoding === 'br') {
        zlib.brotliCompress(
          body,
          {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
            },
          },
          compressDone
        );
      } else {
        zlib.gzip(body, { level: 6 }, compressDone);
      }
    };

    return next();
  };
};

module.exports = {
  compressionMiddleware,
  chooseEncoding,
};
