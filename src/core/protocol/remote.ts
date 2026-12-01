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
