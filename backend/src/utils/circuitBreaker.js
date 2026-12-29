/**
 * Lightweight, zero-dependency Circuit Breaker for external service calls
 * (Google Places API, OTP/email providers, SMS gateways, etc.).
 *
 * States:
 *  - CLOSED:    Requests pass through normally. Failures increment counter.
 *               Once `failureThreshold` is reached, transitions to OPEN.
 *  - OPEN:      Requests fail fast without calling upstream until `resetTimeoutMs`
 *               elapses. Returns `fallback()` if configured, else throws
 *               `CircuitBreakerOpenError`.
 *  - HALF_OPEN: Allows up to `halfOpenMaxCalls` probe requests through.
 *               If all succeed, transitions back to CLOSED.
 *               If any fails, transitions immediately back to OPEN.
 */

const { withTimeout } = require('./httpClient');
const { logger } = require('./logger');

const STATE = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

class CircuitBreakerOpenError extends Error {
  constructor(name, retryAfterMs) {
    super(`Circuit breaker "${name}" is OPEN. Failing fast.`);
    this.name = 'CircuitBreakerOpenError';
    this.code = 'CIRCUIT_OPEN';
    this.statusCode = 503;
    this.breakerName = name;
    this.retryAfterMs = Math.max(0, Math.round(retryAfterMs || 0));
  }
}

/** @type {Map<string, CircuitBreaker>} */
const registry = new Map();

class CircuitBreaker {
  /**
   * @param {string} name
   * @param {Object} [options]
   * @param {number} [options.failureThreshold=5]
   * @param {number} [options.resetTimeoutMs=30000]
   * @param {number} [options.halfOpenMaxCalls=1]
   * @param {number} [options.timeoutMs=0] - Optional per-call timeout (0 = rely on caller)
   * @param {(err: any) => boolean} [options.isFailure]
   * @param {(...args: any[]) => any} [options.fallback]
   */
  constructor(name, options = {}) {
    this.name = name;
    this.failureThreshold = Math.max(1, Number(options.failureThreshold) || 5);
    this.resetTimeoutMs = Math.max(50, Number(options.resetTimeoutMs) || 30000);
    this.halfOpenMaxCalls = Math.max(1, Number(options.halfOpenMaxCalls) || 1);
    this.timeoutMs = Math.max(0, Number(options.timeoutMs) || 0);
    this.isFailure = typeof options.isFailure === 'function' ? options.isFailure : () => true;
    this.fallback = typeof options.fallback === 'function' ? options.fallback : null;

    this.state = STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.halfOpenAttempts = 0;
    this.halfOpenSuccesses = 0;
    this.openedAt = null;
    this.lastFailureAt = null;
    this.lastErrorMessage = null;

    this.metrics = {
      totalCalls: 0,
      successes: 0,
      failures: 0,
      shortCircuits: 0,
      fallbacksUsed: 0,
      stateTransitions: 0,
    };

    registry.set(name, this);
  }

  _transition(nextState) {
    if (this.state === nextState) return;
    const prev = this.state;
    this.state = nextState;
    this.metrics.stateTransitions += 1;

    if (nextState === STATE.OPEN) {
      this.openedAt = Date.now();
      this.halfOpenAttempts = 0;
      this.halfOpenSuccesses = 0;
    } else if (nextState === STATE.HALF_OPEN) {
      this.halfOpenAttempts = 0;
      this.halfOpenSuccesses = 0;
    } else if (nextState === STATE.CLOSED) {
      this.openedAt = null;
      this.consecutiveFailures = 0;
      this.halfOpenAttempts = 0;
      this.halfOpenSuccesses = 0;
    }

    if (process.env.NODE_ENV !== 'test') {
      logger.warn({ breaker: this.name, from: prev, to: nextState }, 'Circuit breaker state transition');
    }
  }

  _syncHalfOpenIfReady() {
    if (this.state === STATE.OPEN && this.openedAt !== null) {
      const elapsed = Date.now() - this.openedAt;
      if (elapsed >= this.resetTimeoutMs) {
        this._transition(STATE.HALF_OPEN);
      }
    }
  }

  getState() {
    this._syncHalfOpenIfReady();
    return this.state;
  }

  getRetryAfterMs() {
    if (this.state !== STATE.OPEN || this.openedAt === null) return 0;
    return Math.max(0, this.resetTimeoutMs - (Date.now() - this.openedAt));
  }

  getStatus() {
    const state = this.getState();
    return {
      name: this.name,
      state,
      consecutiveFailures: this.consecutiveFailures,
      failureThreshold: this.failureThreshold,
      resetTimeoutMs: this.resetTimeoutMs,
      retryAfterMs: this.getRetryAfterMs(),
      lastErrorMessage: this.lastErrorMessage,
      lastFailureAt: this.lastFailureAt ? new Date(this.lastFailureAt).toISOString() : null,
      metrics: { ...this.metrics },
    };
  }

