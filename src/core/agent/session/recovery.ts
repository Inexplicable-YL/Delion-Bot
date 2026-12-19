import { decodeWorkspacePreview, renderWorkspaceEvidence } from '../context/workspace-evidence';
import { isAbsolute, posix, relative, sep } from 'node:path';
import { fileLists } from '../context/checkpoint';
import { globalContextFiles } from '../../capabilities/context-files';
import type { ScopedDirectory } from '../sandbox/mode';
import { runVcsReads, vcsReadCommands } from '../sandbox/read-vcs';
import { inspectCommandPath, scopedProjectInstructions } from '../sandbox/scoped-files';

export async function recoverProjectContext(
  project: ScopedDirectory,
  details: unknown,
  budget: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const cancellation = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(8_000)])
    : AbortSignal.timeout(8_000);
  const files = fileLists.safeParse(details);
  const relativePath = project.remote ? posix.relative : relative;
  const paths = files.success
    ? [...files.data.modifiedFiles.reverse(), ...files.data.readFiles.reverse()]
    : [];
  const candidates = [
    ...new Set(
      paths.flatMap((path) => {
        const key = relativePath(
          project.host,
          (project.remote ? posix.isAbsolute : isAbsolute)(path)
            ? path
            : project.host + (project.remote ? '/' : sep) + path,
        );
        if (
          !key ||
          key === '..' ||
          key.startsWith('../') ||
          key.startsWith('..\\') ||
          isAbsolute(key)
        )
          return [];
        return [project.host + '/' + key.replaceAll('\\', '/')];
      }),
    ),
  ].slice(0, 4);
  const reads = vcsReadCommands('git status --short --branch', 'bash', project);
  const [instructions, status, ...previews] = await Promise.all([
    scopedProjectInstructions(project),
    reads ? runVcsReads(reads, project, cancellation).catch(() => null) : Promise.resolve(null),
    ...candidates.map(async (path) => {
      try {
        const result = await inspectCommandPath(
          [project],
          path,
          { action: 'read', limit: Math.min(budget, 4_096), byteOffset: 0 },
          cancellation,
        );
        if (result.error) return;
        return decodeWorkspacePreview(
          path,
          Buffer.from(result.data ?? '', 'base64'),
          Boolean(result.nextByteOffset || result.limited),
        );
      } catch {
        return null;
      }
    }),
  ] as const);
  signal?.throwIfAborted();
  return {
    project_context:
      [...globalContextFiles(), ...instructions]
        .map(
          ({ path, content }) =>
            `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
        )
        .join('\n\n') || null,
    recovered_workspace: renderWorkspaceEvidence(
      status?.exitCode === 0 ? status.output : undefined,
      previews.filter((file) => file != null),
      budget,
    ),
  };
}
