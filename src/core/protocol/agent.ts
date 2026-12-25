import { z } from 'zod';
import { defineContract } from './contract';
import { chatTokenPositionSchema, validChatTokenPositions } from './chat-input';
import { t, translate } from './i18n';

export const AGENT_PROTOCOL_VERSION = 2;

const uuid = z.string().uuid();
const sessionId = uuid;
const resumeId = z.string().min(1).max(64);
const projectId = uuid.nullable();

export const chatCommentSchema = z.object({
  quote: z.string().trim().min(1).max(20000),
  comment: z.string().max(20000),
  file: z
    .object({
      path: z.string().min(1).max(32_767),
      startLine: z.number().int().positive(),
      endLine: z.number().int().positive(),
    })
    .refine(({ startLine, endLine }) => endLine >= startLine)
    .optional(),
});

const chatScheduledSchema = z.object({ title: z.string().max(200), manual: z.boolean() });

export const chatAskInputSchema = z
  .object({
    text: z.string().max(20000),
    tokens: z.array(chatTokenPositionSchema).max(100).optional(),
    attachments: z.array(uuid).max(5),
    context: z.array(z.string().max(32_767)),
    sessions: z.array(z.object({ id: uuid, title: z.string().max(500) })).optional(),
    comments: z.array(chatCommentSchema),
    replaceLastUser: z.boolean().optional(),
    scheduled: chatScheduledSchema.optional(),
  })
  .refine(
    ({ text, tokens }) => validChatTokenPositions(text, tokens),
    'Invalid chat token positions',
  );

export const chatMediaViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number(),
  kind: z.enum(['image', 'attachment']),
  previewUrl: z.string().nullable(),
});

export const chatQueuedDraftSchema = z.object({
  text: z.string(),
  tokens: z.array(chatTokenPositionSchema).optional(),
  comments: z.array(chatCommentSchema),
  attachments: z.array(chatMediaViewSchema),
});

export const chatCommandViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
});

export const agentToolOutputSchema = z.object({
  text: z.string(),
  details: z.unknown().optional(),
  isError: z.boolean().optional(),
  image: z.object({ mimeType: z.string(), data: z.string() }).optional(),
});

export const agentToolResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.unknown(),
  output: agentToolOutputSchema.optional(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
});

export const taskStatusSchema = z.enum(['running', 'completed', 'failed', 'stopped']);

export const taskNoticeDetailsSchema = z.object({
  taskId: z.string(),
  kind: z.enum(['bash', 'subagent']),
  label: z.string(),
  status: taskStatusSchema.exclude(['running']),
  exitCode: z.number().optional(),
  durationMs: z.number(),
  noticeId: z.string(),
  turnId: z.string().optional(),
});

export const backgroundTaskViewSchema = z.object({
  id: z.string(),
  kind: z.enum(['bash', 'subagent']),
  label: z.string(),
  startedAt: z.number(),
});

export const chatSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  createdAt: z.string(),
  pinned: z.boolean().optional(),
  projectId: z.string().nullable().optional(),
});

export const contextUsageViewSchema = z.object({
  tokens: z.number().nullable(),
  contextWindow: z.number(),
  percent: z.number().nullable(),
  estimated: z.boolean().optional(),
  inputTokens: z.number().optional(),
  cachedTokens: z.number().optional(),
  ttftMs: z.number().nonnegative().optional(),
  tokensPerSecond: z.number().positive().optional(),
});

export const chatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  tokens: z.array(chatTokenPositionSchema).optional(),
  sources: z.array(z.object({ key: z.string(), title: z.string() })).optional(),
  sessions: z.array(z.object({ id: z.string(), title: z.string() })).optional(),
  images: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  attachments: z.array(z.object({ name: z.string() })).optional(),
  comments: z.array(chatCommentSchema).optional(),
  scheduled: chatScheduledSchema.optional(),
  toolResults: z.array(agentToolResultSchema).optional(),
  parts: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({
          type: z.literal('reasoning'),
          text: z.string(),
          startedAt: z.number().optional(),
          finishedAt: z.number().optional(),
        }),
        z.object({ type: z.literal('tools'), results: z.array(agentToolResultSchema) }),
      ]),
    )
    .optional(),
  startedAt: z.number().optional(),
  turnId: z.string().optional(),
  entryId: z.string().optional(),
  finishedAt: z.number().optional(),
  interrupted: z.boolean().optional(),
  stopped: z.boolean().optional(),
  compacted: z.boolean().optional(),
  extension: z.object({ customType: z.string() }).optional(),
  task: taskNoticeDetailsSchema.optional(),
});

