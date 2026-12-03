import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { remoteBackend } from '../remote/operations';
import type { RemoteTarget } from '../remote/transport';
import { loadPi } from './pi';
import { fullFileTools } from './sandbox/full-files';

export async function remoteTools(cwd: string, target: RemoteTarget): Promise<ToolDefinition[]> {
  const pi = await loadPi();
  return [
    ...(await fullFileTools(cwd, target)),
    pi.createBashToolDefinition(cwd, { operations: remoteBackend(target).bash }) as ToolDefinition,
  ];
}
