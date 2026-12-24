import { t as i18nT } from './protocol/i18n';
import { recordApproval } from './agent/tools/tool-audit';
import { addAbortListener } from 'node:events';
import type { Contract, EventPayload } from './protocol/contract';
import { waitForUser } from './agent/tools/timeout';
import type { RemoteTarget } from './remote/transport';
import type { SandboxMode } from './agent/sandbox/mode';
import { protectSecrets } from './data/diagnostics/redact';

export type ClientHandle = object;

export interface TextCounter {
  encoding: string;
  count(text: string): number;
}

export interface HostPorts {
  tokenizer: {
    prepare(modelId: string): Promise<void>;
    counter(modelId?: string): TextCounter | undefined;
  };
  paths: Paths;
  scriptImports(source: string): Promise<string[]>;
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
  quickjsWorker(): string;
  bundled(name: BundledResource): string;
  bash(): string;
}

export type BundledResource = 'nisyro-helper' | 'remote-rg' | 'openssh' | 'scopedfs';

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
  isOnline?(): boolean;
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export type SecretNamespace = string;

export interface SecretStore {
  write(namespace: SecretNamespace, plaintext: string): Promise<void>;
  read(namespace: SecretNamespace): string | null;
  remove(namespace: SecretNamespace): Promise<void>;
}

export interface Notifier {
  notifyRunFinished(
    sessionId: string,
    status: 'completed' | 'failed',
    source?: 'goal' | 'background' | 'schedule',
    detail?: string,
  ): void;
  notifyAwaitingAnswer(sessionId: string): void;
  notifyScheduleFailed(taskId: string, title: string, error: string): void;
  show(title: string, body: string, onClick?: () => void): void;
}

export interface ClientBroadcaster {
  viewedSessions?: ReadonlySet<string>;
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
  componentKeys?: string[];
  label: string;
  directory?: { key: string; label: string };
}

export interface ApprovalDenial {
  approved: false;
  reason: 'rejected' | 'cancelled' | 'unavailable';
  note?: string;
}

export type Approval = { approved: true } | ApprovalDenial;

export type ApprovalErrorCode = 'APPROVAL_REJECTED' | 'APPROVAL_CANCELLED' | 'APPROVAL_UNAVAILABLE';

export function approvalErrorCode(approval: ApprovalDenial): ApprovalErrorCode {
  if (approval.reason === 'cancelled') return 'APPROVAL_CANCELLED';
  if (approval.reason === 'unavailable') return 'APPROVAL_UNAVAILABLE';
  return 'APPROVAL_REJECTED';
}

export type ApprovalRequest = { session: string; signal: AbortSignal } & (
  | { kind: 'full' }
  | { kind: 'plan'; plan: string }
  | {
      kind: 'tool';
      reason?: string;
      title: string;
      fields: { label: string; value: string }[];
      grant?: ApprovalGrant;
    }
  | {
      kind: 'command';
      projectScript?: string;
      shell: string;
      background: boolean;
      reason?: string;
      grant?: ApprovalGrant;
      command: string;
      cwd: string;
      remote?: Pick<RemoteTarget, 'host' | 'port'>;
      sandbox: SandboxMode;
      escalation?: { mode: SandboxMode; justification: string };
    }
  | {
      kind: 'file';
      reason?: string;
      action: 'write' | 'edit' | 'mkdir' | 'delete';
      path: string;
      oldText?: string;
      content?: string;
      grant?: ApprovalGrant;
    }
);

export interface Desktop {
  approve?(request: ApprovalRequest): Promise<Approval>;
  pickFiles(owner: ClientHandle, kind?: 'directory'): Promise<string[]>;
  pickSavePath(owner: ClientHandle | null, options: SavePathOptions): Promise<string | null>;
  reveal(path: string): void;
  open(path: string): Promise<void>;
  trash(path: string): Promise<void>;
  sendToWindows(channel: string): void;
}

export class CredentialDecryptionError extends Error {
  constructor(namespace: SecretNamespace, cause: unknown) {
    super(
      i18nT('core.this_machine_cannot_decrypt', {
        value0: i18nT(secretLabels.get(namespace) ?? 'core.saved_credentials'),
      }),
      { cause },
    );
    this.name = 'CredentialDecryptionError';
  }
}

const secretLabels = new Map<SecretNamespace, string>([
  ['llm-providers', 'core.model_service_configuration'],
  ['mcp-servers', 'core.mcp_server_configuration'],
]);

export function registerSecretLabel(namespace: SecretNamespace, label: string): void {
  secretLabels.set(namespace, label);
}

type ConnectedHost = Omit<HostPorts, 'desktop'> & { desktop: Omit<Desktop, 'approve'> };

let ports: { host: ConnectedHost; approve: Desktop['approve'] } | null = null;

export function provideHostPorts(implementation: HostPorts): void {
  const { desktop, secrets } = implementation;
  const { approve, ...desktopActions } = desktop;
  ports = {
    approve: approve?.bind(desktop),
    host: {
      ...implementation,
      secrets: {
        ...secrets,
        write: (namespace, plaintext) => {
          protectSecrets(plaintext);
          return secrets.write(namespace, plaintext);
        },
        read: (namespace) => {
          const plaintext = secrets.read(namespace);
          if (plaintext) protectSecrets(plaintext);
          return plaintext;
        },
      },
      desktop: {
        ...desktopActions,
        pickFiles: (owner, kind) => waitForUser(() => desktop.pickFiles(owner, kind)),
        pickSavePath: (owner, options) => waitForUser(() => desktop.pickSavePath(owner, options)),
      },
    },
  };
}

export function hostPorts(): ConnectedHost {
  if (!ports) throw new Error(i18nT('core.the_host_port_has'));
  return ports.host;
}

export async function requestApproval(request: ApprovalRequest): Promise<Approval> {
  const { signal } = request;
  const cancelled = { approved: false, reason: 'cancelled' } as const;
  const unavailable = { approved: false, reason: 'unavailable' } as const;
  if (signal.aborted) return recordApproval(cancelled);
  const approve = ports?.approve;
  if (!approve) return recordApproval(unavailable);

  return waitForUser(
    () =>
      new Promise<Approval>((settle) => {
        const listener = addAbortListener(signal, () => settle(cancelled));
        const answer = async (): Promise<Approval> => {
          try {
            const result = await approve(request);
            if (result?.approved === true) return { approved: true };
            if (result?.approved === false) {
              switch (result.reason) {
                case 'rejected':
                case 'cancelled':
                case 'unavailable':
                  return result;
              }
            }
          } catch (error) {
            if (!signal.aborted) console.error(i18nT('core.approval_request_failed'), error);
          }
          return unavailable;
        };
        void answer().then((result) => {
          listener[Symbol.dispose]();
          settle(signal.aborted ? cancelled : result);
        });
      }),
  ).then(recordApproval);
}

export function emit<C extends Contract, K extends keyof C['events'] & string>(
  contract: C,
  name: K,
  payload: EventPayload<C, K>,
): void {
  hostPorts().broadcaster.send(`${contract.namespace}:${name}`, payload);
}
