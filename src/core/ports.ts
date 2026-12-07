import type { Contract, EventPayload } from './protocol/contract';
import { waitForUser } from './agent/timeout';
import type { RemoteTarget } from './remote/transport';
import type { SandboxMode } from './agent/sandbox/mode';

export type ClientHandle = object;

export interface HostPorts {
  paths: Paths;
  secrets: SecretStore;
  notifier: Notifier;
  broadcaster: ClientBroadcaster;
  imageCodec: ImageCodec;
  desktop: Desktop;
  network: Network;
  database(): SqlDatabase;
  workspaceClient(): ClientHandle | null;
  projects: Projects;
}

export interface Paths {
  userData(): string;
  home(): string;
  documents(): string;
  temp(): string;
  storage(): string;
  setStorage(path: string): void;
  applicationCode?(): string;
  bundled(name: BundledResource): string;
  bash(): string;
}

export type BundledResource = 'delion-helper' | 'remote-rg' | 'openssh' | 'scopedfs';

export interface SqlStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  exec(sql: string): unknown;
  transaction<Args extends unknown[], Result>(
    fn: (...args: Args) => Result,
  ): (...args: Args) => Result;
}

export interface Schema {
  tables: string[];
  migrations?: Record<string, (db: SqlDatabase) => void>;
}

export interface RemoteProject {
  id: string;
  path: string;
  remoteId: string;
  label: string;
  target: RemoteTarget;
}

export interface Projects {
  find(id: string): { name: string; path: string | null } | null;
  local(): { id: string; name: string; path: string }[];
  remoteOf(id: string): RemoteProject | null;
}

export interface Network {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export type SecretNamespace = string;

export interface SecretStore {
  write(namespace: SecretNamespace, plaintext: string): void;
  read(namespace: SecretNamespace): string | null;
  remove(namespace: SecretNamespace): void;
}

export interface Notifier {
  notifyRunFinished(sessionId: string, status: 'completed' | 'failed'): void;
  notifyAwaitingAnswer(sessionId: string): void;
  show(title: string, body: string, onClick?: () => void): void;
}

export interface ClientBroadcaster {
  subscribe(client: ClientHandle): void;
  send(channel: string, ...args: unknown[]): void;
}

export interface ImageCodec {
  preview(source: string | Buffer): { url: string; width: number; height: number } | null;
}

export interface SavePathOptions {
  title: string;
  defaultPath: string;
  extension: string;
}

export interface ApprovalGrant {
  keys: string[];
  label: string;
  directory?: { key: string; label: string };
}

export type Approval =
  | { approved: true }
  | { approved: false; reason?: 'rejected' | 'cancelled' | 'unavailable'; note?: string };

export type ApprovalErrorCode = 'APPROVAL_REJECTED' | 'APPROVAL_CANCELLED' | 'APPROVAL_UNAVAILABLE';

export function approvalErrorCode(approval: Approval | undefined): ApprovalErrorCode {
  if (!approval) return 'APPROVAL_UNAVAILABLE';
  if (approval.approved) return 'APPROVAL_REJECTED';
  if (approval.reason === 'cancelled') return 'APPROVAL_CANCELLED';
  if (approval.reason === 'unavailable') return 'APPROVAL_UNAVAILABLE';
  return 'APPROVAL_REJECTED';
}

export type ApprovalRequest = { session: string; signal: AbortSignal } & (
  | { kind: 'full' }
  | { kind: 'plan'; plan: string }
  | {
      kind: 'tool';
      title: string;
      fields: { label: string; value: string }[];
      grant?: ApprovalGrant;
    }
  | {
      kind: 'command';
      command: string;
      sandbox: SandboxMode;
      escalation?: { mode: SandboxMode; justification: string };
    }
  | {
      kind: 'file';
      action: 'write' | 'edit' | 'mkdir' | 'delete';
      path: string;
      oldText?: string;
      content?: string;
      grant?: ApprovalGrant;
    }
);

export interface Desktop {
  approve?(request: ApprovalRequest): Promise<Approval>;
  pickFiles(owner: ClientHandle): Promise<string[]>;
  pickSavePath(owner: ClientHandle | null, options: SavePathOptions): Promise<string | null>;
  reveal(path: string): void;
  open(path: string): Promise<void>;
  trash(path: string): Promise<void>;
  sendToWindows(channel: string): void;
}

export class CredentialDecryptionError extends Error {
  constructor(namespace: SecretNamespace, cause: unknown) {
    super(
      `本机无法解密${secretLabels.get(namespace) ?? '已保存的凭据'}，请在设置中重新配置。原加密文件仍保留，重新保存时会自动备份。`,
      { cause },
    );
    this.name = 'CredentialDecryptionError';
  }
}

const secretLabels = new Map<SecretNamespace, string>([
  ['llm-providers', '模型服务配置'],
  ['mcp-servers', 'MCP 服务器配置'],
]);

export function registerSecretLabel(namespace: SecretNamespace, label: string): void {
  secretLabels.set(namespace, label);
}

let ports: HostPorts | null = null;

export function provideHostPorts(implementation: HostPorts): void {
  const desktop = implementation.desktop;
  const approve = desktop.approve?.bind(desktop);
  ports = {
    ...implementation,
    desktop: {
      ...desktop,
      ...(approve && {
        approve: (request: ApprovalRequest) => waitForUser(() => approve(request)),
      }),
      pickFiles: (owner) => waitForUser(() => desktop.pickFiles(owner)),
      pickSavePath: (owner, options) => waitForUser(() => desktop.pickSavePath(owner, options)),
    },
  };
}

export function hostPorts(): HostPorts {
  if (!ports) throw new Error('宿主端口尚未注入');
  return ports;
}

export function emit<C extends Contract, K extends keyof C['events'] & string>(
  contract: C,
  name: K,
  payload: EventPayload<C, K>,
): void {
  hostPorts().broadcaster.send(`${contract.namespace}:${name}`, payload);
}
