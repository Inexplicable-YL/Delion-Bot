import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AreaSweep, RetentionArea } from '../../data/diagnostics/retention';
import { dayMs } from '../../data/diagnostics/retention';
import { diagnosticsPaths, storedFiles } from '../../data/diagnostics/paths';
import { hostPorts } from '../../ports';
import { piAgentDir } from '../model/model-runtime';
import { sweepSessionBackups } from '../session/integrity/backups';
import { pruneTaskHistory } from '../tasks/task-history';
import { removeTaskOutput, taskOutputDirectory } from '../tasks/tasks';
import { sweepBundles } from './bundle-store';

const staleTemporaryMs = 60 * 60_000;
const temporaryFile = /\.[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.tmp$/;

function directories(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? [join(root, entry.name)] : [],
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function sweepOrphanOutputs(cutoff: number): AreaSweep {
  const known = new Set(
    (
      hostPorts()
        .database()
        .prepare('SELECT log_path FROM agent_tasks WHERE log_path IS NOT NULL')
        .all() as { log_path: string }[]
    ).map(({ log_path }) => resolve(log_path)),
  );
  const result = { removed: 0, bytes: 0, failed: 0 };
  for (const directory of directories(taskOutputDirectory('.')))
    for (const file of storedFiles(directory, () => true)) {
      if (file.modifiedAt >= cutoff || known.has(resolve(file.path))) continue;
      try {
        removeTaskOutput(file.path);
        result.removed++;
        result.bytes += file.bytes;
      } catch {
        result.failed++;
      }
    }
  return result;
}

function sweepTemporaryFiles(now: number): AreaSweep {
  const paths = diagnosticsPaths(hostPorts().paths.userData());
  const result = { removed: 0, bytes: 0, failed: 0 };
  for (const directory of [
    join(piAgentDir(), 'sessions'),
    paths.root,
    paths.crashes,
    paths.bundles,
    paths.backups,
  ])
    for (const file of storedFiles(directory, (name) => temporaryFile.test(name))) {
      if (now - file.modifiedAt < staleTemporaryMs) continue;
      try {
        rmSync(file.path, { force: true });
        result.removed++;
        result.bytes += file.bytes;
      } catch {
        result.failed++;
      }
    }
  return result;
}

export const retentionAreas: readonly RetentionArea[] = [
  {
    area: 'agent_tasks',
    sweep: ({ taskDays }, now) => ({ removed: pruneTaskHistory(now, taskDays * dayMs) }),
  },
  {
    area: 'task_output',
    sweep: ({ taskDays }, now) => sweepOrphanOutputs(now - taskDays * dayMs),
  },
  {
    area: 'session_backups',
    sweep: ({ artifactDays }, now) => ({ removed: sweepSessionBackups(now, artifactDays) }),
  },
  {
    area: 'diagnostic_bundles',
    sweep: ({ artifactDays }, now) => sweepBundles(now, artifactDays),
  },
  { area: 'temporary_files', sweep: (_policy, now) => sweepTemporaryFiles(now) },
];

export interface AreaUsage {
  area: string;
  files: number;
  bytes: number;
}

function usage(area: string, root: string, budget = 20_000): AreaUsage {
  const result = { area, files: 0, bytes: 0 };
  const pending = [root];
  while (pending.length && result.files < budget) {
    const directory = pending.pop()!;
    for (const file of storedFiles(directory, () => true)) {
      result.files++;
      result.bytes += file.bytes;
    }
    pending.push(...directories(directory));
  }
  return result;
}

export function diagnosticUsage(): AreaUsage[] {
  const userData = hostPorts().paths.userData();
  const paths = diagnosticsPaths(userData);
  const database = ['nisyro.db', 'nisyro.db-wal', 'nisyro.db-shm'].flatMap(
    (name) => lstatSync(join(userData, name), { throwIfNoEntry: false })?.size ?? [],
  );
  return [
    {
      area: 'database',
      files: database.length,
      bytes: database.reduce((sum, bytes) => sum + bytes, 0),
    },
    usage('sessions', join(piAgentDir(), 'sessions')),
    usage('task_output', taskOutputDirectory('.')),
    usage('log', paths.log),
    usage('crash_records', paths.crashes),
    usage('session_backups', paths.backups),
    usage('diagnostic_bundles', paths.bundles),
  ];
}