export const permissionModeSchema = z.enum(['approval', 'plan', 'auto-approval', 'full']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;

export const sessionGoalSchema = z.object({
  objective: z.string().min(1),
  status: z.enum(['active', 'paused', 'blocked', 'complete']),
  rounds: z.number().int().positive(),
  maxRounds: z.number().int().positive(),
  reason: z.string().optional(),
});
export type SessionGoal = z.infer<typeof sessionGoalSchema>;

export const workspaceChatSchema = z.object({
  sessionId: z.string().nullable(),
  projectId: z.string().nullable(),
  cwd: z.string().nullable(),
  permissionMode: permissionModeSchema.nullable().optional(),
  goal: sessionGoalSchema.optional(),
  running: z.boolean().optional(),
  resumeId: resumeId.optional(),
  activeTool: z.string().optional(),
  retry: z
    .object({ attempt: z.number().int().positive(), maxAttempts: z.number().int().positive() })
    .optional(),
  compacting: z.boolean().optional(),
  queued: z.array(z.string()).optional(),
  tasks: z.array(backgroundTaskViewSchema).optional(),
  subagent: z.object({ parentId: z.string(), description: z.string() }).optional(),
  configured: z.boolean(),
  providerId: z.string().nullable(),
  providerName: z.string().nullable(),
  model: z.string(),
  modelUnavailable: z.boolean(),
  effortLevels: z.array(z.string()),
  effort: z.string().nullable(),
  contextUsage: contextUsageViewSchema.nullable().optional(),
  revision: z.number().int().nonnegative().optional(),
  messages: z.array(chatMessageSchema),
});

export const runStatusSchema = z.enum([
  'running',
  'waiting_input',
  'completed',
  'failed',
  'stopped',
]);

export const runEventSchema = z.object({
  sessionId: z.string(),
  runId: z.string(),
  status: runStatusSchema,
  activeTool: z.string().optional(),
  changesError: z.string().optional(),
});

const streamFields = {
  sessionId: z.string(),
  activeTool: z.string().optional(),
  contextUsage: contextUsageViewSchema.nullable().optional(),
};
export const chatStreamEventSchema = z.union([
  z.object({ ...streamFields, message: chatMessageSchema }),
  z.object({
    ...streamFields,
    delta: z.object({
      startedAt: z.number(),
      type: z.enum(['text', 'reasoning']),
      offset: z.int().nonnegative(),
      text: z.string(),
    }),
  }),
]);

export const chatQueueEventSchema = z.object({
  sessionId: z.string(),
  queued: z.array(z.string()),
});

export const sidechatViewSchema = z.object({
  parentId: z.string(),
  running: z.boolean(),
  resumeId: resumeId.optional(),
  activeTool: z.string().optional(),
  messages: z.array(chatMessageSchema),
});

export const fileChangeSummarySchema = z.object({
  path: z.string(),
  status: z.enum(['added', 'modified', 'deleted']),
  beforeBytes: z.number().nullable(),
  afterBytes: z.number().nullable(),
  textDiff: z.boolean(),
  stat: z.object({ added: z.number(), deleted: z.number() }).nullable().optional(),
});

export const fileChangeDetailSchema = fileChangeSummarySchema.extend({
  before: z.string().nullable(),
  after: z.string().nullable(),
  patch: z.string().nullable(),
  note: z.string().nullable(),
});

export const turnChangesSchema = z.object({
  turnId: z.string(),
  cwd: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  runStatus: z.enum(['completed', 'failed', 'stopped']),
  state: z.enum(['complete', 'partial', 'unavailable']),
  warnings: z.array(z.string()),
  files: z.array(fileChangeSummarySchema),
});

export const modelProviderViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  models: z.array(z.string()),
});

