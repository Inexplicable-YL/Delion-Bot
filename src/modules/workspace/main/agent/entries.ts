import { t as i18nT } from '../../../../core/protocol/i18n';
import { z } from 'zod';
import { createWorkspaceEntry, removeWorkspaceEntry, updateWorkspaceEntry } from '../entries';
import { workspaceEntries } from '../local-tree';
import { workspaceEntryIdSchema } from '../../contract';
import { name, tool, toolError } from '../../../../core/capabilities/domain-tools';
import { assertSessionPathAccess } from '../../../../core/agent/sandbox/scoped-files';
import { containerPath } from '../storage';
import { entry, entryLocalPath } from '../entry';

export const createEntryTool = tool(
  'write',
  'Create a local project, folder, or file. Use null for parentId to create it at the workspace root. File names are used as given, so include .md for notes. Use text to supply initial content. For files and folders, name may include a subpath such as notes/week1.md. Missing parent folders are created. A name conflict returns an error without overwriting or renaming anything.',
  z
    .object({
      parentId: workspaceEntryIdSchema.nullable(),
      kind: z.enum(['project', 'folder', 'file']),
      name,
      text: z.string().max(2_000_000).optional(),
    })
    .strict(),
  async (input, sessionId) => {
    if (sessionId) await assertSessionPathAccess(sessionId, containerPath(input.parentId), 'write');
    const entry = createWorkspaceEntry(input);
    return { ref: { type: 'workspace', id: entry.id }, entry };
  },
);

export const updateEntryTool = tool(
  'write',
  'Rename or move a local workspace entry, or change its type between folder and project in place. Type conversion preserves the directory and its children. Returns the updated entry and path mappings.',
  z
    .object({
      id: workspaceEntryIdSchema,
      name: name.optional(),
      parentId: workspaceEntryIdSchema.nullable().optional(),
      kind: z.enum(['folder', 'project']).optional(),
    })
    .strict(),
  async ({ id, ...changes }, sessionId) => {
    if (sessionId) {
      const current = entry(id);
      if (!current.remoteId)
        await assertSessionPathAccess(sessionId, entryLocalPath(current), 'write');
      if (changes.parentId !== undefined)
        await assertSessionPathAccess(sessionId, containerPath(changes.parentId), 'write');
    }
    const update = updateWorkspaceEntry(id, changes);
    return {
      ref: { type: 'workspace', id: update.id },
      ...(update.fromPath ? { fromPath: update.fromPath, toPath: update.toPath } : {}),
      entry: (await workspaceEntries()).find((e) => e.id === update.id),
    };
  },
);

export const removeEntryTool = tool(
  'write',
  'Remove a local workspace entry. Ordinary files and folders go to the system trash. Removing a project deletes all its sessions, including archived ones, and preserves its directory and files.',
  z.object({ id: workspaceEntryIdSchema }).strict(),
  async ({ id }, sessionId) => {
    try {
      if (sessionId) {
        const current = entry(id);
        if (!current.remoteId)
          await assertSessionPathAccess(sessionId, entryLocalPath(current), 'write');
      }
      await removeWorkspaceEntry(id);
    } catch (error) {
      if (error instanceof Error && error.message.includes(i18nT('workspace.does_not_exist')))
        throw toolError('NOT_FOUND', 'The workspace entry does not exist or was already removed.');
      throw error;
    }
    return { removed: true, ref: { type: 'workspace', id } };
  },
);
