import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { hostPorts } from '../../../core/ports';
import { documentJobsDirectory } from '../../../core/capabilities/documents';
import type { ResourceRef } from '../../workspace/contract';
import { withResourceFile } from '../../workspace';
import { DOCUMENT_SKILL, assertDocumentDependency, documentPython } from './reader-runtime';

const jobIdSchema = z.string().regex(/^job-[A-Za-z0-9]{6}$/);

export async function prepareDocumentResource(ref: ResourceRef, sessionId?: string) {
  return prepareDocumentFile(
    (input) => withResourceFile(ref, (path) => copyFile(path, input), sessionId),
    sessionId,
  );
}

export async function prepareDocumentFile(
  writeInput: (path: string) => Promise<void>,
  sessionId?: string,
) {
  assertDocumentDependency();
  const root = documentJobsDirectory(sessionId);
  await mkdir(root, { recursive: true });
  const directories = [documentJobsDirectory()];
  for (const owner of await readdir(documentJobsDirectory(), { withFileTypes: true })) {
    if (owner.isDirectory() && z.uuid().safeParse(owner.name).success)
      directories.push(documentJobsDirectory(owner.name));
  }
  for (const directory of directories) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !jobIdSchema.safeParse(entry.name).success) continue;
      const path = join(directory, entry.name);
      if (Date.now() - (await stat(path)).mtimeMs > 24 * 60 * 60 * 1000)
        await rm(path, { recursive: true, force: true });
    }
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

export async function releaseDocumentResource(jobId: unknown, sessionId?: string): Promise<void> {
  await rm(join(documentJobsDirectory(sessionId), jobIdSchema.parse(jobId)), {
    recursive: true,
    force: true,
  });
}
