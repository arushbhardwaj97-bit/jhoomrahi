/**
 * In-memory API latency & reliability metrics collector.
 * Computes exact P50 / P95 / P99 / avg latency from a bounded sliding ring buffer
 * with zero external dependencies or memory leaks.
 */

const MAX_SAMPLES = Number(process.env.METRICS_MAX_SAMPLES) || 2000;

const state = {
  startedAt: Date.now(),
  totalRequests: 0,
  totalErrors: 0,
  totalServerErrors: 0,
  statusCounts: {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
  },
  samples: [],
  routeSamples: new Map(), // routeKey -> number[] (bounded per route)
};

const MAX_ROUTE_SAMPLES = 300;

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
};

const computeSummary = (values) => {
  if (!values.length) {
    return { count: 0, avgMs: 0, minMs: 0, maxMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgMs: Number((sum / sorted.length).toFixed(2)),
    minMs: Number(sorted[0].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
};

const normalizeRouteKey = (req) => {
  const base = req.baseUrl || '';
  const routePath = req.route?.path;
  if (routePath && typeof routePath === 'string') {
    return `${req.method} ${base}${routePath}`;
  }
  // Collapse UUIDs / IDs / query strings for unmatched or early-exit routes
  const cleanUrl = String(req.originalUrl || req.url || '')
    .split('?')[0]
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/demo-[a-z0-9_-]+/gi, '/:slug');
  return `${req.method} ${cleanUrl}`;
};

const recordRequestMetric = (routeKey, durationMs, statusCode) => {
  state.totalRequests += 1;
  if (statusCode >= 500) {
    state.statusCounts['5xx'] += 1;
    state.totalErrors += 1;
    state.totalServerErrors += 1;
  } else if (statusCode >= 400) {
    state.statusCounts['4xx'] += 1;
    state.totalErrors += 1;
  } else if (statusCode >= 300) {
    state.statusCounts['3xx'] += 1;
  } else {
    state.statusCounts['2xx'] += 1;
  }

  if (state.samples.length >= MAX_SAMPLES) {
    state.samples.shift();
  }
  state.samples.push(durationMs);

  let arr = state.routeSamples.get(routeKey);
  if (!arr) {
    // Keep map cardinality bounded
    if (state.routeSamples.size > 200) {
      const oldestKey = state.routeSamples.keys().next().value;
      state.routeSamples.delete(oldestKey);
    }
    arr = [];
    state.routeSamples.set(routeKey, arr);
  }
  if (arr.length >= MAX_ROUTE_SAMPLES) {
    arr.shift();
  }
  arr.push(durationMs);
};

/**
 * Express middleware capturing request duration and publishing `X-Response-Time`.
 */
const metricsMiddleware = (req, res, next) => {
  const start = process.hrtime.bigint();
  let recorded = false;

  const originalWriteHead = res.writeHead;
  res.writeHead = function writeHeadWithLatency(...args) {
    if (!res.headersSent) {
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      res.setHeader('X-Response-Time', `${elapsedMs.toFixed(2)}ms`);
    }
    return originalWriteHead.apply(this, args);
  };

  const finalize = () => {
    if (recorded) return;
    recorded = true;
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    recordRequestMetric(normalizeRouteKey(req), durationMs, res.statusCode || 200);
  };

  res.on('finish', finalize);
  res.on('close', finalize);
  return next();
};

const getMetricsSnapshot = () => {
  const overall = computeSummary(state.samples);
  const topRoutes = Array.from(state.routeSamples.entries())
    .map(([route, vals]) => ({
      route,
      ...computeSummary(vals),
    }))
    .sort((a, b) => b.p95Ms - a.p95Ms)
    .slice(0, 20);

  return {
    uptimeSeconds: Math.round((Date.now() - state.startedAt) / 1000),
    totalRequests: state.totalRequests,
    errorRatePct:
      state.totalRequests > 0
        ? Number(((state.totalErrors / state.totalRequests) * 100).toFixed(2))
        : 0,
    serverErrorRatePct:
      state.totalRequests > 0
        ? Number(((state.totalServerErrors / state.totalRequests) * 100).toFixed(2))
        : 0,
    statusCounts: { ...state.statusCounts },
    latency: overall,
    routes: topRoutes,
    memory: {
      rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
      heapUsedMb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2)),
    },
    timestamp: new Date().toISOString(),
  };
};

const resetMetrics = () => {
  state.startedAt = Date.now();
  state.totalRequests = 0;
  state.totalErrors = 0;
  state.totalServerErrors = 0;
  state.statusCounts = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  state.samples = [];
  state.routeSamples.clear();
};

module.exports = {
  metricsMiddleware,
  getMetricsSnapshot,
  recordRequestMetric,
  resetMetrics,
  computeSummary,
};
