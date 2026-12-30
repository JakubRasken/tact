import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

export function runExportVerifier(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tact-verify-'));
  const path = join(dir, 'synthetic board.json');
  try {
    writeFileSync(path, source);
    const result = spawnSync(process.execPath, ['packages/shared/scripts/verify-export.mjs', path],
      { encoding: 'utf8' });
    expect(readFileSync(path, 'utf8')).toBe(source);
    return result;
  } finally {
    rmSync(dir, { recursive: true });
  }
}
