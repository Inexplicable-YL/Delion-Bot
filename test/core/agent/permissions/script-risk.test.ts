import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { scriptRisk } from '../../../../src/core/agent/permissions/script-risk';
import type { SessionPolicy } from '../../../../src/core/agent/sandbox/mode';

it('allows the local helper build script without forwarding private environment data', () => {
  const cwd = resolve('.');
  const policy: SessionPolicy = {
    cwd,
    directories: [{ host: cwd }],
    writableRoots: [cwd],
    mode: 'auto-approval',
    sandbox: 'workspace-write',
  };
  const source = readFileSync(resolve(cwd, 'scripts/build/build-scopedfs.ts'), 'utf8');
  expect(scriptRisk(source, policy, 'scripts/build/build-scopedfs.ts')).toMatchObject({
    references: new Set(),
  });
});

it('flags passing the full process environment to a child command', () => {
  const cwd = resolve('.');
  const policy: SessionPolicy = {
    cwd,
    directories: [{ host: cwd }],
    writableRoots: [cwd],
    mode: 'auto-approval',
    sandbox: 'workspace-write',
  };
  expect(
    scriptRisk(
      "spawnSync('go', [], { env: { ...process.env, CGO_ENABLED: '0' } })",
      policy,
      'build.js',
    ),
  ).toBe('private');
});