export type ChatComment = z.infer<typeof chatCommentSchema>;
export type ChatAskInput = z.infer<typeof chatAskInputSchema>;
export type ChatMediaView = z.infer<typeof chatMediaViewSchema>;
export type ChatQueuedDraft = z.infer<typeof chatQueuedDraftSchema>;
export type ChatCommandView = z.infer<typeof chatCommandViewSchema>;
export type FileChangeSummary = z.infer<typeof fileChangeSummarySchema>;
export type FileChangeDetail = z.infer<typeof fileChangeDetailSchema>;
export type TurnChanges = z.infer<typeof turnChangesSchema>;
export type AgentToolOutput = z.infer<typeof agentToolOutputSchema>;
export type AgentToolResult = z.infer<typeof agentToolResultSchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type TaskNoticeDetails = z.infer<typeof taskNoticeDetailsSchema>;
export type BackgroundTaskView = z.infer<typeof backgroundTaskViewSchema>;
export type ChatSessionSummary = z.infer<typeof chatSessionSummarySchema>;
export type ContextUsageView = z.infer<typeof contextUsageViewSchema>;
export type WorkspaceChat = z.infer<typeof workspaceChatSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;
export type ChatQueueEvent = z.infer<typeof chatQueueEventSchema>;
export type SidechatView = z.infer<typeof sidechatViewSchema>;

export interface SubagentDetails {
  taskId: string;
  status: TaskStatus;
  steps: number;
  tool?: { name: string; target: string };
  reply?: string | null;
  background?: true;
}

export interface SessionCommandArgument {
  readonly choices?: readonly { value: string; label: string }[];
  readonly placeholder?: string;
  readonly optional?: boolean;
}

export const sessionPermissionLabels = {
  plan: 'core.planning_mode',
  approval: 'core.request_approval',
  'auto-approval': 'core.automatic_approval',
  full: 'core.full_access',
} satisfies Record<PermissionMode, string>;

export const SESSION_COMMANDS = [
  { name: 'new', label: 'core.new_session', description: 'core.create_a_new_session' },
  {
    name: 'fork',
    label: 'core.create_conversation_branch',
    description: 'core.create_a_branch_from',
  },
  {
    name: 'connector',
    label: 'core.connector_management',
    description: 'core.open_the_connector_page',
    showInNewSession: true,
  },
  {
    name: 'goal',
    label: 'core.target',
    description: 'core.set_goals_let_agent',
    showInNewSession: true,
    argument: {
      choices: [
        { value: 'pause', label: 'core.pause' },
        { value: 'resume', label: 'core.continue' },
        { value: 'edit', label: 'core.edit' },
        { value: 'clear', label: 'core.clear' },
      ],

      placeholder: 'core.goal_description',
      optional: true,
    },
  },
  {
    name: 'plan',
    label: 'core.plan',
    description: 'core.enter_or_exit_planning',
    showInNewSession: true,
    argument: {
      choices: [{ value: 'off', label: 'core.close' }],
      placeholder: 'core.demand',
      optional: true,
    },
  },
  {
    name: 'review',
    label: 'core.code_review',
    description: 'core.review_uncommitted_changes_or',
    showInNewSession: true,
    argument: { placeholder: 'core.branch_reference_branch', optional: true },
  },
  {
    name: 'compact',
    label: 'core.compression',
    description: 'core.summarize_conversations_to_shorten',
    argument: { placeholder: 'core.description', optional: true },
  },
  {
    name: 'autocompact',
    label: 'core.automatic_compression',
    description: 'core.view_or_set_the',
    showInNewSession: true,
    argument: {
      choices: [{ value: 'auto', label: 'core.default' }],
      placeholder: 'core.window_size',
      optional: true,
    },
  },
  {
    name: 'name',
    label: 'core.rename',
    description: 'core.modify_current_conversation_title',
    argument: { placeholder: 'core.title' },
  },
  {
    name: 'btw',
    label: 'core.ask_a_question',
    description: 'core.ask_questions_individually_with',
    argument: { placeholder: 'core.question', optional: true },
  },
] as const satisfies readonly {
  name: string;
  label: string;
  description: string;
  argument?: SessionCommandArgument;
  showInNewSession?: boolean;
}[];

export type SessionCommandName = (typeof SESSION_COMMANDS)[number]['name'];

export type MainSessionCommand = 'compact' | 'reload' | 'name' | 'plan' | 'goal';

export function findSessionCommand(name: string) {
  return SESSION_COMMANDS.find(
    (command) =>
      command.name === name ||
      t(command.label) === name ||
      translate('zh-CN', command.label) === name,
  );
}

export function parseSessionCommand(
  text: string,
): { name: SessionCommandName; args: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const command = findSessionCommand(match[1]!);
  if (!command) return null;
  const args = match[2]?.trim() ?? '';
  const argument: SessionCommandArgument | undefined =
    'argument' in command ? command.argument : undefined;
  const choice = argument?.choices?.find(
    ({ label }) => label === args || t(label) === args || translate('zh-CN', label) === args,
  );
  return { name: command.name, args: choice?.value ?? args };
}

