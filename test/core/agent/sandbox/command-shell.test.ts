import { expect, it } from 'vitest';
import { resolveCommandShell } from '../../../../src/core/agent/sandbox/command-shell';

it('reports the shell selected for the session command', () => {
  expect(resolveCommandShell('auto', true, true, true)).toBe('bash');
  expect(resolveCommandShell('auto', true, true, false)).toBe('cmd');
  expect(resolveCommandShell('auto', true, false, true)).toBe('cmd');
  expect(resolveCommandShell('powershell', true, true, true)).toBe('powershell');
  expect(resolveCommandShell('bash', false, true, false)).toBe('bash');
});