  reset() {
    this.state = STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.halfOpenAttempts = 0;
    this.halfOpenSuccesses = 0;
    this.openedAt = null;
    this.lastFailureAt = null;
    this.lastErrorMessage = null;
    this.metrics = {
      totalCalls: 0,
      successes: 0,
      failures: 0,
      shortCircuits: 0,
      fallbacksUsed: 0,
      stateTransitions: 0,
    };
  }

  _handleOpenOrFallback(fallbackOverride, err) {
    const fb = typeof fallbackOverride === 'function' ? fallbackOverride : this.fallback;
    if (fb) {
      this.metrics.fallbacksUsed += 1;
      return fb(err);
    }
    throw err;
  }

  /**
   * Executes an async operation through the circuit breaker.
   * @template T
   * @param {() => Promise<T>} fn
   * @param {{ fallback?: (err: any) => T | Promise<T>, timeoutMs?: number }} [callOptions]
   * @returns {Promise<T>}
   */
  async execute(fn, callOptions = {}) {
    this.metrics.totalCalls += 1;
    this._syncHalfOpenIfReady();

    if (this.state === STATE.OPEN) {
      this.metrics.shortCircuits += 1;
      const openErr = new CircuitBreakerOpenError(this.name, this.getRetryAfterMs());
      return this._handleOpenOrFallback(callOptions.fallback, openErr);
    }

    if (this.state === STATE.HALF_OPEN) {
      if (this.halfOpenAttempts >= this.halfOpenMaxCalls) {
        this.metrics.shortCircuits += 1;
        const openErr = new CircuitBreakerOpenError(this.name, this.resetTimeoutMs);
        return this._handleOpenOrFallback(callOptions.fallback, openErr);
      }
      this.halfOpenAttempts += 1;
    }

    const effectiveTimeout =
      callOptions.timeoutMs !== undefined ? callOptions.timeoutMs : this.timeoutMs;

    try {
      const result = effectiveTimeout > 0
        ? await withTimeout(Promise.resolve().then(fn), effectiveTimeout, this.name)
        : await fn();

      this.metrics.successes += 1;
      if (this.state === STATE.HALF_OPEN) {
        this.halfOpenSuccesses += 1;
        if (this.halfOpenSuccesses >= this.halfOpenMaxCalls) {
          this._transition(STATE.CLOSED);
        }
      } else {
        this.consecutiveFailures = 0;
      }
      return result;
    } catch (err) {
      if (this.isFailure(err)) {
        this.metrics.failures += 1;
        this.lastFailureAt = Date.now();
        this.lastErrorMessage = err?.message || String(err);

        if (this.state === STATE.HALF_OPEN) {
          this._transition(STATE.OPEN);
        } else {
          this.consecutiveFailures += 1;
          if (this.consecutiveFailures >= this.failureThreshold) {
            this._transition(STATE.OPEN);
          }
        }
      }

      const fb = typeof callOptions.fallback === 'function' ? callOptions.fallback : this.fallback;
      if (fb) {
        this.metrics.fallbacksUsed += 1;
        return fb(err);
      }
      throw err;
    }
  }
}

const getCircuitBreaker = (name, options) => {
  if (registry.has(name)) return registry.get(name);
  return new CircuitBreaker(name, options);
};

const getAllCircuitBreakersStatus = () => {
  const out = {};
  for (const [name, breaker] of registry.entries()) {
    out[name] = breaker.getStatus();
  }
  return out;
};

// Shared pre-configured breakers for external integrations
const googlePlacesBreaker = new CircuitBreaker('google_places', {
  failureThreshold: Number(process.env.CB_PLACES_THRESHOLD) || 3,
  resetTimeoutMs: Number(process.env.CB_PLACES_RESET_MS) || 30000,
  halfOpenMaxCalls: 1,
  timeoutMs: Number(process.env.GOOGLE_PLACES_TIMEOUT_MS) || 6000,
});

const otpEmailBreaker = new CircuitBreaker('otp_email', {
  failureThreshold: Number(process.env.CB_OTP_THRESHOLD) || 3,
  resetTimeoutMs: Number(process.env.CB_OTP_RESET_MS) || 30000,
  halfOpenMaxCalls: 1,
  timeoutMs: Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 8000,
});

module.exports = {
  STATE,
  CircuitBreaker,
  CircuitBreakerOpenError,
  getCircuitBreaker,
  getAllCircuitBreakersStatus,
  googlePlacesBreaker,
  otpEmailBreaker,
};
