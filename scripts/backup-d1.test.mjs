import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('isolated D1 backup with fake Wrangler', async t => {
  const base = mkdtempSync(join(tmpdir(), 'tact-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  const dir = join(base, 'tact-backups');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
  copyFileSync(new URL('./backup-d1.mjs', import.meta.url), join(root, 'scripts/backup-d1.mjs'));
  writeFileSync(join(root, 'clock.mjs'), 'globalThis.Date = class extends Date { constructor() { super(0); } };');
  writeFileSync(join(root, 'node_modules/.bin/wrangler'), `#!/bin/sh
echo sensitive >&2
echo sensitive
[ "$*" = "d1 export DB --remote --config wrangler.local.jsonc --output $8" ] || exit 2
echo fixture > "$8"
[ ! -f fail ]
`, { mode: 0o700 });
  function run(status, ...args) {
    const result = spawnSync(process.execPath, ['--import', './clock.mjs', 'scripts/backup-d1.mjs', ...args],
      { cwd: root, encoding: 'utf8', env: {} });
    assert.equal(result.status, status);
    assert.doesNotMatch(result.stdout + result.stderr, /sensitive/);
  }
  await t.test('dry run and invalid arguments leave no directory', () => {
    run(0);
    run(0, '--dry-run');
    run(2, '--execute-remote', '--force');
    assert.ok(!existsSync(dir));
  });
  await t.test('failed export removes partial file', () => {
    writeFileSync(join(root, 'fail'), '');
    run(1, '--execute-remote');
    assert.deepEqual(readdirSync(dir), []);
    rmSync(join(root, 'fail'));
  });
  await t.test('private timestamped output and no overwrite', () => {
    run(0, '--execute-remote');
    const file = join(dir, 'tact-19700101T000000Z.sql');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, 'original');
    run(1, '--execute-remote');
    assert.equal(readFileSync(file, 'utf8'), 'original');
    assert.equal(readdirSync(dir).length, 1);
  });
});
