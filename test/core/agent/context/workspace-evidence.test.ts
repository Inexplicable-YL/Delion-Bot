import { expect, it } from 'vitest';
import {
  decodeWorkspacePreview,
  renderWorkspaceEvidence,
  workspaceBudget,
} from '../../../../src/core/agent/context/workspace-evidence';

it('keeps complete unicode characters at a partial read boundary and rejects non-text files', () => {
  const bytes = Buffer.from('parser' + String.fromCodePoint(0x1f30d));
  const partial = bytes.subarray(0, bytes.length - 1);
  expect(decodeWorkspacePreview('a.ts', partial, true)).toEqual({
    path: 'a.ts',
    text: 'parser',
    truncated: true,
  });
  expect(decodeWorkspacePreview('a.ts', partial, false)).toBeUndefined();
  expect(decodeWorkspacePreview('binary', Buffer.from([1, 0, 2]), true)).toBeUndefined();
  expect(decodeWorkspacePreview('invalid', Buffer.from([255, 254]), true)).toBeUndefined();
});

it('bounds escaped file previews and git status together while retaining paths and complete small files', () => {
  const text = (String.fromCodePoint(0x1f30d) + '\n\t"\\').repeat(1024);
  const files = [
    { path: 'modified.ts', text, truncated: false },
    { path: 'small.ts', text: 'ok', truncated: false },
    { path: 'read.ts', text, truncated: true },
  ];
  const budget = workspaceBudget(4096);
  const result = renderWorkspaceEvidence('## main\n' + text, files, budget);
  expect(Buffer.byteLength(result)).toBeLessThanOrEqual(budget);
  const entries = result
    .split('\n\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  expect(entries).toMatchObject([
    { path: 'modified.ts', truncated: true },
    files[1],
    { path: 'read.ts', truncated: true },
  ]);
  expect(entries[0].text.length).toBeGreaterThan(10);
  expect(entries[0].text.isWellFormed()).toBe(true);
  expect(files[0]?.text).toBe(text);
});

it('skips an unaffordable path without starving the next readable file in a small window', () => {
  const budget = workspaceBudget(1000);
  const result = renderWorkspaceEvidence(
    undefined,
    [
      { path: 'x'.repeat(600), text: 'first', truncated: false },
      { path: 'notes.md', text: 'last', truncated: false },
    ],
    budget,
  );
  expect(Buffer.byteLength(result)).toBeLessThanOrEqual(budget);
  expect(result).toContain('notes.md');
});
