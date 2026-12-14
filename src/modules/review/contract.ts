import { z } from 'zod';
import type { FileChangeDetail } from '../../core/protocol/agent';
import type { UncommittedChanges } from '../../core/protocol/changes';
import { defineContract } from '../../core/protocol/contract';

const projectId = z.uuid();
const sessionId = z.uuid();
const filePath = z.string().min(1).max(32_767);
const turnRef = z.object({ sessionId, turnId: z.uuid() });
const fileVersionId = z.string().regex(/^[0-9a-f]{40}$/);
const sharedFileVersion = z.object({
  sessionId,
  path: filePath.regex(/^share\//),
  eventId: fileVersionId,
});

const fileTimelineEntry = z.object({
  fromEventId: fileVersionId,
  toEventId: fileVersionId,
  at: z.string(),
  name: z.string().optional(),
  exists: z.boolean(),
  restorable: z.boolean(),
  status: z.enum(['added', 'modified', 'deleted']),
  source: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('user'),
      operation: z.enum(['workspace', 'rename', 'move', 'undo-redo']).optional(),
    }),
    z.object({ kind: z.literal('revert') }),
    z.object({ kind: z.literal('restore') }),
    z.object({ kind: z.literal('agent'), sessionId, title: z.string().nullable() }),
    z.object({ kind: z.literal('branch'), sessionId, title: z.string().nullable() }),
  ]),
});

const fileTimeline = z.object({
  sessionId,
  path: filePath,
  entries: z.array(fileTimelineEntry),
});

const gitHash = z.string().regex(/^[0-9a-f]{40,64}$/);
const gitFile = z.object({
  path: filePath,
  oldPath: filePath.optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
});
const gitCommit = z.object({
  hash: gitHash,
  parents: z.array(gitHash),
  author: z.string(),
  email: z.string(),
  at: z.string(),
  message: z.string(),
  file: gitFile.optional(),
});
const projectTimeline = z.object({
  projectId,
  path: filePath.nullable(),
  git: z
    .object({ commits: z.array(gitCommit), hasMore: z.boolean(), prefix: z.string() })
    .nullable(),
  local: z.array(fileTimelineEntry),
});
const projectFile = z.object({ projectId, path: filePath });
const projectFileVersion = projectFile.extend({ eventId: fileVersionId });
const projectVersionRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), eventId: fileVersionId }),
  z.object({ kind: z.literal('git'), hash: gitHash }),
]);
const projectCommit = z.object({ projectId, hash: gitHash });

export type ProjectVersionRef = z.infer<typeof projectVersionRef>;

const procedures = {
  readUncommittedChanges: { input: projectId, output: z.custom<UncommittedChanges>() },
  readUncommittedFileChange: {
    input: z.object({ projectId, path: filePath }),
    output: z.custom<FileChangeDetail>(),
  },
  fileTimeline: { input: z.object({ path: filePath }), output: fileTimeline.nullable() },
  fileTimelineFiles: {
    input: z.undefined(),
    output: z.array(
      z.object({
        path: filePath.regex(/^share\//),
        file: filePath,
        title: z.string(),
        deleted: z.boolean(),
      }),
    ),
  },
  editFileTimeline: {
    input: sharedFileVersion.extend({ name: z.string().trim().min(1).max(120).nullable() }),
    output: z.void(),
  },
  restoreFileVersion: { input: sharedFileVersion, output: z.void() },
  turnRevertState: { input: turnRef, output: z.enum(['unsupported', 'available', 'reverted']) },
  revertTurn: { input: turnRef, output: z.void() },
  projectGraph: {
    input: z.object({
      projectId,
      limit: z.number().int().min(1).max(10_000),
      allBranches: z.boolean(),
    }),
    output: z.object({
      head: gitHash.nullable(),
      branch: z.string().nullable(),
      defaultBranch: z.string(),
      remoteNames: z.array(z.string()),
      upstream: z
        .object({
          remote: z.string(),
          branch: z.string(),
          ahead: z.number(),
          behind: z.number(),
          gone: z.boolean(),
        })
        .nullable(),
      commits: z.array(
        gitCommit.extend({
          current: z.boolean(),
          branches: z.array(z.string()),
          remotes: z.array(z.string()),
          tags: z.array(z.string()),
        }),
      ),
      hasMore: z.boolean(),
    }),
  },
  syncGitBranch: {
    input: z.object({
      projectId,
      action: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('fetch') }),
        z.object({
          kind: z.enum(['pull', 'push', 'publish']),
          branch: z.string(),
          remote: z.string(),
          target: z.string(),
        }),
      ]),
    }),
    output: z.void(),
  },
  projectTimeline: {
    input: z.object({
      projectId,
      path: filePath.nullable(),
      limit: z.number().int().min(1).max(10_000),
    }),
    output: projectTimeline,
  },
  readProjectFileVersion: {
    input: projectFile.extend({ fromEventId: fileVersionId, toEventId: fileVersionId }),
    output: z.custom<FileChangeDetail>(),
  },
  readProjectFileSnapshot: {
    input: projectFileVersion,
    output: z.object({ bytes: z.instanceof(Uint8Array).nullable(), exists: z.boolean() }),
  },
  compareProjectFileVersions: {
    input: projectFile.extend({ from: projectVersionRef, to: projectVersionRef.nullable() }),
    output: z.custom<FileChangeDetail>(),
  },
  restoreProjectFileVersion: { input: projectFileVersion, output: z.void() },
  editProjectFileTimeline: {
    input: projectFileVersion.extend({ name: z.string().trim().min(1).max(120).nullable() }),
    output: z.void(),
  },
  applyCommitAction: {
    input: projectCommit.extend({
      action: z.discriminatedUnion('kind', [
        z.object({
          kind: z.enum(['checkout', 'track', 'branch', 'delete', 'tag']),
          name: z.string().min(1),
        }),
        z.object({ kind: z.literal('detach') }),
        z.object({ kind: z.literal('pick'), mainline: z.number().int().positive().optional() }),
      ]),
    }),
    output: z.void(),
  },
  comparisonBase: {
    input: projectCommit.extend({ ref: z.string().min(1), mergeBase: z.boolean() }),
    output: gitHash,
  },
  readProjectCommit: {
    input: projectCommit.extend({ base: gitHash.optional() }),
    output: z.object({
      commit: gitCommit,
      files: z.array(gitFile),
      stats: z.object({
        files: z.number().int(),
        insertions: z.number().int(),
        deletions: z.number().int(),
      }),
    }),
  },
  readProjectCommitFile: {
    input: projectCommit.extend({
      path: filePath,
      oldPath: filePath.optional(),
      base: gitHash.optional(),
    }),
    output: z.custom<FileChangeDetail>(),
  },
  projectCommitUrl: { input: projectCommit, output: z.string().nullable() },
  readFileSnapshot: {
    input: sharedFileVersion,
    output: z.object({ bytes: z.instanceof(Uint8Array).nullable(), exists: z.boolean() }),
  },
  compareFileVersions: {
    input: sharedFileVersion.extend({ toEventId: fileVersionId.nullable() }),
    output: z.custom<FileChangeDetail>(),
  },
  readFileVersion: {
    input: z.object({
      sessionId,
      fromEventId: fileVersionId,
      toEventId: fileVersionId,
      path: filePath,
    }),
    output: z.custom<FileChangeDetail>(),
  },
};

export const reviewContract = defineContract('review', procedures, {
  fileTimeline: z.undefined(),
  projectTimeline: z.undefined(),
});
