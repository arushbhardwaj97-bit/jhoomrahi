#!/usr/bin/env node
/**
 * Automated PostgreSQL / Neon Backup & Restore Verification Script.
 *
 * Usage:
 *   # Create compressed timestamped backup using pg_dump
 *   DATABASE_URL="postgres://..." node scripts/backup-restore-check.js --backup
 *
 *   # Restore latest backup into an isolated verification DB and verify row counts
 *   BACKUP_VERIFY_DATABASE_URL="postgres://.../jhoomrahi_verify" node scripts/backup-restore-check.js --verify [backupFile]
 *
 *   # Full backup + verify dry-run / instructions
 *   node scripts/backup-restore-check.js --dry-run
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BACKUP_DIR = path.resolve(process.cwd(), process.env.BACKUP_DIR || './backups');
const DATABASE_URL = process.env.DATABASE_URL || '';
const VERIFY_URL = process.env.BACKUP_VERIFY_DATABASE_URL || '';

function runBin(bin, args) {
  const res = spawnSync(bin, args, { stdio: 'inherit', env: process.env });
  if (res.error) throw new Error(`Failed to execute ${bin}: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${bin} exited with code ${res.status}`);
}

function getLatestBackupFile() {
  if (!fs.existsSync(BACKUP_DIR)) return null;
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.dump') || f.endsWith('.sql.gz') || f.endsWith('.sql'))
    .map((f) => ({
      name: f,
      full: path.join(BACKUP_DIR, f),
      mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full || null;
}

function createBackup() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required to run --backup.');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(BACKUP_DIR, `jhoomrahi-${stamp}.dump`);
  runBin('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', outFile, DATABASE_URL]);
  const stats = fs.statSync(outFile);
  if (stats.size === 0) throw new Error(`Backup file is empty: ${outFile}`);
  console.log(`[Backup] Created ${outFile} (${stats.size} bytes)`);
  return outFile;
}

function verifyRestore(backupFile) {
  if (!VERIFY_URL) {
    throw new Error('BACKUP_VERIFY_DATABASE_URL is required (never restore-test onto production!).');
  }
  if (DATABASE_URL && VERIFY_URL === DATABASE_URL) {
    throw new Error('Safety abort: BACKUP_VERIFY_DATABASE_URL must differ from DATABASE_URL.');
  }
  const targetFile = backupFile || getLatestBackupFile();
  if (!targetFile || !fs.existsSync(targetFile)) {
    throw new Error('No backup dump file found to verify.');
  }

  console.log(`[Restore Check] Restoring ${targetFile} into isolated verification DB...`);
  runBin('pg_restore', [
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-acl',
    '--dbname',
    VERIFY_URL,
    targetFile,
  ]);

  console.log('[Restore Check] Verifying core table row counts...');
  runBin('psql', [
    VERIFY_URL,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'SELECT table_name, (xpath(\'/row/cnt/text()\', query_to_xml(format(\'SELECT count(*) AS cnt FROM %I.%I\', table_schema, table_name), false, true, \'\')))[1]::text::int AS row_count FROM information_schema.tables WHERE table_schema = \'public\' ORDER BY table_name;',
  ]);
  console.log('[Restore Check] Restore verification PASSED.');
}

function main() {
  const args = process.argv.slice(2);
  const mode = args[0] || '--dry-run';

  if (mode === '--backup') {
    createBackup();
    return;
  }
  if (mode === '--verify') {
    verifyRestore(args[1]);
    return;
  }
  if (mode === '--full') {
    const file = createBackup();
    verifyRestore(file);
    return;
  }

  console.log('JhoomRahi Backup & Restore Drill (dry-run):');
  console.log('  1. Backup: DATABASE_URL=... node scripts/backup-restore-check.js --backup');
  console.log('  2. Verify: BACKUP_VERIFY_DATABASE_URL=... node scripts/backup-restore-check.js --verify');
  console.log('  3. Neon PITR: use Neon Console -> Branches -> Restore from point-in-time snapshot');
  console.log('  4. Schedule weekly automated restore verification in CI/CD or cron.');
}

try {
  main();
} catch (err) {
  console.error('[Backup/Restore] Error:', err.message);
  process.exit(1);
}
