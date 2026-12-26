import { it, expect } from 'vitest';
import { mkdtempDisposable, mkdir, writeFile, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareCommand,
  checkNativeCommand,
} from '../../../../../src/core/agent/turn/policy/command';
import type { SessionPolicy } from '../../../../../src/core/agent/sandbox/mode';
const signal = new AbortController().signal;
async function project() {
  const root = await mkdtempDisposable(join(tmpdir(), 'evidence-'));
  const cwd = join(root.path, 'project');
  const state = join(root.path, 'state');
  await mkdir(cwd);
  await mkdir(state);
  const policy: SessionPolicy = {
    cwd,
    mode: 'full',
    sandbox: 'danger-full-access',
    directories: [{ host: cwd }],
    writableRoots: [cwd],
  };
  return {
    cwd,
    state,
    policy,
    prepare: (command: string) => prepareCommand(policy, command, [state], signal, 'bash'),
    [Symbol.asyncDispose]: () => root.remove(),
  };
}
it('tracks project scripts, sibling imports and renamed entry files through review', async () => {
  await using p = await project();
  await writeFile(join(p.cwd, 'entry.data'), "require('./helper')");
  const helper = join(p.cwd, 'helper.js');
  await writeFile(helper, "fs.writeFileSync('output.txt','ok')");
  const decision = await p.prepare('node entry.data');
  expect(decision.reason).toBeUndefined();
  expect(await decision.verify(signal)).toBeUndefined();
  await writeFile(helper, "fs.writeFileSync('other.txt','changed')");
  expect(await decision.verify(signal)).toMatch(/changed/);
  await writeFile(helper, "const root='../state';fs.renameSync('temp',path.join(root,'saved'))");
  expect(await decision.verify(signal)).toMatch(/protected/);
});
it('keeps script and command ownership tied to the workspace across directory links', async () => {
  await using p = await project();
  const link = join(p.cwd, 'out');
  await mkdir(join(p.cwd, 'area'));
  await symlink(join(p.cwd, 'area'), link, 'junction');
  const decision = await p.prepare('echo hello > out/value.txt');
  expect(decision.reason).toBeUndefined();
  await rename(link, join(p.cwd, 'old'));
  await symlink(p.state, link, 'junction');
  expect(await decision.verify(signal)).toMatch(/protected/);
});
it('recognizes literal path receivers and ignores data in comments and strings', async () => {
  await using p = await project();
  const script = join(p.cwd, 'sync');
  await writeFile(
    script,
    "# Path('../state/a').write_text('a')\nprint(\"open('../state/a','w')\")",
  );
  expect((await p.prepare('python sync')).reason).toBeUndefined();
  await writeFile(script, "target = Path('../state/a')\ntarget.write_text('a')");
  expect((await p.prepare('python sync')).reason).toMatch(/protected/);
});
it('follows package commands, literal shell wrappers and project changes', async () => {
  await using p = await project();
  const pkg = join(p.cwd, 'package.json');
  await writeFile(pkg, JSON.stringify({ scripts: { build: 'node build.js' } }));
  await writeFile(join(p.cwd, 'build.js'), "console.log('ok')");
  const gate = await p.prepare('npm run build');
  expect(gate.reason).toBeUndefined();
  await writeFile(pkg, JSON.stringify({ scripts: { build: 'node other.js' } }));
  await writeFile(join(p.cwd, 'other.js'), "console.log('other')");
  expect(await gate.verify(signal)).toMatch(/changed/);
  expect((await p.prepare("bash -c 'echo value > ../state/file'")).reason).toMatch(/protected/);
  await expect(gate.verify(AbortSignal.abort())).rejects.toThrow();
});
it.each(['%SystemRoot%/File', 'C:/Windows/File', '/c/Windows/File', 'FileSystem::C:/Windows/File'])(
  'keeps protected Windows aliases out of local shell writes: %s',
  async (target) => {
    await using p = await project();
    const result = checkNativeCommand(
      { ...p.policy, cwd: 'C:/project' },
      {
        shell: 'powershell',
        command: 'Set-Content -Path ' + target + ' -Value demo',
        background: false,
        readOnly: false,
      },
      'win32',
    );
    expect(result?.denyKind).toBe('bypass-immune');
  },
);

it('retains the directory entry point when reviewing a local module', async () => {
  await using p = await project();
  await mkdir(join(p.cwd, 'lib'));
  const entry = join(p.cwd, 'lib', 'index.js');
  await writeFile(join(p.cwd, 'main.js'), "require('./lib')");
  await writeFile(entry, "console.log('ready')");
  const decision = await p.prepare('node main.js');
  expect(decision.reason).toBeUndefined();
  expect(await decision.verify(signal)).toBeUndefined();
  await writeFile(entry, "console.log('updated')");
  expect(await decision.verify(signal)).toMatch(/changed/);
});
