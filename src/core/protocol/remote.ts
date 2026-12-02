export type RemoteSetupStep =
  'probe' | 'upload' | 'verify' | 'start' | 'tunnel' | 'handshake' | 'ready';

export interface RemoteSetupProgress {
  step: RemoteSetupStep;
  detail?: string;
  ok?: boolean;
  bytes?: { sent: number; total: number };
}

export type RemoteChannelStatus = 'connecting' | 'ready' | 'reconnecting' | 'unavailable';

export interface RemoteChannelState {
  destination: string;
  state: RemoteChannelStatus;
  reason: string;
  since: number;
}

export interface RemoteTask {
  id: string;
  command: string;
  cwd: string;
  pid: number;
  state: 'running' | 'exited' | 'cancelled' | 'timeout';
  exitCode: number;
  signal?: string;
  startedAt: number;
  durationMs: number;
  output: number;
}

export interface RemotePortEntry {
  port: number;
  pid?: number;
  process?: string;
}

export interface RemotePortTunnel {
  remotePort: number;
  localPort: number;
}

export interface RemotePortsState {
  ports: RemotePortEntry[];
  tunnels: RemotePortTunnel[];
}

export interface RemoteDirectoryEntry {
  name: string;
  path: string;
  directory: boolean;
  size: number | null;
  modifiedAt: number | null;
}

export interface RemoteProject {
  id: string;
  name: string;
}

export interface RemoteProjectEntry {
  id: string;
  name: string;
  kind: string;
  path?: string;
  remoteId?: string | null;
}

const remoteNodeIdPattern =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\/.+)$/i;

export function remoteNodeId(projectId: string, path: string): string {
  return `${projectId}:${path}`;
}

export function parseRemoteNodeId(id: string): { projectId: string; path: string } | null {
  const [, projectId, path] = remoteNodeIdPattern.exec(id) ?? [];
  if (!projectId || !path) return null;
  return { projectId, path };
}
