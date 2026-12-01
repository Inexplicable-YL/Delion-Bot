import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { hostPorts } from '../../../core/ports';
import type { ResourceRef } from '../../workspace/contract';
import { withResourceFile } from '../../workspace';
import { DOCUMENT_SKILL, assertDocumentDependency, documentPython } from './reader-runtime';

const documentJobs = () => join(hostPorts().paths.temp(), 'delion-document-reading');
const jobIdSchema = z.string().regex(/^job-[A-Za-z0-9]{6}$/);

export async function prepareDocumentResource(ref: ResourceRef) {
  return prepareDocumentFile((input) => withResourceFile(ref, (path) => copyFile(path, input)));
}

export async function prepareDocumentFile(writeInput: (path: string) => Promise<void>) {
  assertDocumentDependency();
  const root = documentJobs();
  await mkdir(root, { recursive: true });
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !jobIdSchema.safeParse(entry.name).success) continue;
    const path = join(root, entry.name);
    if (Date.now() - (await stat(path)).mtimeMs > 24 * 60 * 60 * 1000)
      await rm(path, { recursive: true, force: true });
  }
  const job = await mkdtemp(join(root, 'job-'));
  try {
    const input = join(job, 'input');
    await writeInput(input);
    return {
      jobId: basename(job),
      python: documentPython(),
      script: join(
        hostPorts().paths.home(),
        '.delion-bot',
        'skills',
        DOCUMENT_SKILL,
        'scripts',
        'read.py',
      ),
      input,
      output: join(job, 'output'),
    };
  } catch (error) {
    await rm(job, { recursive: true, force: true });
    throw error;
  }
}

export async function releaseDocumentResource(jobId: unknown): Promise<void> {
  await rm(join(documentJobs(), jobIdSchema.parse(jobId)), { recursive: true, force: true });
}