const filePath = z.string().min(1).max(32_767);
const empty = z.object({});
const sidechatTarget = z.object({ parentId: uuid });

export const agentEvents = {
  'session-update': z.object({
    sessionId: z.string(),
    chat: workspaceChatSchema.omit({ messages: true }),
    base: z.number().int().nonnegative(),
    from: z.number().int().nonnegative(),
    messages: z.array(chatMessageSchema),
  }),
  'session-stream': chatStreamEventSchema,
  'run-event': runEventSchema,
  queue: chatQueueEventSchema,
  'sidechat-update': sidechatViewSchema,
  'sidechat-stream': chatStreamEventSchema,
  'sidechat-closed': z.object({ parentId: z.string() }),
};

export const agentContract = defineContract(
  'agent',
  {
    handshake: {
      input: z.object({ protocolVersion: z.number().int() }),
      output: z.object({ protocolVersion: z.number().int() }),
    },
    'list-sessions': {
      input: z.object({ projectId, query: z.string().max(200).default('') }),
      output: z.array(chatSessionSummarySchema),
    },
    'create-session': {
      input: z.object({ projectId }),
      output: workspaceChatSchema,
    },
    'open-session': { input: z.object({ sessionId }), output: workspaceChatSchema },
    ask: {
      input: chatAskInputSchema.safeExtend({ sessionId }),
      output: workspaceChatSchema,
    },
    'cancel-run': { input: z.object({ sessionId }), output: chatQueuedDraftSchema.nullable() },
    'resume-run': {
      input: z.object({ sessionId, resumeId }),
      output: workspaceChatSchema,
    },
    'withdraw-queued': { input: z.object({ sessionId }), output: chatQueuedDraftSchema.nullable() },
    'take-restored-input': {
      input: z.object({ sessionId }),
      output: chatQueuedDraftSchema.nullable(),
    },
    'stop-task': { input: z.object({ sessionId, taskId: uuid }), output: z.void() },
    fork: {
      input: z.object({ sessionId, entryId: z.string().min(1).max(64) }),
      output: workspaceChatSchema,
    },
    'list-models': { input: empty, output: z.array(modelProviderViewSchema) },
    'set-model': {
      input: z.object({ sessionId, providerId: uuid, model: z.string().min(1).max(200) }),
      output: workspaceChatSchema,
    },
    'set-effort': {
      input: z.object({ sessionId, level: z.string().min(1).max(16) }),
      output: workspaceChatSchema,
    },
    'set-permission-mode': {
      input: z.object({ sessionId, mode: permissionModeSchema }),
      output: workspaceChatSchema,
    },
    'list-commands': { input: empty, output: z.array(chatCommandViewSchema) },
    'run-command': {
      input: z.object({
        sessionId,
        name: z.enum(['compact', 'reload', 'name', 'plan', 'goal']),
        args: z.string().max(2000),
      }),
      output: workspaceChatSchema,
    },
    'open-sidechat': { input: sidechatTarget, output: sidechatViewSchema },
    'ask-sidechat': {
      input: chatAskInputSchema.safeExtend({
        replaceLastUser: z.never().optional(),
        parentId: uuid,
      }),
      output: sidechatViewSchema,
    },
    'cancel-sidechat': { input: sidechatTarget, output: z.void() },
    'resume-sidechat': { input: sidechatTarget.extend({ resumeId }), output: sidechatViewSchema },
    'close-sidechat': { input: sidechatTarget, output: z.void() },
    'keep-sidechat': { input: sidechatTarget, output: workspaceChatSchema },
    'stage-media': {
      input: z.object({
        name: z.string().min(1).max(255),
        bytes: z.union([z.instanceof(ArrayBuffer), z.instanceof(Uint8Array)]),
      }),
      output: chatMediaViewSchema,
    },
    'read-media-preview': { input: z.object({ id: uuid }), output: z.string().nullable() },
    'release-media': { input: z.object({ ids: z.array(uuid).max(24) }), output: z.void() },
    'list-turn-changes': { input: z.object({ sessionId }), output: z.array(turnChangesSchema) },
    'read-turn-changes': {
      input: z.object({ sessionId, turnId: uuid, includeStats: z.boolean().optional() }),
      output: turnChangesSchema.nullable(),
    },
    'read-turn-file-change': {
      input: z.object({ sessionId, turnId: uuid, path: filePath }),
      output: fileChangeDetailSchema,
    },
  },
  agentEvents,
);
