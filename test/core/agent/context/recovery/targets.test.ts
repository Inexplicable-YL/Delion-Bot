import { expect, it } from 'vitest';
import { recoveryTargets } from '../../../../../src/core/agent/context/recovery/targets';
import { fitStatus } from '../../../../../src/core/agent/context/recovery/status';
import { preloadPi, requirePiSync } from '../../../../../src/core/agent/session/store';

it('locates an edited line from a confirmed read and limits recovery to checkpoint files', async () => {
  await preloadPi();
  const manager = requirePiSync().SessionManager.inMemory();
  const calls: import('@earendil-works/pi-ai').ToolCall[] = [
    {
      type: 'toolCall' as const,
      id: 'a',
      name: 'read',
      arguments: { path: 'lib/a.ts', offset: 300 },
    },
    {
      type: 'toolCall' as const,
      id: 'b',
      name: 'edit',
      arguments: { path: '/repo/lib/a.ts', oldText: 'alpha\nbeta', newText: 'alpha\nfixed' },
    },
    {
      type: 'toolCall' as const,
      id: 'c',
      name: 'read',
      arguments: { path: 'outside.txt', offset: 99 },
    },
  ];
  manager.appendMessage({
    role: 'assistant',
    content: calls,
    model: 'one',
    provider: 'local',
    api: 'openai-completions',
    timestamp: 1,
    stopReason: 'toolUse',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  for (const call of calls)
    manager.appendMessage({
      role: 'toolResult',
      toolName: call.name,
      toolCallId: call.id,
      timestamp: 2,
      content: [{ type: 'text', text: call.id === 'a' ? 'first\nalpha\nbeta' : 'ok' }],
      isError: false,
    });
  const files = {
    modifiedFiles: ['lib/a.ts', '../escape', '/other/b'],
    readFiles: ['./lib/a.ts', 'notes'],
  };
  expect(recoveryTargets('/repo', true, files, manager.getBranch())).toMatchObject([
    { path: '/repo/lib/a.ts', source: 'edit', location: { line: 302 } },
    { path: '/repo/notes' },
  ]);
});

it('preserves conflicts and active paths in shortened status output', () => {
  const status = [
    '## main',
    ...Array.from({ length: 500 }, (_, i) => '?? build/log' + i),
    'UU conflict',
    ' M lib/a.ts',
  ].join('\n');
  const excerpt = fitStatus(status, ['lib/a.ts'], 120);
  expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(120);
  expect(excerpt).toContain('UU conflict');
  expect(excerpt).toContain(' M lib/a.ts');
});
