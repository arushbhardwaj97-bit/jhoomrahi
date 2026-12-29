#!/usr/bin/env node
/**
 * Automated Rollback & Post-Deploy Smoke Check Script.
 *
 * Usage:
 *   # Verify current deploy health (exit 1 if unhealthy)
 *   node scripts/rollback.js --check
 *
 *   # Roll back Render service to previous successful deploy (or specific deployId)
 *   RENDER_API_KEY=... RENDER_SERVICE_ID=... node scripts/rollback.js --rollback [deployId]
 *
 *   # Dry-run plan (default if no flags provided)
 *   node scripts/rollback.js --dry-run
 */

const HEALTH_URL = process.env.HEALTHCHECK_URL || 'http://127.0.0.1:5000/api/v1/health/db';
const RENDER_API_KEY = process.env.RENDER_API_KEY || '';
const RENDER_SERVICE_ID = process.env.RENDER_SERVICE_ID || '';

async function checkHealth(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const body = await res.json().catch(() => null);
    return { ok: res.ok && body?.status === 'ok', status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function triggerRenderRollback(targetDeployId) {
  if (!RENDER_API_KEY || !RENDER_SERVICE_ID) {
    throw new Error('RENDER_API_KEY and RENDER_SERVICE_ID are required for Render API rollback.');
  }

  let deployId = targetDeployId;
  if (!deployId) {
    const listRes = await fetch(
      `https://api.render.com/v1/services/${encodeURIComponent(RENDER_SERVICE_ID)}/deploys?limit=10`,
      { headers: { Authorization: `Bearer ${RENDER_API_KEY}`, Accept: 'application/json' } }
    );
    if (!listRes.ok) {
      throw new Error(`Failed to list Render deploys: HTTP ${listRes.status}`);
    }
    const deploys = await listRes.json();
    const liveDeploys = (Array.isArray(deploys) ? deploys : [])
      .map((entry) => entry.deploy || entry)
      .filter((d) => d && (d.status === 'live' || d.status === 'deactivated'));

    // Pick the most recent previous deploy before current live
    const candidate = liveDeploys.find((d) => d.status === 'deactivated') || liveDeploys[1];
    if (!candidate?.id) {
      throw new Error('No previous stable Render deploy found to roll back to.');
    }
    deployId = candidate.id;
  }

  const rollbackRes = await fetch(
    `https://api.render.com/v1/services/${encodeURIComponent(RENDER_SERVICE_ID)}/rollback`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RENDER_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ deployId }),
    }
  );

  if (!rollbackRes.ok) {
    const txt = await rollbackRes.text().catch(() => '');
    throw new Error(`Render rollback failed: HTTP ${rollbackRes.status} ${txt}`);
  }

  return deployId;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0] || '--dry-run';

  if (mode === '--check') {
    const result = await checkHealth(HEALTH_URL);
    console.log(JSON.stringify({ url: HEALTH_URL, ...result }, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  if (mode === '--rollback') {
    const deployId = args[1];
    const healthBefore = await checkHealth(HEALTH_URL);
    console.log('[Rollback] Health before rollback:', JSON.stringify(healthBefore));
    const rolledBackTo = await triggerRenderRollback(deployId);
    console.log(`[Rollback] Triggered rollback to deployId: ${rolledBackTo}`);
    console.log('[Rollback] Waiting 20s before verifying /api/v1/health/db...');
    await new Promise((r) => setTimeout(r, 20000));
    const healthAfter = await checkHealth(HEALTH_URL);
    console.log('[Rollback] Health after rollback:', JSON.stringify(healthAfter));
    process.exit(healthAfter.ok ? 0 : 1);
  }

  console.log('JhoomRahi Rollback Plan (dry-run):');
  console.log(`  1. Probe ${HEALTH_URL}`);
  console.log('  2. On Render: trigger POST /v1/services/$RENDER_SERVICE_ID/rollback with previous stable deployId');
  console.log('  3. On Git: git revert <bad-commit-sha> && git push origin main (triggers auto-redeploy)');
  console.log('  4. DB schema rollback: restore Neon branch/PITR snapshot or apply inverse migration SQL');
  console.log('  5. Re-run: node scripts/rollback.js --check');
}

main().catch((err) => {
  console.error('[Rollback] Error:', err.message);
  process.exit(1);
});
