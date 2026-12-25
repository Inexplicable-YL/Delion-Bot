import { copyFile } from 'node:fs/promises';
import { createBundle } from '../../../core/agent/diagnostics/bundle';
import {
  bundlePath,
  deleteBundle,
  listBundles,
} from '../../../core/agent/diagnostics/bundle-store';
import { selfCheck } from '../../../core/agent/diagnostics/self-check';
import { resetCounters } from '../../../core/data/diagnostics/health';
import { retentionPolicy, saveRetentionPolicy } from '../../../core/data/diagnostics/retention';
import { hostPorts } from '../../../core/ports';
import type { diagnosticsProcedures } from '../../../core/protocol/diagnostics';
import type { Handlers } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';
import type { settingsContract } from '../contract';

const database = () => hostPorts().database();

export const diagnosticsHandlers: Pick<
  Handlers<typeof settingsContract>,
  keyof typeof diagnosticsProcedures
> = {
  diagnosticsHealth: ({ deep }) => selfCheck({ deep }),
  resetDiagnosticCounters: () => resetCounters(database()),
  diagnosticsRetention: () => retentionPolicy(database()),
  setDiagnosticsRetention: (patch) => saveRetentionPolicy(database(), patch),
  diagnosticBundles: listBundles,
  createDiagnosticBundle: (request) => createBundle(request),
  revealDiagnosticBundle: (name) => hostPorts().desktop.reveal(bundlePath(name)),
  saveDiagnosticBundle: async (name) => {
    const source = bundlePath(name);
    const target = await hostPorts().desktop.pickSavePath(hostPorts().workspaceClient(), {
      title: t('settings.diagnostics_save_bundle'),
      defaultPath: name,
      extension: 'zip',
    });
    if (target) await copyFile(source, target);
    return target;
  },
  deleteDiagnosticBundle: deleteBundle,
};
