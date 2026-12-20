import { mkdtempSync } from 'node:fs';
import { readdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const profile = vi.hoisted(() => ({ root: '' }));
profile.root = mkdtempSync(join(tmpdir(), 'nisyro-document-resource-'));
vi.mock('electron', () => ({ app: { getPath: () => profile.root } }));
vi.mock('../../../../src/modules/document/main/mineru', async () => {
  const { copyFile, mkdir } = await import('node:fs/promises');
  return {
    documentToken: vi.fn(() => 'token'),
    parseDocument: vi.fn(
      async (_token: string, input: string, output: string, _signal?: AbortSignal) => {
        await mkdir(output);
        await copyFile(input, join(output, 'content.md'));
        return { content: join(output, 'content.md'), characters: 0, images: [] };
      },
    ),
  };
});
vi.mock('../../../../src/modules/workspace/main/documents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/modules/workspace/main/documents')>()),
  workspaceFilePath: vi.fn(),
}));
import {
  prepareDocumentFile,
  prepareDocumentResource,
  releaseDocumentResource,
} from '../../../../src/modules/document/main/resource-job';
import { documentJobsDirectory } from '../../../../src/core/capabilities/documents';
import { workspaceFilePath } from '../../../../src/modules/workspace/main/documents';
import { workspaceResourceResolver } from '../../../../src/modules/workspace/main/read-resource';
import { registerResourceResolver } from '../../../../src/core/capabilities/resources';
import { documentToken, parseDocument } from '../../../../src/modules/document/main/mineru';

registerResourceResolver('workspace', workspaceResourceResolver);

beforeEach(() => vi.clearAllMocks());
afterAll(() => rm(profile.root, { recursive: true, force: true }));

it('reads a snapshot and never removes the original workspace document', async () => {
  const source = join(profile.root, 'original.pdf');
  await writeFile(source, 'original document');
  vi.mocked(workspaceFilePath).mockResolvedValue(source);
  const job = await prepareDocumentResource({ type: 'workspace', id: source });
  await writeFile(source, 'edited after preparation');
  expect(await readFile(job.content, 'utf8')).toBe('original document');
  await releaseDocumentResource(job.jobId);
  expect(await readFile(source, 'utf8')).toBe('edited after preparation');
});

it('rejects cleanup traversal and checks the token before acquiring files', async () => {
  await expect(releaseDocumentResource('../original.pdf')).rejects.toThrow();
  vi.mocked(documentToken).mockImplementationOnce(() => {
    throw new Error('missing token');
  });
  await expect(prepareDocumentResource({ type: 'workspace', id: 'missing.pdf' })).rejects.toThrow(
    'missing token',
  );
});

it('forwards cancellation to parsing and removes the unfinished job', async () => {
  const received = Promise.withResolvers<AbortSignal>();
  vi.mocked(parseDocument).mockImplementationOnce((_token, _input, _output, signal) => {
    received.resolve(signal!);
    return new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    });
  });
  const controller = new AbortController();
  const pending = prepareDocumentFile(
    async (input) => {
      await writeFile(input, 'document');
    },
    undefined,
    controller.signal,
  );
  const signal = await received.promise;
  const rejection = expect(pending).rejects.toThrow();
  controller.abort();
  await rejection;
  expect(signal.aborted).toBe(true);
  expect(await readdir(documentJobsDirectory())).toEqual([]);
});
