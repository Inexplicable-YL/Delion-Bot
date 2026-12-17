import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, expect, it } from 'vitest';
import { foreignChatPath, rebaseChatText } from '../../../../src/core/agent/files/chat-paths';
import { hostPorts } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';

beforeEach(() => {
  provideTestHostPorts({});
});

it('rebases only paths that exist in the copied session', () => {
  const storage = hostPorts().paths.storage();
  const source = randomUUID();
  const target = randomUUID();
  const share = join(storage, 'chat-share', source);
  const copied = join(storage, 'chat-share', target);
  mkdirSync(copied, { recursive: true });
  writeFileSync(join(copied, 'report.md'), 'report');
  writeFileSync(join(copied, 'draft file.txt'), 'draft');
  writeFileSync(join(copied, 'notes (2).txt'), 'notes');
  try {
    expect(rebaseChatText(`[report](${share}/report.md)`, source, target)).toBe(
      `[report](${copied}/report.md)`,
    );
    expect(rebaseChatText(`[draft](${share}/draft file.txt)`, source, target)).toBe(
      `[draft](${copied}/draft file.txt)`,
    );
    expect(rebaseChatText(pathToFileURL(join(share, 'draft file.txt')).href, source, target)).toBe(
      pathToFileURL(join(copied, 'draft file.txt')).href,
    );
    expect(rebaseChatText(`${share}/missing.txt`, source, target)).toBe(`${share}/missing.txt`);
    expect(
      rebaseChatText(
        `[notes](${share}/notes (2).txt) [report](${share}/report.md)`,
        source,
        target,
      ),
    ).toBe(`[notes](${copied}/notes (2).txt) [report](${copied}/report.md)`);
    expect(rebaseChatText(`${share}/report.md`, randomUUID(), target)).toBe(`${share}/report.md`);
  } finally {
    rmSync(copied, { recursive: true, force: true });
  }
});

it('recognizes paths belonging to another session', () => {
  const owner = randomUUID();
  const other = randomUUID();
  const storage = hostPorts().paths.storage();
  expect(foreignChatPath(`cat ${join(storage, 'chat-share', owner, 'a.md')}`, owner)).toBe(false);
  expect(foreignChatPath(`cat ${join(storage, 'chat-sessions', other, 'a.md')}`, owner)).toBe(true);
  expect(foreignChatPath('cat /etc/hosts', owner)).toBe(false);
});
