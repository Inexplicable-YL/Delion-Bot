import Database from 'better-sqlite3';
import { rmSync } from 'node:fs';
import { vi } from 'vitest';
import type { StoredLlmProvider } from '../../src/core/agent/model/llm-config';
import * as pi from '../../src/core/agent/pi';
import { installCoreSchema } from './host-mock';
import { MockOpenAiServer, mockFrames, type RecordedRequest } from './agent/mock-openai-server';

const HOST_TABLES = `
  CREATE TABLE workspace_entries (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL,
    kind TEXT NOT NULL, local_path TEXT, remote_id TEXT, updated_at TEXT NOT NULL);
  CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export async function startMockModel() {
  vi.spyOn(pi, 'summarizeSessionTitle').mockResolvedValue('');
  const server = await MockOpenAiServer.start();
  const provider: StoredLlmProvider = {
    id: 'p1',
    name: 'mock',
    baseUrl: server.baseUrl,
    apiKey: 'test-only',
    models: ['mock-model'],
    piProvider: null,
    enabled: true,
  };
  const db = new Database(':memory:');
  db.exec(HOST_TABLES);
  installCoreSchema(db);
  return { server, provider, db };
}

export async function stopMockModel(
  { server, db }: { server: MockOpenAiServer; db: Database.Database | null },
  root: string,
) {
  vi.mocked(pi.summarizeSessionTitle).mockRestore();
  await server.close();
  db?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

export const reply = (text: string, delayMs = 0) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.textDelta(text.slice(0, 1)),
    { ...mockFrames.textDelta(text.slice(1)), delayMs },
    mockFrames.finishFrame('stop'),
  ],
});

export const askInput = (text: string, attachments: string[] = []) => ({
  text,
  attachments,
  context: [],
  comments: [],
});

export function recordRequests(server: MockOpenAiServer) {
  const requests: RecordedRequest[] = [];
  const stop = server.onRequest((request) => requests.push(request));
  return { requests, stop };
}
