import { workspaceReads } from '../turn/runner/compaction/recovery/reads';
import { decodeWorkspacePreview, renderWorkspaceEvidence } from '../context/workspace-evidence';
import { recoveryTargets } from '../context/recovery/targets';
import { globalContextFiles } from '../../capabilities/context-files';
import type { ScopedDirectory } from '../sandbox/mode';
import { runVcsReads, vcsReadCommands } from '../sandbox/read-vcs';
import { inspectCommandPath, scopedProjectInstructions } from '../sandbox/scoped-files';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { SystemMessage } from '@earendil-works/pi-ai';

export function missingInstructions(
  files: readonly { path: string; content: string }[],
  system?: SystemMessage,
) {
  const active = system
    ? [
        ...(typeof system.content === 'string'
          ? [system.content]
          : system.content.map((part) => part.text)),
        ...Object.values(system.sections ?? {}),
      ]
    : [];
  const missing = new Set<string>();
  for (const { path, content } of files) {
    const block =
      '<project_instructions path="' + path + '">\n' + content + '\n</project_instructions>';
    if (!active.some((part) => part?.includes(block))) missing.add(block);
  }
  return [...missing].join('\n\n') || null;
}

export async function recoverProjectContext(
  project: ScopedDirectory,
  details: unknown,
  budget: number,
  signal: AbortSignal | undefined,
  branch: readonly SessionEntry[],
  system?: SystemMessage,
) {
  signal?.throwIfAborted();
  const cancellation = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(8_000)])
    : AbortSignal.timeout(8_000);
  const candidates = recoveryTargets(project.host, !!project.remote, details, branch);
  const reads = vcsReadCommands('git status --short --branch', 'bash', project);
  const [instructions, status, previews] = await Promise.all([
    scopedProjectInstructions(project),
    reads ? runVcsReads(reads, project, cancellation).catch(() => null) : Promise.resolve(null),
    workspaceReads(
      candidates,
      { signal: cancellation, parent: signal, concurrent: project.remote ? 2 : 4, perFileMs: 3500 },
      async ({ path, location, source }, readSignal) => {
        const limit = Math.min(budget, 4096);
        const range =
          location && 'line' in location && location.line > 1
            ? { lineOffset: location.line, lineLimit: 100 }
            : { byteOffset: location && 'byteOffset' in location ? location.byteOffset : 0 };
        const result = await inspectCommandPath(
          [project],
          path,
          { action: 'read', limit, ...range },
          readSignal,
        );
        if (result.error) return;
        const preview = decodeWorkspacePreview(
          path,
          Buffer.from(result.data ?? '', 'base64'),
          Boolean(result.nextByteOffset || result.nextOffset || result.limited),
        );
        if (!preview) return;
        if (location)
          return {
            ...preview,
            ...location,
            source,
            truncated:
              preview.truncated ||
              ('line' in location ? location.line > 1 : location.byteOffset > 0),
          };
        return preview;
      },
    ),
  ] as const);
  signal?.throwIfAborted();
  return {
    project_context: missingInstructions([...globalContextFiles(), ...instructions], system),
    recovered_workspace: renderWorkspaceEvidence(
      status?.exitCode === 0 ? status.output : undefined,
      previews,
      budget,
      candidates.map((item) => item.relative),
    ),
  };
}
