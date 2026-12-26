import { z } from 'zod';
import type { ChatCommandView, ChatMediaView, ChatSessionSummary } from '../../core/protocol/agent';
import {
  agentContract,
  backgroundTaskViewSchema,
  chatMediaViewSchema,
  chatMessageSchema,
  taskStatusSchema,
} from '../../core/protocol/agent';
import { defineContract } from '../../core/protocol/contract';

const sessionId = z.uuid();
const sessionFile = z.object({ sessionId, path: z.string().min(1).max(32_767) });
const projectId = z.uuid();
const filePath = z.string().min(1).max(32_767);
const projectContext = z.object({ instruction: z.string(), files: z.array(filePath) });
const replyImageSource = z.union([
  z.object({ path: filePath }),
  z.object({ url: z.url({ protocol: /^https?$/ }) }),
]);
const replyImage = z.object({ sessionId, image: replyImageSource });
const chatImage = z.object({ id: z.uuid(), name: z.string().min(1).max(255) });
const permissionActivity = z.object({
  id: z.number(),
  tool: z.string(),
  at: z.number(),
  source: z.enum([
    'model',
    'grant',
    'approved',
    'denied',
    'blocked',
    'cancelled',
    'unavailable',
    'sandbox',
    'changed',
  ]),
});
export type PermissionActivity = z.infer<typeof permissionActivity>;
const permissionDecision = z.enum(['once', 'session', 'always', 'directory', 'deny']);
const permissionRequest = z.object({
  id: z.uuid(),
  kind: z.enum(['full', 'operation', 'command', 'plan']),
  title: z.string(),
  reason: z.string().optional(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })),
  grant: z
    .object({
      label: z.string(),
      scope: z.enum(['session', 'project']),
      directoryLabel: z.string().optional(),
    })
    .optional(),
});

export type PermissionDecision = z.infer<typeof permissionDecision>;
export type PermissionRequest = z.infer<typeof permissionRequest>;

export type ReplyImageSource = z.infer<typeof replyImageSource>;

const imagePreview = z.object({
  url: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
});
const imagePreviewSource = z.union([replyImage, z.object({ id: z.uuid() })]);

export type ImagePreview = z.infer<typeof imagePreview>;
export type ImagePreviewSource = z.infer<typeof imagePreviewSource>;

const compactionHistoryMessage = chatMessageSchema.extend({
  compaction: z
    .object({ mode: z.enum(['manual', 'auto']), releasedTokens: z.number().optional() })
    .optional(),
});
const compactionTranscript = z.object({
  entryId: z.string(),
  messages: z.array(chatMessageSchema),
});

export type CompactionHistoryMessage = z.infer<typeof compactionHistoryMessage>;

const localCommandReply = z.object({
  input: z.string(),
  reply: z.string(),
  sentAt: z.number(),
  repliedAt: z.number(),
});
export type LocalCommandReply = z.infer<typeof localCommandReply>;

const feedbackImageMime = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const feedbackImageInput = z.strictObject({
  name: z.string().max(128),
  mimeType: feedbackImageMime,
  dataBase64: z.string().min(1).max(7_000_000),
});
const feedbackSubmitInput = z.strictObject({
  sessionId,
  description: z.string().trim().min(1).max(1000),
  contact: z.string().trim().max(200).optional(),
  images: z.array(feedbackImageInput).max(6),
});
const feedbackItem = z.strictObject({
  id: sessionId,
  createdAt: z.string(),
  updatedAt: z.string(),
  sessionId,
  sessionTitle: z.string(),
  description: z.string(),
  turnCount: z.int().nonnegative(),
  imageCount: z.int().nonnegative(),
  rawSize: z.int().nonnegative(),
  totalSize: z.int().nonnegative(),
  totalChunks: z.int().positive(),
  ackedChunks: z.int().nonnegative(),
  status: z.enum(['queued', 'uploading', 'delivered', 'failed']),
  lastError: z.string(),
  receiptId: z.string(),
  acceptedAt: z.string(),
});
export type FeedbackImageInput = z.infer<typeof feedbackImageInput>;
export type FeedbackSubmitInput = z.infer<typeof feedbackSubmitInput>;
export type FeedbackItem = z.infer<typeof feedbackItem>;

