import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AreaSweep } from '../../data/diagnostics/retention';
import { diagnosticsPaths, storedFiles } from '../../data/diagnostics/paths';
import { hostPorts } from '../../ports';
import { bundleNameSchema, type DiagnosticBundle } from '../../protocol/diagnostics';

const maxBundles = 5;
const dayMs = 24 * 60 * 60_000;

export const bundleDirectory = () => diagnosticsPaths(hostPorts().paths.userData()).bundles;

const bundleFiles = () =>
  storedFiles(bundleDirectory(), (name) => bundleNameSchema.safeParse(name).success);

export function bundleName(now: number): string {
  const stamp = new Date(now).toISOString().replace(/\D/g, '');
  return `nisyro-diagnostics-${stamp.slice(0, 8)}-${stamp.slice(8, 14)}-${randomUUID().slice(0, 4)}.zip`;
}

export function listBundles(): DiagnosticBundle[] {
  return bundleFiles()
    .map(({ name, bytes, modifiedAt }) => ({ name, bytes, createdAt: modifiedAt }))
    .sort((left, right) => right.createdAt - left.createdAt);
}

export function bundlePath(name: string): string {
  const file = bundleFiles().find((item) => item.name === name);
  if (!file) throw new Error('Diagnostic bundle not found.');
  return file.path;
}

export function deleteBundle(name: string): void {
  rmSync(join(bundleDirectory(), bundleNameSchema.parse(name)), { force: true });
}

export function sweepBundles(now: number, days: number, keep = maxBundles): AreaSweep {
  const result = { removed: 0, bytes: 0, failed: 0 };
  const files = bundleFiles().sort((left, right) => right.modifiedAt - left.modifiedAt);
  for (const [index, file] of files.entries()) {
    if (index < keep && now - file.modifiedAt <= days * dayMs) continue;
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
