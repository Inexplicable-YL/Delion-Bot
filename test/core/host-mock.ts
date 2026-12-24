import { Tokenizer } from '../../src/app/main/tokenizer';
import { scriptImports } from '../../src/app/main/script-imports';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { vi } from 'vitest';
import { coreSchema } from '../../src/core/data/schema';
import { provideHostPorts, type BundledResource, type HostPorts } from '../../src/core/ports';

const scratch = mkdtempSync(join(tmpdir(), 'nisyro-test-'));
let storageOverride: string | null = null;
const secrets = new Map<string, string>();
const bundledInRepo: Record<BundledResource, string> = {
  'nisyro-helper': 'vendor/nisyro-helper',
  'remote-rg': '.build/remote-rg',
  openssh: 'vendor/openssh',
  scopedfs: '.build/scopedfs',
};

const testPorts: HostPorts = {
  tokenizer: new Tokenizer(),
  scriptImports,
  paths: {
    userData: () => scratch,
    home: () => scratch,
    documents: () => scratch,
    temp: () => scratch,
    storage: () => storageOverride ?? scratch,
    setStorage: (path) => {
      storageOverride = path;
    },
    bundled: (name) => resolve(bundledInRepo[name]),
    bash: () => 'bash',
    quickjsWorker: () => resolve('src/app/main/quickjs-worker.ts'),
  },
  secrets: {
    write: (namespace, plaintext) => {
      secrets.set(namespace, plaintext);
      return Promise.resolve();
    },
    read: (namespace) => secrets.get(namespace) ?? null,
    remove: (namespace) => {
      secrets.delete(namespace);
      return Promise.resolve();
    },
  },
  notifier: {
    notifyRunFinished: vi.fn(),
    notifyAwaitingAnswer: vi.fn(),
    notifyScheduleFailed: vi.fn(),
    show: vi.fn(),
  },
  broadcaster: {
    subscribe: vi.fn(),
    send: vi.fn(),
  },
  imageCodec: {
    preview: vi.fn(() => null),
  },
  desktop: {
    pickFiles: vi.fn(async () => []),
    pickSavePath: vi.fn(async () => null),
    reveal: vi.fn(),
    open: vi.fn(async () => {}),
    trash: vi.fn(async () => {}),
    sendToWindows: vi.fn(),
  },
  network: {
    fetch: vi.fn(() => Promise.reject(new Error('单元测试不访问网络'))),
  },
  database: () => {
    throw new Error('用例未提供数据库：provideTestHostPorts({ database })');
  },
  workspaceClient: () => null,
  projects: { find: () => null, local: () => [], remoteOf: () => null },
};

provideHostPorts(testPorts);

export function provideTestHostPorts({
  paths,
  ...overrides
}: Partial<Omit<HostPorts, 'paths'>> & { paths?: Partial<HostPorts['paths']> }): void {
  provideHostPorts({ ...testPorts, ...overrides, paths: { ...testPorts.paths, ...paths } });
}

export function installCoreSchema(db: { exec(sql: string): unknown }): void {
  for (const sql of coreSchema.tables) db.exec(sql);
}
