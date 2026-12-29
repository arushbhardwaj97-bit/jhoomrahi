# JhoomRahi — Reliability, Observability & Recovery Runbook

## 1. Health Checks & Metrics
- **Liveness**: `GET /api/v1/health` — process uptime, environment, request ID.
- **Readiness / Dependencies**: `GET /api/v1/health/db` — PostgreSQL connectivity (`SELECT 1`) latency + Redis cache health (`ready`, `disabled`, `degraded`, `error`). Returns `503` if DB is unreachable.
- **P95 Latency Metrics**: `GET /api/v1/health/metrics` (alias `GET /metrics`) — sliding ring-buffer summary (`avgMs`, `p50Ms`, `p95Ms`, `p99Ms`), error rate %, status code buckets, heap/RSS memory, and top 20 routes by P95 latency.
- **Correlation IDs**: Every request/response carries `X-Request-Id` and `X-Response-Time` headers and logs structured JSON via Pino with sensitive fields redacted.

### Recommended SLOs & Alerts
- **P95 API latency**: `< 500ms` (alert if `> 800ms` for 5m)
- **5xx error rate**: `< 0.5%` (page if `> 2%` for 5m)
- **DB readiness probe**: `200 OK` every 30s

## 2. OpenTelemetry Tracing
- Disabled / no-op automatically when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset.
- Enable in production by setting:
  - `OTEL_ENABLED=true`
  - `OTEL_SERVICE_NAME=jhoomrahi-backend`
  - `OTEL_EXPORTER_OTLP_ENDPOINT=https://<collector>/v1/traces`
- Local debug: `OTEL_CONSOLE_EXPORTER=true`.

## 3. Automated Rollback Strategy
1. **Probe deploy health**: `npm run ops:health` (`node scripts/rollback.js --check`).
2. **Instant Render rollback**:
   ```bash
   RENDER_API_KEY=... RENDER_SERVICE_ID=... HEALTHCHECK_URL=https://jhoomrahi-backend.onrender.com/api/v1/health/db node scripts/rollback.js --rollback
   ```
3. **Git revert fallback**: `git revert <bad-sha> && git push origin main` triggers automatic Render/Vercel redeploy.
4. **Migration rollback**: Use additive backward-compatible migrations; if a migration breaks production, restore via Neon PITR branch before reverting app code.

## 4. Automated Backups & Restore Verification (Neon / Postgres)
- **Neon built-in PITR**: Enable 7–30 day history window in Neon Console for instant point-in-time branch restores.
- **Logical pg_dump backup**:
  ```bash
  DATABASE_URL="postgres://..." node scripts/backup-restore-check.js --backup
  ```
- **Isolated restore verification** (never targets `DATABASE_URL`):
  ```bash
  BACKUP_VERIFY_DATABASE_URL="postgres://.../jhoomrahi_verify" node scripts/backup-restore-check.js --verify
  ```
- Schedule `--backup` daily and `--verify` weekly against a disposable Neon branch; verify table row counts match expectations.

## 5. Redis Caching
- Set `REDIS_URL` to enable distributed Redis caching (`discover:cities`, `discover:city:*`, `discover:trending`, `pgs:list:*`, `users:public:*`).
- Writes automatically invalidate affected keys via `SCAN`+`DEL` pattern cleanup.
- If Redis is unset or unreachable, API requests fall back cleanly to PostgreSQL without crashing.
