import {
  workbenchLayoutSchema,
  workbenchOwnerSchema,
  type WorkbenchLayout,
} from '../../core/protocol/workbench';
import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';

export * from './note-files';
export { parseRemoteNodeId } from '../../core/protocol/remote';

export const workspaceEntryIdSchema = z
  .string()
  .min(1)
  .max(32_767)
  .refine(
    (value) =>
      z.uuid().safeParse(value).success || /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/i.test(value),
    { message: 'workspace.please_select_a_workspace' },
  );

export const resourceRefSchema = z
  .object({ type: z.literal('workspace'), id: workspaceEntryIdSchema })
  .strict();

export type ResourceRef = z.infer<typeof resourceRefSchema>;

export type { DocumentContent, OfficeExportInfo } from '../../core/protocol/files';

export interface WorkspaceEntryUpdate {
  id: string;
  fromPath?: string;
  toPath?: string;
}

export function relocateWorkspacePath(path: string, from: string, to: string): string {
  if (path === from) return to;
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(from);
  if (path.startsWith(`${from}/`) || (windows && path.startsWith(`${from}\\`)))
    return `${to}${path.slice(from.length)}`;
  return path;
}

export function isChatUploadPath(directory: string, path: string): boolean {
  if (!directory) return false;
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(directory);
  const comparable = (value: string) =>
    windows ? value.replaceAll('\\', '/').toLowerCase() : value;
  const root = `${comparable(directory).replace(/\/+$/, '')}/chat-sessions/`;
  const target = comparable(path);
  if (!target.startsWith(root)) return false;
  const [sessionId, folder, file] = target.slice(root.length).split('/');
  return Boolean(sessionId && folder === 'uploads' && file);
}

export interface WorkspaceEntry {
  gitIgnored?: boolean;
  id: string;
  parentId: string | null;
  name: string;
  kind: 'folder' | 'project' | 'file';
  path?: string;
  remoteId?: string | null;
  updatedAt: string;
}

export { hiddenWorkspaceNames } from '../../core/protocol/files';

export interface WorkspaceState {
  entries: WorkspaceEntry[];
  directory: string;
}

export interface WorkspaceCreateInput {
  parentId: string | null;
  name: string;
  kind: 'folder' | 'project' | 'file';
  text?: string;
}

const entryId = workspaceEntryIdSchema;
const projectId = workspaceEntryIdSchema;
const projectOpenTarget = z.enum(['vscode', 'explorer', 'github-desktop', 'git-bash']);
export type ProjectOpenTarget = z.infer<typeof projectOpenTarget>;
const projectBranchKind = z.enum(['local', 'remote']);
export type ProjectBranchKind = z.infer<typeof projectBranchKind>;
const localPaths = z.array(z.string().min(1).max(32_767)).max(100);
const entries = z.custom<WorkspaceEntry[]>();

export const workspaceContract = defineContract(
  'workspace',
  {
    state: { input: z.undefined(), output: z.custom<WorkspaceState>() },
    listLocalDirectory: { input: entryId.nullable(), output: entries },
    searchLocal: {
      input: z.object({ rootId: entryId.nullable(), query: z.string().max(200) }),
      output: entries,
    },
    localReferenceFiles: { input: entryId, output: entries },
    localAncestors: { input: entryId, output: entries },
    create: { input: z.custom<WorkspaceCreateInput>(), output: z.custom<WorkspaceEntry>() },
    update: {
      input: z.object({
        id: entryId,
        patch: z.custom<{ name?: string; parentId?: string | null; kind?: 'folder' | 'project' }>(),
      }),
      output: z.custom<WorkspaceEntryUpdate>(),
    },
    remove: { input: entryId, output: z.void() },
    openProjectDirectory: {
      input: z.object({ id: projectId, target: projectOpenTarget }),
      output: z.void(),
    },
    projectBranch: { input: projectId, output: z.string().nullable() },
    projectBranches: {
      input: projectId,
      output: z.object({ local: z.array(z.string()), remote: z.array(z.string()) }),
    },
    switchProjectBranch: {
      input: z.object({
        id: projectId,
        kind: projectBranchKind,
        branch: z
          .string()
          .min(1)
          .max(255)
          .refine((value) => !value.startsWith('-'), {
            message: 'workspace.branch_name_cannot_start',
          }),
      }),
      output: z.void(),
    },
    importFiles: { input: entryId.nullable(), output: z.void() },
    copyFolder: {
      input: z.object({ id: entryId, parentId: entryId.nullable() }),
      output: z.void(),
    },
    importDroppedFiles: {
      input: z.object({ parentId: entryId.nullable(), paths: localPaths.min(1) }),
      output: z.void(),
    },
    importProjectFolder: { input: z.undefined(), output: z.custom<WorkspaceEntry | null>() },
    openLocal: { input: entryId, output: z.void() },
    openFile: { input: entryId, output: z.void() },
    downloadFile: { input: entryId, output: z.custom<string | null>() },
    downloadFiles: { input: z.array(entryId).min(1).max(1000), output: z.custom<string | null>() },
    chooseDirectory: { input: z.undefined(), output: z.string() },
    layout: { input: workbenchOwnerSchema, output: z.custom<WorkbenchLayout | null>() },
    saveLayout: {
      input: z.object({ owner: workbenchOwnerSchema, layout: workbenchLayoutSchema }),
      output: z.void(),
    },
  },
  {
    changed: z.custom<string[]>(),
    fileContentsChanged: z.array(z.string()),
  },
);

declare module '../../app/module' {
  interface NavTargets {
    projects: { entryId: string };
  }
}
