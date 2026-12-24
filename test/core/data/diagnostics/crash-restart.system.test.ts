import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readCrashes } from '../../../../src/core/data/diagnostics/crash';
import { readLog } from '../../../../src/core/data/diagnostics/log';

const script = join(import.meta.dirname, 'crash-process.ts');
let root: string;

const command = (mode: string) => ['--import', 'jiti/register', script, root, mode];
const run = (mode: string) =>
  spawnSync(process.execPath, command(mode), { encoding: 'utf8', timeout: 25_000 });
const crashes = () => readCrashes(join(root, 'diagnostics', 'crashes')).records;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-crash-restart-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('records an uncaught exception without changing how the process ends', () => {
  const plain = run('plain-exception');
  const observed = run('exception');
  expect(observed.status).toBe(plain.status);
  expect(observed.status).not.toBe(0);
  expect(observed.signal).toBe(plain.signal);
  expect(plain.stderr).toContain('TypeError: worker state is invalid');
  expect(observed.stderr).toContain('TypeError: worker state is invalid');
  expect(crashes()).toMatchObject([
    {
      kind: 'uncaught-exception',
      error: { name: 'TypeError', message: 'worker state is invalid' },
    },
  ]);
});

it('keeps the exit code when the thrown error has unusable fields', () => {
  const plain = run('plain-malformed');
  const observed = run('malformed');
  expect(observed.status).toBe(plain.status);
  expect(crashes()).toMatchObject([
    { kind: 'uncaught-exception', error: { name: 'Error', message: '[object]' } },
  ]);
});

it('records an unhandled rejection and keeps the default exit', () => {
  const result = run('rejection');
  expect(result.status).toBe(1);
  expect(crashes()).toMatchObject([
    { kind: 'unhandled-rejection', error: { name: 'RangeError', message: 'no handler' } },
  ]);
});

it('finds the unclean exit and repairs the torn session after the process is killed', async () => {
  const child = spawn(process.execPath, command('hang'), { stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')]);
  expect(String(output)).toBe('ready\n');
  child.kill('SIGKILL');
  await once(child, 'exit');

  const restarted = JSON.parse(run('restart').stdout);
  const [killed] = readLog(join(root, 'diagnostics', 'log'), { sessionId: 's1' }).records.filter(
    ({ event }) => event === 'before-kill',
  );
  expect(restarted.previous).toBe(killed!.run);
  expect(restarted.integrity).toMatchObject({
    status: 'repaired',
    issues: { 'truncated-tail': 1 },
  });
  expect(restarted.trace).toMatchObject([{ kind: 'session', status: 'repaired' }]);
  expect(restarted.counters).toContainEqual(
    expect.objectContaining({ kind: 'repaired', area: 'session_files' }),
  );
  expect(readFileSync(join(root, 'session.jsonl'), 'utf8')).toContain('second');
  expect(crashes().map(({ kind }) => kind)).toEqual(['unclean-exit']);

  const again = JSON.parse(run('restart').stdout);
  expect(again.previous).toBeUndefined();
  expect(again.integrity.status).toBe('repaired');
  expect(crashes()).toHaveLength(1);
});
