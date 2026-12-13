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

export const statusLineLabels = {
  directory: '工作目录',
  title: '会话标题',
  permission: '权限模式',
  model: '模型',
  effort: '推理强度',
  context: '上下文容量',
  remaining: '剩余上下文',
  cache: '缓存命中率',
  speed: '生成速度',
  latency: '首字延迟',
  tasks: '后台任务数',
  goal: '目标轮数',
};
export type StatusLineItem = keyof typeof statusLineLabels;
export const statusLineItems = Object.keys(statusLineLabels) as StatusLineItem[];
export const statusLineSchema = z
  .array(z.enum(statusLineItems))
  .refine((items) => new Set(items).size === items.length);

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
const permissionDecision = z.enum(['once', 'always', 'directory', 'deny']);
const permissionRequest = z.object({
  id: z.uuid(),
  kind: z.enum(['full', 'operation', 'command', 'plan']),
  title: z.string(),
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

const procedures = {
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
      name: z.enum(['compact', 'autocompact', 'name', 'reload', 'plan', 'permission']),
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
  statusLine: { input: z.undefined(), output: statusLineSchema },
  setStatusLine: { input: statusLineSchema, output: statusLineSchema },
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
};

export const chatContract = defineContract('chat', procedures, {
  permissionRequestsChanged: z.object({ sessionId, requests: z.array(permissionRequest) }),
  permissionRequestOpened: z.object({ sessionId, projectId: projectId.nullable() }),
  compactionChanged: compactionTranscript.extend({ sessionId }),
  compactionStream: z.object({ sessionId, entryId: z.string(), message: chatMessageSchema }),
});

declare module '../../app/module' {
  interface NavTargets {
    chat: { projectId: string | null; sessionId?: string };
  }
}
