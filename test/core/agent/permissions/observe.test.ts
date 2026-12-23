import { mkdtempSync, realpathSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { commandPermission } from '../../../../src/core/agent/permissions/command';
import { pathCapability } from '../../../../src/core/agent/permissions/paths';
import { utilityEffects } from '../../../../src/core/agent/permissions/operands/utility';
import { cmdEffects } from '../../../../src/core/agent/permissions/operands/cmd';
import { pipelineEffects } from '../../../../src/core/agent/permissions/operands/powershell';
import { scriptRisk } from '../../../../src/core/agent/permissions/script-risk';
import type { SessionPolicy } from '../../../../src/core/agent/sandbox/mode';

let host: string;
let outside: string;
let policy: SessionPolicy;
beforeEach(() => {
  host = mkdtempSync(join(realpathSync.native(tmpdir()), 'permission-capabilities-'));
  outside = mkdtempSync(join(realpathSync.native(tmpdir()), 'permission-external-'));
  policy = {
    cwd: host,
    directories: [{ host }],
    writableRoots: [host],
    sandbox: 'workspace-write',
    mode: 'approval',
  };
});
afterEach(() => {
  rmSync(host, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const command = (
  source: string,
  shell: 'bash' | 'cmd' | 'powershell' = 'bash',
  overrides: Partial<SessionPolicy> = {},
) =>
  commandPermission(
    { ...policy, ...overrides },
    { command: source, shell, readOnly: false, background: false },
  );

it.each([
  ['bash', 'sort README.md | uniq -c'],
  ['bash', 'du -sh src'],
  ['bash', 'diff -u README.md CHANGELOG.md'],
  ['bash', 'sha256sum README.md'],
  ['bash', 'readlink -f src'],
  ['bash', 'basename src/core'],
  ['bash', 'file README.md'],
  ['bash', 'realpath src'],
  ['bash', 'tree -L 2 src'],
  ['bash', 'column -t README.md'],
  ['bash', 'od -c README.md'],
  ['bash', 'strings README.md'],
  ['bash', 'fold -w 100 README.md'],
  ['bash', 'jq -r .name package.json'],
  ['bash', 'cd src && wc -l core/ports.ts'],
  ['bash', 'git status --short'],
  ['bash', 'find src -name "*.ts"'],
  ['bash', 'rg -n value src | head -n 5'],
  ['bash', 'cat README.md'],
  ['powershell', 'Get-ChildItem src -File | Sort-Object Length | Select-Object -First 3'],
  ['powershell', 'Get-Content package.json -Raw | ConvertFrom-Json | Select-Object name'],
  ['powershell', 'Get-FileHash README.md -Algorithm SHA256'],
  ['powershell', 'Split-Path src/core -Parent'],
  ['powershell', 'Get-Content README.md | Select-Object -First 1'],
  ['powershell', 'Get-Content README.md | Measure-Object -Word'],
  ['powershell', 'Get-ChildItem src -File | Group-Object Extension'],
  ['cmd', 'dir /b src'],
  ['cmd', 'type README.md'],
  ['cmd', 'findstr /n name package.json'],
  ['cmd', 'fc README.md CHANGELOG.md'],
  ['cmd', 'tree src /f'],
] as const)('allows bounded read-only inspection in %s (%s)', (shell, source) => {
  expect(command(source, shell)).toMatchObject({ decision: 'allow' });
});

it.each([
  ['bash', 'sort README.md -o result.txt'],
  ['bash', 'uniq -c README.md result.txt'],
  ['bash', 'tar -xf input.tar'],
  ['bash', 'rm -rf .'],
  ['bash', 'curl -XPOST https://example.com'],
  ['bash', 'terraform apply'],
  ['bash', 'kubectl exec pod -- sh'],
  ['bash', 'docker compose down'],
  ['bash', 'git push origin main'],
  ['cmd', 'copy C:\\project\\inside.txt C:\\outside\\result.txt'],
  ['powershell', 'Get-Content README.md | Out-File result.txt'],
  ['powershell', 'Remove-Item -Recurse result.txt'],
] as const)(
  'keeps consequential operations out of direct read access in %s (%s)',
  (shell, source) => {
    expect(command(source, shell).decision).not.toBe('allow');
  },
);

it('detects path destinations even when they only appear in named and redirection arguments', () => {
  expect(
    cmdEffects('sort', ['/o', 'C:\\outside\\report.txt', 'C:\\project\\input.txt'])?.paths,
  ).toEqual(expect.arrayContaining([{ path: 'C:\\outside\\report.txt', action: 'write' }]));
  expect(command('echo result > ../outside.txt').decision).not.toBe('allow');
  expect(command('sort README.md -o ../outside.txt').decision).not.toBe('allow');
  expect(pathCapability({ path: '../outside.txt', action: 'write' }, policy)).toMatchObject({
    escapes: true,
  });
});

it('checks resolved path identities and protected external roots', () => {
  const link = join(host, 'external');
  symlinkSync(outside, link, 'junction');
  expect(pathCapability({ path: 'external/new.txt', action: 'write' }, policy).risk).toBeDefined();
  expect(
    pathCapability(
      { path: join(outside, 'token'), action: 'read' },
      { ...policy, protectedRoots: [outside] },
    ).risk,
  ).toBe('sensitive');
  expect(
    pathCapability({ path: join(host, '.ssh', 'id_ed25519'), action: 'read' }, policy).risk,
  ).toBe('sensitive');
});

it('parses utility option values without treating output paths as input', () => {
  expect(utilityEffects('sort', ['README.md'])?.paths).toEqual([
    { path: 'README.md', action: 'read' },
  ]);
  expect(utilityEffects('sort', ['-o', 'result.txt', 'README.md'])?.paths).toEqual(
    expect.arrayContaining([
      { path: 'result.txt', action: 'write' },
      { path: 'README.md', action: 'read' },
    ]),
  );
  expect(utilityEffects('uniq', ['first.txt', 'second.txt'])?.paths).toEqual([
    { path: 'first.txt', action: 'read' },
    { path: 'second.txt', action: 'write' },
  ]);
  expect(utilityEffects('jq', ['-r', '.name', 'package.json'])?.inspected).toBe(true);
  expect(utilityEffects('jq', ['-f', 'filter.jq', 'package.json'])?.inspected).toBe(false);
  expect(utilityEffects('tar', ['-tf', 'archive.tar'])?.paths).toContainEqual({
    path: 'archive.tar',
    action: 'read',
  });
  expect(utilityEffects('tar', ['-xzf', 'archive.tar'])?.consequences.has('opaque')).toBe(true);
});

it('models service actions separately from bounded public status queries', () => {
  expect(command('gh pr view 107 --json title,url').decision).toBe('allow');
  expect(command('gh -R owner/repo pr list --limit 3').decision).toBe('allow');
  expect(command('kubectl explain pods -o plaintext').decision).toBe('allow');
  for (const source of [
    'gh pr merge 107',
    'npm publish',
    'pnpm --filter ui publish',
    'npm owner add alice sample',
    'terraform apply',
    'kubectl exec pod -- sh',
    'kubectl delete pod old --dry-run=none',
    'gh run view 107 --log',
    'gh pr view 107 --web',
  ]) {
    const result = command(source, 'bash', { mode: 'auto-approval' });
    expect(result, source).toMatchObject({ decision: 'ask', reason: expect.any(String) });
    expect(result, source).not.toHaveProperty('review');
  }
  const remote = {
    cwd: '/srv/repo',
    directories: [{ host: '/srv/repo', remote: { host: 'build' } }],
    writableRoots: ['/srv/repo'],
  };
  expect(command('gh release download v1 --output ../artifact.zip', 'bash', remote)).toEqual({
    decision: 'outside',
    target: '/srv/artifact.zip',
  });
  expect(command('gh release download v1 --output ../.ssh/config', 'bash', remote)).toMatchObject({
    decision: 'ask',
    reason: expect.any(String),
  });
  expect(command('kubectl explain pods -o jsonpath-file=../fields.txt').decision).not.toBe('allow');
});

it('keeps PowerShell reads separate from script execution and output redirection', () => {
  const read = pipelineEffects('Get-Content README.md | ConvertFrom-Json | Select-Object name');
  const write = pipelineEffects('Get-Content README.md | Out-File result.txt');
  expect(read?.inspected).toBe(true);
  expect(write?.inspected).toBe(false);
  expect(write?.paths).toContainEqual({ path: 'result.txt', action: 'write' });
  expect(pipelineEffects('Get-Content $env:USERPROFILE\\.ssh\\id_ed25519')).toBeUndefined();
});

it('audits local project scripts and flags sensitive reads and side effects', () => {
  mkdirSync(join(host, 'scripts'));
  writeFileSync(
    join(host, 'package.json'),
    JSON.stringify({ scripts: { test: 'node scripts/check.js' } }),
  );
  writeFileSync(
    join(host, 'scripts', 'check.js'),
    "import fs from 'node:fs'; fs.readFileSync('../.env');",
  );
  const task = command('pnpm test');
  expect(task).toMatchObject({ decision: 'ask', reason: expect.any(String) });
  expect(scriptRisk("require('node:fs').readFileSync('../.env')", policy, 'check.js')).toBe(
    'private',
  );
  expect(
    scriptRisk(
      "require('child_process').execSync('curl -X POST https://example.test')",
      policy,
      'check.js',
    ),
  ).toBe('execute');
  expect(scriptRisk('console.log(1)', policy, 'check.js')).toEqual({ references: new Set() });
});

it('keeps simple local file processing from requiring a human approval', () => {
  expect(command('touch result.txt', 'bash')).toMatchObject({ decision: 'ask' });
  expect(command('rm -rf /', 'bash', { mode: 'full' })).toMatchObject({ decision: 'deny' });
});
