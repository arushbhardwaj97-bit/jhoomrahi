/**
 * Reliability helpers: hard request timeouts and exponential backoff retries
 * for external API calls (Google Places, email providers, etc.) and request guards.
 */

const AppError = require('./AppError');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isRetryableError = (err) => {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND'].includes(err.code)) {
    return true;
  }
  const status = Number(err.status || err.statusCode);
  return status === 429 || (status >= 500 && status <= 599);
};

/**
 * Wraps a promise with a strict timeout.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {string} [label='Operation']
 * @returns {Promise<T>}
 */
const withTimeout = (promise, timeoutMs, label = 'Operation') => {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      err.statusCode = 504;
      reject(err);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
};

/**
 * Executes an async operation with retries and jittered exponential backoff.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ retries?: number, baseDelayMs?: number, maxDelayMs?: number, shouldRetry?: (err: any) => boolean }} [options]
 * @returns {Promise<T>}
 */
const retryWithBackoff = async (fn, options = {}) => {
  const {
    retries = 2,
    baseDelayMs = 200,
    maxDelayMs = 2000,
    shouldRetry = isRetryableError,
  } = options;

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= retries || !shouldRetry(err)) {
        throw err;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * Math.max(1, exp * 0.25));
      await sleep(exp + jitter);
    }
  }
  throw lastError;
};

/**
 * Performs `fetch` with AbortController timeout and exponential backoff retries on transient failures.
 */
const fetchWithRetry = async (url, fetchOptions = {}, config = {}) => {
  const {
    timeoutMs = Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 6000,
    retries = 2,
    baseDelayMs = 250,
    maxDelayMs = 2000,
    fetchImpl = global.fetch,
  } = config;

  return retryWithBackoff(
    async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      try {
        const res = await fetchImpl(url, {
          ...fetchOptions,
          signal: controller.signal,
        });
        if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
          const err = new Error(`Upstream HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        return res;
      } finally {
        clearTimeout(timer);
      }
    },
    { retries, baseDelayMs, maxDelayMs }
  );
};

/**
 * Express middleware enforcing a hard per-request response timeout guard.
 */
const requestTimeoutMiddleware = (timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS) || 20000) => (req, res, next) => {
  let finished = false;
  const timer = setTimeout(() => {
    if (finished || res.headersSent) return;
    finished = true;
    next(new AppError(`Request timed out after ${timeoutMs}ms.`, 504));
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  const cleanup = () => {
    finished = true;
    clearTimeout(timer);
  };
  res.on('finish', cleanup);
  res.on('close', cleanup);
  return next();
};

module.exports = {
  withTimeout,
  retryWithBackoff,
  fetchWithRetry,
  requestTimeoutMiddleware,
  isRetryableError,
};
