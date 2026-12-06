import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { read as readWorkbook } from 'xlsx';

const mocks = vi.hoisted(() => ({
  directory: '',
  enabled: true,
  insert: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../../../../src/core/agent/session/store', () => ({
  insertSession: mocks.insert,
  chatShareDirectory: (id: string) => {
    const path = join(mocks.directory, id);
    mkdirSync(path, { recursive: true });
    return path;
  },
}));
vi.mock('../../../../src/core/agent/session/commands', () => ({ deleteSession: mocks.remove }));
vi.mock('../../../../src/core/agent/chat-files', () => ({
  userChatWrite: (_paths: string[], work: () => unknown) => work(),
}));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  listGlobalSkills: () =>
    ['docx', 'pptx', 'xlsx'].map((name) => ({ name, origin: 'builtin', enabled: mocks.enabled })),
}));

import { provideTestHostPorts } from '../../../core/host-mock';
import { createOfficeDocument } from '../../../../src/modules/document/main/create-office';

beforeEach(() => {
  mocks.directory = mkdtempSync(join(tmpdir(), 'delion-office-create-'));
  mocks.enabled = true;
  mocks.insert.mockReset().mockImplementation(() => randomUUID());
  provideTestHostPorts({});
});
afterEach(() => rmSync(mocks.directory, { recursive: true, force: true }));

it('creates each Office file in its own new session with readable starter content', async () => {
  const sessions = new Set<string>();
  for (const format of ['docx', 'pptx', 'xlsx'] as const) {
    const { path, sessionId } = await createOfficeDocument({ format });
    sessions.add(sessionId);
    expect(path.startsWith(join(mocks.directory, sessionId))).toBe(true);
    expect(path.endsWith(`.${format}`)).toBe(true);
    expect(readFileSync(path).subarray(0, 2).toString()).toBe('PK');
    if (format === 'xlsx') {
      const workbook = readWorkbook(readFileSync(path));
      expect(workbook.SheetNames).toHaveLength(1);
      expect(workbook.Sheets[workbook.SheetNames[0]!]!['A1']?.t).toBe('s');
    }
  }
  expect(sessions.size).toBe(3);
  expect(mocks.insert).toHaveBeenCalledWith(null);
});

it('requires an enabled editing skill before allocating a session', async () => {
  mocks.enabled = false;
  await expect(createOfficeDocument({ format: 'docx' })).rejects.toThrow('Skills');
  expect(mocks.insert).not.toHaveBeenCalled();
});
