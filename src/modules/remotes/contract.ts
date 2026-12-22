import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';
import type { DocumentContent } from '../../core/protocol/files';
import type {
  RemoteChannelState,
  RemoteDirectoryEntry,
  RemotePortsState,
  RemoteProject,
  RemoteSetupProgress,
  RemoteTask,
} from '../../core/protocol/remote';

export type {
  RemoteChannelState,
  RemoteChannelStatus,
  RemoteDirectoryEntry,
  RemotePortEntry,
  RemotePortsState,
  RemotePortTunnel,
  RemoteSetupProgress,
  RemoteSetupStep,
  RemoteTask,
} from '../../core/protocol/remote';
export { parseRemoteNodeId, remoteNodeId } from '../../core/protocol/remote';

export interface RemoteConnection {
  id: string;
  label: string;
  host: string;
  port: number | null;
  keyPath: string | null;
  rememberPassword?: boolean;
  passwordAvailable?: boolean;
  createdAt: string;
}

export interface RemoteDraft {
  remoteId?: string;
  label?: string;
  host: string;
  port?: number | null;
  keyPath?: string | null;
}

export interface SshConfigHost {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: number | null;
}

export interface RemoteProbe {
  ok: boolean;
  message: string;
}

export interface RemotePrepare {
  ok: boolean;
  message: string;
  home: string | null;
}

export function withinRemotePath(root: string, path: string): boolean {
  return path === root || path.startsWith(root === '/' ? '/' : `${root}/`);
}

export function remoteAssetUrl(
  projectId: string,
  root: string,
  fromPath: string,
  src: string,
): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//') || src.startsWith('#')) return src;
  const segments = fromPath.slice(0, fromPath.lastIndexOf('/')).split('/');
  for (const part of src.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  const target = segments.join('/') || '/';
  if (!withinRemotePath(root, target)) return src;
  return `nisyro-resource://remote-raw/${encodeURIComponent(projectId)}?path=${encodeURIComponent(target)}`;
}

export interface RemoteBrowseResult {
  path: string;
  parent: string | null;
  directories: RemoteDirectoryEntry[];
}

const hostPattern = /^[A-Za-z0-9._@:[\]-]+$/;

export const remoteDraftSchema = z.object({
  remoteId: z.string().uuid().optional(),
  label: z.string().trim().max(80).optional(),
  host: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((value) => hostPattern.test(value) && !value.startsWith('-'), {
      message: 'remotes.the_destination_can_only',
    }),
  port: z.number().int().min(1).max(65535).nullable().optional(),
  keyPath: z.string().trim().max(4096).nullable().optional(),
});

const draft = remoteDraftSchema;
const remoteId = z.string().uuid();
const directory = z.string().min(1).max(4096).startsWith('/');
const projectId = z.string().uuid();
const remotePath = z.string().min(1).max(4096);
const localPaths = z.array(z.string().min(1).max(32_767)).max(100);
const port = z.number().int().min(1).max(65535);

export const remoteSaveSchema = remoteDraftSchema
  .omit({ remoteId: true })
  .extend({
    id: remoteId.nullable().optional(),
    rememberPassword: z.boolean().optional(),
    password: z
      .string()
      .min(1)
      .regex(/^[^\r\n\0]+$/)
      .optional(),
  })
  .refine(
    (input) =>
      input.rememberPassword === undefined
        ? input.password === undefined
        : !input.keyPath && /^[^@]+@[^@]+$/.test(input.host),
    'remotes.invalid_authentication',
  );

export type RemoteSave = z.infer<typeof remoteSaveSchema>;

export const remotesContract = defineContract(
  'remotes',
  {
    list: { input: z.undefined(), output: z.custom<RemoteConnection[]>() },
    save: {
      input: remoteSaveSchema,
      output: z.custom<RemoteConnection>(),
    },
    remove: { input: remoteId, output: z.void() },
    probe: { input: draft, output: z.custom<RemoteProbe>() },
    browse: {
      input: z.object({ draft, path: directory }),
      output: z.custom<RemoteBrowseResult>(),
    },
    mkdir: {
      input: z.object({
        draft,
        parent: directory,
        name: z
          .string()
          .trim()
          .min(1)
          .max(255)
          .refine(
            (value) => !/[/\0]/.test(value) && value !== '.' && value !== '..',
            'remotes.the_folder_name_is',
          ),
      }),
      output: z.string(),
    },
    pickKey: { input: z.undefined(), output: z.custom<string | null>() },
    configHosts: { input: z.undefined(), output: z.custom<SshConfigHost[]>() },
    prepare: { input: draft, output: z.custom<RemotePrepare>() },
    helperStates: { input: z.undefined(), output: z.custom<RemoteChannelState[]>() },
    tasks: { input: remoteId, output: z.custom<RemoteTask[]>() },
    cancelTask: {
      input: z.object({ remoteId, taskId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }),
      output: z.void(),
    },
    disconnect: { input: remoteId, output: z.void() },
    retry: { input: remoteId, output: z.custom<RemoteChannelState>() },
    importProject: {
      input: z.object({ remoteId: z.string(), path: z.string(), name: z.string().optional() }),
      output: z.custom<RemoteProject>(),
    },
    listDirectory: {
      input: z.object({ projectId, path: remotePath }),
      output: z.custom<RemoteDirectoryEntry[]>(),
    },
    readDocument: {
      input: z.object({ projectId, path: remotePath }),
      output: z.custom<DocumentContent>(),
    },
    saveDocument: {
      input: z.object({
        projectId,
        path: remotePath,
        text: z.string().max(2_000_000),
        revision: z.string().length(64),
      }),
      output: z.string(),
    },
    downloadFile: {
      input: z.object({ projectId, path: remotePath }),
      output: z.custom<string | null>(),
    },
    openFile: { input: z.object({ projectId, path: remotePath }), output: z.void() },
    uploadFiles: {
      input: z.object({ projectId, directory: remotePath, paths: localPaths.nullable() }),
      output: z.custom<string[]>(),
    },
    ports: { input: projectId, output: z.custom<RemotePortsState>() },
    openPort: {
      input: z.object({ projectId, port }),
      output: z.custom<{ localPort: number }>(),
    },
    closePort: { input: z.object({ projectId, port }), output: z.void() },
    watchDirectories: {
      input: z.object({ projectId, paths: z.array(remotePath).max(4096) }),
      output: z.custom<{ watching: number }>(),
    },
    references: { input: projectId, output: z.custom<{ key: string; title: string }[]>() },
  },
  {
    setupProgress: z.custom<RemoteSetupProgress>(),
    helperState: z.custom<RemoteChannelState[]>(),
    changed: z.string(),
  },
);
