import { it, expect } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  checkNativeCommand,
  protectedWrite,
} from '../../../../../src/core/agent/turn/policy/command';
import type { SessionPolicy } from '../../../../../src/core/agent/sandbox/mode';
function policy(cwd: string): SessionPolicy {
  return {
    cwd,
    mode: 'full',
    sandbox: 'danger-full-access',
    directories: [{ host: cwd }],
    writableRoots: [cwd],
  };
}
it('guards protected windows paths independently of the session mode', () => {
  const result = checkNativeCommand(
    policy('C:/work'),
    {
      shell: 'powershell',
      command: 'Set-Content -Path C:/Windows/example.txt -Value sample',
      background: false,
      readOnly: false,
    },
    'win32',
  );
  expect(result?.denyKind).toBe('bypass-immune');
});
it('detects indirect application writes and permits ordinary project writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'turn-policy-'));
  try {
    const cwd = join(root, 'project');
    const state = join(root, 'application');
    await mkdir(cwd);
    await mkdir(state);
    const script = join(cwd, 'update.js');
    const signal = new AbortController().signal;
    const command = 'node update.js';
    await writeFile(
      script,
      'const fs=require("fs");fs.writeFileSync(' +
        JSON.stringify(join(state, 'file').replaceAll('\\', '/')) +
        ',"text")',
    );
    expect(await protectedWrite(policy(cwd), command, [state], signal)).toBe(true);
    await writeFile(script, 'const fs=require("fs");fs.writeFileSync("project.txt","text")');
    expect(await protectedWrite(policy(cwd), command, [state], signal)).toBe(false);
    await expect(
      protectedWrite(policy(cwd), command, [state], AbortSignal.abort()),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