const procedures = {
  setViewedSessions: { input: z.array(sessionId), output: z.void() },
  taskHistory: {
    input: sessionId,
    output: z.array(
      backgroundTaskViewSchema.extend({
        status: taskStatusSchema,
        finishedAt: z.number().optional(),
        exitCode: z.number().nullable().optional(),
      }),
    ),
  },
  listSessions: agentContract.procedures['list-sessions'],
  sessionTitle: { input: sessionId, output: z.string() },
  readSessionNotices: { input: sessionId, output: z.void() },
  projectFileSessions: {
    input: z.object({
      projectId,
      path: filePath,
      opened: z.array(sessionId),
      selected: sessionId.optional(),
    }),
    output: z.object({
      sessionId: sessionId.nullable(),
      sessions: z.array(z.object({ id: sessionId, title: z.string() })),
    }),
  },
  createProjectFileSession: { input: projectId, output: sessionId },
  permissionRequests: { input: sessionId, output: z.array(permissionRequest) },
  permissionActivity: { input: sessionId, output: z.array(permissionActivity) },
  permissionGrants: {
    input: sessionId,
    output: z.array(
      z.object({
        scope: z.enum(['session', 'project']),
        key: z.string(),
        label: z.string(),
      }),
    ),
  },
  revokePermissionGrant: {
    input: z.object({
      sessionId,
      scope: z.enum(['session', 'project']),
      key: z.string().min(1),
    }),
    output: z.boolean(),
  },
  decidePermissionRequest: {
    input: z.object({
      sessionId,
      id: z.uuid(),
      decision: permissionDecision,
      note: z.string().trim().max(2000).optional(),
    }),
    output: z.boolean(),
  },
  localCommandReplies: { input: sessionId, output: z.array(localCommandReply) },
  runLocalCommand: {
    input: z.object({
      sessionId,
      name: z.enum(['compact', 'autocompact', 'name', 'reload', 'plan', 'review', 'permission']),
      args: z.string().trim().max(2000),
    }),
    output: z.array(localCommandReply),
  },
  compactionHistory: {
    input: sessionId,
    output: compactionTranscript.extend({ history: z.array(compactionHistoryMessage) }).nullable(),
  },
  projectContext: { input: projectId, output: projectContext },
  setProjectInstruction: {
    input: z.object({ projectId, instruction: z.string().trim().max(2000) }),
    output: projectContext,
  },
  addProjectFiles: {
    input: z.object({
      projectId,
      files: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('pick') }),
        z.object({ kind: z.literal('paths'), paths: z.array(filePath).min(1).max(100) }),
        z.object({ kind: z.literal('entry'), id: filePath }),
      ]),
    }),
    output: projectContext,
  },
  removeProjectFile: { input: z.object({ projectId, path: filePath }), output: projectContext },
  archived: { input: z.undefined(), output: z.custom<ChatSessionSummary[]>() },
  update: {
    input: z.object({
      id: sessionId,
      patch: z
        .object({ archived: z.boolean().optional(), pinned: z.boolean().optional() })
        .strict(),
    }),
    output: z.void(),
  },
  move: { input: z.object({ id: sessionId, projectId: z.uuid().nullable() }), output: z.void() },
  archiveProject: { input: z.uuid().nullable(), output: z.custom<string[]>() },
  export: { input: sessionId, output: z.custom<{ saved: boolean; missing: string[] }>() },
  pickReferenceFolder: { input: sessionId, output: filePath.nullable() },
  uploadAttachments: {
    input: z.object({ sessionId, paths: z.array(filePath).min(1).max(100).optional() }),
    output: z.array(filePath),
  },
  stageUpload: { input: sessionFile, output: chatMediaViewSchema },
  removeUpload: { input: sessionFile, output: z.void() },
  remove: { input: sessionId, output: z.void() },
  saveCommand: {
    input: z.custom<{ id?: string; name: string; prompt: string }>(),
    output: z.custom<ChatCommandView>(),
  },
  deleteCommand: { input: z.uuid(), output: z.void() },
  locateFile: { input: sessionFile, output: z.string() },
  referenceFilePath: { input: sessionFile, output: z.string() },
  referenceFileInfo: {
    input: sessionFile,
    output: z.object({ path: filePath, directory: z.boolean() }),
  },
  openReferenceDirectory: { input: sessionFile, output: z.void() },
  readReferenceFile: { input: sessionFile, output: z.string() },
  hasVsCode: { input: z.undefined(), output: z.boolean() },
  openInVsCode: { input: sessionFile, output: z.void() },
  revealFile: { input: sessionFile, output: z.void() },
  openFile: { input: sessionFile, output: z.void() },
  saveReplyImage: { input: replyImage, output: z.boolean() },
  imagePreview: {
    input: imagePreviewSource,
    output: z
      .union([imagePreview, z.object({ bytes: z.instanceof(ArrayBuffer), mime: z.string() })])
      .nullable(),
  },
  stageReplyImage: { input: replyImage, output: z.custom<ChatMediaView>() },
  saveChatImage: { input: chatImage, output: z.boolean() },
  feedbackSubmit: { input: feedbackSubmitInput, output: feedbackItem },
  feedbackList: { input: z.undefined(), output: z.array(feedbackItem) },
  feedbackRetry: { input: sessionId, output: feedbackItem },
  feedbackDelete: { input: sessionId, output: z.void() },
};

export const chatContract = defineContract('chat', procedures, {
  permissionRequestsChanged: z.object({ sessionId, requests: z.array(permissionRequest) }),
  compactionChanged: compactionTranscript.extend({ sessionId }),
  compactionStream: z.object({ sessionId, entryId: z.string(), message: chatMessageSchema }),
  feedbackUpdated: feedbackItem,
});

declare module '../../app/module' {
  interface NavTargets {
    chat: { projectId: string | null; sessionId?: string };
  }
}
