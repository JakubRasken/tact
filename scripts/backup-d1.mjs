import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(root, '../tact-backups');
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const output = resolve(dir, `tact-${stamp}Z.sql`);
const [mode = '--dry-run', ...extra] = process.argv.slice(2);

if (extra.length || !['--dry-run', '--execute-remote'].includes(mode)) {
  console.error('Usage: node scripts/backup-d1.mjs [--dry-run | --execute-remote]');
  process.exitCode = 2;
} else if (mode === '--dry-run') {
  console.log(`Dry run: remote DB via wrangler.local.jsonc -> ${output}`);
} else {
  process.umask(0o077);
  let temp;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
      throw new Error('Unsafe directory');
    }
    temp = mkdtempSync(resolve(dir, '.export-'));
    const sql = resolve(temp, 'dump.sql');
    const result = spawnSync(resolve(root, 'node_modules/.bin/wrangler'), [
      'd1', 'export', 'DB', '--remote', '--config', 'wrangler.local.jsonc', '--output', sql,
    ], { cwd: root, stdio: 'ignore' });
    if (result.status !== 0 || !lstatSync(sql).isFile() || !lstatSync(sql).size) {
      throw new Error('Export failed');
    }
    chmodSync(sql, 0o600);
    // Publish only a complete file. link fails atomically if the name exists.
    linkSync(sql, output);
    console.log(output);
  } catch {
    console.error('Backup failed. Check directory permissions, filename collision, Wrangler installation, config and authentication.');
    process.exitCode = 1;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
