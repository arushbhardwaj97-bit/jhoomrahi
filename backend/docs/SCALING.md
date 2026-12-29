# JhoomRahi — Scale-to-Millions & Multi-Instance Deployment Guide

## 1. Stateless Architecture
Every HTTP API instance is stateless and horizontally replaceable behind a load balancer:
- **Sessions**: PostgreSQL-backed (`Session` model in Prisma). No sticky session state required for REST endpoints.
- **Caching**: Shared Redis cache (`REDIS_URL` via `ioredis`), gracefully passing through to PostgreSQL if unavailable.
- **Rate Limiting**: `HybridRedisRateLimitStore` shares `express-rate-limit` counters across all instances via Redis (`INCR` + `PEXPIRE`), falling back to in-memory counting when Redis is absent.
- **Background Job Queue**: `src/utils/jobQueue.js` uses BullMQ + Redis when `REDIS_URL` and `bullmq` are installed, with a bounded non-blocking in-process async worker fallback. Handles:
  - `image.optimize` (WebP conversion via `sharp`)
  - `notification.create` (non-blocking in-app notification persistence)
  - `moderation.scan` (async chat/content safety audit)
  - `otp.send` (async OTP email delivery via Resend + circuit breaker)
- **Idempotency Keys**: `Idempotency-Key` / `X-Idempotency-Key` supported on `POST /connections`, `POST /trips`, `POST /trips/:id/join`, `POST /communities`, `POST /communities/:id/join`, `POST /communities/:id/posts`, `POST /pgs`, `POST /pgs/:id/save`, and `POST /roommates`. Uses Redis → Prisma `IdempotencyKey` table → bounded in-memory TTL fallback. Replays exact status + JSON body with `X-Idempotency-Replay: true` and returns `409` for concurrent in-flight duplicates.
- **Socket.IO Horizontal Scaling**: When scaling WebSockets beyond 1 node, install `@socket.io/redis-adapter` and set `REDIS_URL`. `src/socket.js` auto-attaches the Redis pub/sub adapter and gracefully falls back to the single-node adapter if absent.

## 2. Load Balancing & Health Probes
- `app.set('trust proxy', 1)` is enabled for Render/Railway/ALB/Nginx (`X-Forwarded-For` IP accuracy & Secure cookies).
- **Liveness Probe** (container restart check): `GET /api/v1/health` (alias: `/api/v1/health/live`) — fast, zero DB query.
- **Readiness Probe** (traffic routing check): `GET /api/v1/health/db` (alias: `/api/v1/health/ready`) — checks PostgreSQL (`SELECT 1`), Redis status, queue depth, and circuit breaker states. Returns `503` if DB is unreachable.
- **Metrics Endpoint**: `GET /api/v1/health/metrics` (alias: `/metrics`) — P50/P95/P99 latency, error rate, heap/RSS, queue stats, and circuit breaker states.
- **Keep-Alive**: `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` prevent premature 502s behind AWS ALB / Nginx.
- **Graceful Shutdown**: `SIGINT`/`SIGTERM` drains job queue, closes Socket.IO, closes HTTP server, disconnects Redis, Prisma, and OpenTelemetry tracing.

## 3. Circuit Breakers
External service calls are wrapped in `src/utils/circuitBreaker.js` (`CLOSED` → `OPEN` → `HALF_OPEN`):
- `google_places`: fails fast after 3 consecutive errors for 30s (`CB_PLACES_THRESHOLD`, `CB_PLACES_RESET_MS`) and serves clearly labeled curated fallback records.
- `otp_email`: fails fast after 3 consecutive errors for 30s (`CB_OTP_THRESHOLD`, `CB_OTP_RESET_MS`) with `503 Service Unavailable`.

## 4. Reference Multi-Instance Deployment (Render / Kubernetes / Nginx)
```yaml
# Minimum production scale-out checklist:
replicas: 3+
env:
  NODE_ENV: production
  DATABASE_URL: "postgresql://...?pgbouncer=true&connection_limit=20"
  REDIS_URL: "rediss://..."
  QUEUE_ASYNC_OTP: "true"
  OTEL_EXPORTER_OTLP_ENDPOINT: "https://<collector>/v1/traces"
probes:
  liveness:  GET /api/v1/health/live  (interval 15s, timeout 3s)
  readiness: GET /api/v1/health/ready (interval 10s, timeout 5s)
```
### Nginx Upstream Example
```nginx
upstream jhoomrahi_api {
  least_conn;
  server api-1:5000 max_fails=3 fail_timeout=15s;
  server api-2:5000 max_fails=3 fail_timeout=15s;
  server api-3:5000 max_fails=3 fail_timeout=15s;
  keepalive 64;
}
```
Note: If Socket.IO falls back to HTTP long-polling without the Redis adapter, enable `ip_hash` or cookie-based sticky sessions at the load balancer. With `@socket.io/redis-adapter` + WebSocket transport, any node handles broadcasts seamlessly.

## 5. Database Migration (Phase 3)
Run the additive migration in production:
```bash
npx prisma migrate deploy
```
Migration `20261230000000_phase3_idempotency_keys` uses `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`, making it safe and zero-downtime.
