import { AssemblyObservation } from './turn/assembly/observation';
import type { FileTransport } from './turn/provider/payload';
import { TurnProgress } from './turn/execution/progress/observer';
import { TurnCatalog, permissionChanged } from './turn/assembly/catalog';
import { ToolAdmission } from './turn/execution/admission';
import { completeAuxiliary } from './turn/provider/completion';
import { t as i18nT } from '../protocol/i18n';
import type { SessionHooks } from './hooks/runner';
import { hookModelHistory } from './hooks/result-projection';
import { HookToolLifecycle } from './hooks/tool-lifecycle';
import { ToolCalibration } from './context/tool-calibration';
import { UsageCalibration } from './context/usage-calibration';
import { RequestTrace } from './context/request-trace';
import { CompactionDiagnostics } from './context/compaction-diagnostics';
import { auditCompaction, publishCompactionAudit } from './context/compaction-audit';
import { forecastContext, forecastNotice } from './context/footprint-forecast';
import { projectionIntegrity, publishIntegrity } from './context/projection-integrity';
import { incrementalCompaction } from './context/incremental-compaction';
import { contextFootprint, footprintNotice } from './context/footprint';
import { workspaceBudget } from './context/workspace-evidence';
import {
  interruptibleTool,
  listenForSteering,
  type SteeringContext,
} from './stream/stream-steering';
import { toolAudit } from './tools/tool-audit';
import { TraceScope } from '../data/diagnostics/trace';
import { publishBudget } from './context/budget-trace';
import { verifySessionFile } from './session/integrity/check';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import type {
  AgentSession,
  ExtensionAPI,
  FileEntry,
  SessionEntry,
  SessionManager,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SkillOrigin } from '../protocol/capabilities';
import { defaultSessionPreferences } from '../protocol/session-preferences';
import { hostPorts } from '../ports';
import { PENDING_IMAGE_COUNT, runCodeCatalog } from '../capabilities/run-code';
import { type ToolDisclosure } from '../capabilities/tool-search';
import { connectorRecovery } from './context/connector-recovery';

import { bindToolTimeout } from './tools/tool-timeout';
import { followServerRetryDelay } from './stream/retry-hint';
import { exceedsEditBudget } from './tools/edit-budget';
import { roundedIntegerPath } from './stream/tool-argument-stream';
import { guardStream, type RequestMeter } from './stream/stream-guard';
import { guardRunaway } from './tools/runaway-guard';
import { PLAN_PROMPT, PLAN_RESEARCH_PROMPT, DEFAULT_PROMPT } from './prompt/collaboration-prompt';
import type { ExecutionMode } from './sandbox/mode';
import {
  MEMORY_EXTRACTION_PROMPT,
  memoryExtractionTool,
  extractedPreferences,
} from './prompt/memory';
import { planCompaction } from './context/compaction-plan';
import { inspectProjection } from './context/report/projection';
import { requestEstimate, requestProjection, requestTokens } from './context/context-usage';
import { runtimeContextUpdate, type RuntimeContextSections } from './context/runtime-context';
import {
  SessionReminders,
  packReminders,
  reminderParts,
  type ReminderFramework,
  type ReminderSkill,
  type SystemReminderTask,
} from './context/system-reminder';
import type { QuestionPolicy } from '../capabilities/ask-user';
import {
  permissionSnapshot,
  projectSnapshot,
  type RequestView,
  scriptCatalogUpdate,
} from './context/request-prefix';
import { splitMeta } from './session/message-input';
import {
  loadPi,
  modelRuntime,
  piAgentDir,
  resolveModel,
  type SessionModel,
} from './model/model-runtime';
export {
  loadPi,
  piAgentDir,
  resolveModel,
  llmCatalog,
  verifyModel,
  type SessionModel,
} from './model/model-runtime';
function piSessionsDir(): string {
  return join(piAgentDir(), 'sessions');
}

export function isInside(path: string, dir: string): boolean {
  const rest = relative(resolve(dir), resolve(path));
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest);
}

export function isPiProjectSkill(path: string, cwd: string): boolean {
  return isInside(path, join(cwd, '.pi', 'skills'));
}

export interface OpenSessionInput {
  files?: FileTransport;
  hooks?: SessionHooks;
  requestView?: RequestView;
  auditSessionId?: string;
  turnId?: () => string | undefined;
  meter?: RequestMeter;
  compactionSelection?: () => SessionModel | undefined;
  preferLocalCompaction?: () => boolean;
  questionPolicy?: () => QuestionPolicy;
  personalContext?: () => string | undefined;
  goalPrompt?: (
    messages: readonly AgentMessage[],
  ) => { prompt: string; round?: string } | undefined;
  goalBudget?: () => string | undefined;
  reminderFramework?: ReminderFramework;
  systemReminders?: () => {
    backgroundTasks?: readonly SystemReminderTask[];
    workspace?: 'chat' | 'project' | 'remote';
    readOnly?: boolean;
  };
  cwd: string;
  file?: string;
  inMemory?: SessionManager;
  parentSession?: string;
  selection: SessionModel;
  appendSystemPrompt: string[];
  customTools: ToolDefinition[];
  ptc?: {
    enabled: boolean;
    hasStoredValues?: () => boolean;
    scriptCatalog?: (signal: AbortSignal) => Promise<string[]>;
    refresh: () => boolean;
  };
  permissions?: {
    owner: string;
    projectId: string | null;
    mode: ExecutionMode;
    getMode: () => ExecutionMode;
    beforeRequest?: () => Promise<void>;
    disclosure?: ToolDisclosure;
    stableTools: ToolDefinition[];
    prepareTools?: (
      tools: ToolDefinition[],
      contextWindow: number,
      modelId: string,
    ) => ToolDefinition[];
    loadTools: (mode: ExecutionMode) => Promise<ToolDefinition[]>;
    prompt: (mode: ExecutionMode, available: ReadonlySet<string>) => string;
  };
  restricted?: boolean;
  shellPath: string;
  skillPaths: string[];
  scopedResources?: {
    skillCatalog?: () => readonly ReminderSkill[];
    selectedSkills: Map<string, SkillOrigin>;
    agentsFiles: { path: string; content: string }[];
    skillPrompt: (
      window: number,
      branch?: readonly SessionEntry[],
      modelId?: string,
    ) => Promise<string>;
  };
  agentsFilesOverride?: (base: { agentsFiles: { path: string; content: string }[] }) => {
    agentsFiles: { path: string; content: string }[];
  };
  disabledSkills: ReadonlySet<string>;
  disabledSkillPaths?: ReadonlySet<string>;
  globalSkillDirs: string[];
  disabledTools: string[];
  beforeTool?: (call: {
    toolName: string;
    toolCallId: string;
    input: Record<string, unknown>;
  }) => Promise<string | undefined>;
  afterTool?: (toolCallId: string) => Promise<void>;
  onRunaway?: (toolName: string) => void;
  retryAfterLimit?: () => number;
  steeringContext?: () => SteeringContext;
  fileKey?: (path: string) => string | null;
  projectInstructions?: () => { path: string; content: string }[];
  recoverContext?: (
    details: unknown,
    budget: number,
    signal: AbortSignal | undefined,
    branch: readonly SessionEntry[],
    system?: Extract<AgentMessage, { role: 'system' }>,
  ) => Promise<Record<string, string | null>>;
}

function toolFilePath(input: string, cwd: string): string {
  let path = input.replace(/^@/, '').replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ');
  if (process.platform === 'win32' && !path.includes('\\'))
    path = path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, '$1:/');
  if (
    path === '~' ||
    path.startsWith('~/') ||
    (process.platform === 'win32' && path.startsWith('~\\'))
  )
    path = join(homedir(), path.slice(2));
  if (path.startsWith('file://')) path = fileURLToPath(path);
  return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

function projectInstructionText(
  instructions: ReturnType<NonNullable<OpenSessionInput['projectInstructions']>>,
) {
  return instructions
    .map(
      ({ path, content }) =>
        `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
    )
    .join('\n\n');
}

const COLLABORATION_STATE = 'nisyro-collaboration-state';

export async function openPiSession(input: OpenSessionInput): Promise<AgentSession> {
  const pi = await loadPi();
  const { getCurrentSystemMessage } = await import('@earendil-works/pi-ai');
  const runtime = await modelRuntime();
  const { model, thinking } = await resolveModel(input.selection);
  const { permissions } = input;
  const reminders = new SessionReminders(input.reminderFramework ?? 'reviewer');
  const scope = new TraceScope(input.auditSessionId, input.turnId);
  const audit = input.auditSessionId
    ? toolAudit(input.auditSessionId, () => hostPorts().database(), scope)
    : undefined;
  let refreshScripts = true;
  let ptc = input.ptc?.enabled ?? false;
  const turnCatalog = new TurnCatalog(permissions, input.disabledTools, ptc, (tool) =>
    wrapToolExecution(tool),
  );
  const visible = (name: string) => turnCatalog.visible(name);
  const assembly = new AssemblyObservation(input.auditSessionId ?? '', () => input.turnId?.());
  const admission = new ToolAdmission(turnCatalog);
  const progress = new TurnProgress(input.auditSessionId, input.turnId);
  let nextPtc = ptc;
  const view: RequestView = input.requestView ?? {};
  const calibration = new ToolCalibration();
  view.calibration = calibration;
  const usageCalibration = new UsageCalibration();
  view.usageCalibration = usageCalibration;
  const requestTrace = new RequestTrace();
  view.requestTrace = requestTrace;
  const compactionDiagnostics = new CompactionDiagnostics(scope);
  view.compactionDiagnostics = compactionDiagnostics;
  view.canReadSession =
    visible('session_read') && input.customTools.some((tool) => tool.name === 'session_read');
  const toolHooks = input.hooks ? new HookToolLifecycle(input.hooks) : undefined;
  const executionTools = new Set<string>();

  let pendingImageCount = () => 0;
  const readFiles = new Set<string>();
  const fileKey = input.fileKey ?? ((path: string) => toolFilePath(path, input.cwd));
  function validateEdit(name: string, args: Record<string, unknown>) {
    if (name !== 'edit' || typeof args.path !== 'string') return;
    const key = fileKey(args.path);
    if (key === null || !readFiles.has(key)) return 'Read the file before changing it.';
    if (Array.isArray(args.edits) && exceedsEditBudget(args.edits))
      return 'This edit would compare too many changed lines. Split the replacements into smaller targeted edits. No changes were written.';
  }
  const wrapToolExecution = (tool: ToolDefinition): ToolDefinition => {
    executionTools.add(tool.name);
    const timed = interruptibleTool(bindToolTimeout(tool), () => session);
    return {
      ...timed,
      async execute(id, args, signal, onUpdate, context) {
        const call = admission.start(id, tool.name, args);
        if (!call) {
          progress.deny(id);
          audit?.deny(id);
          return permissionChanged();
        }
        try {
          const cancellation = admission.signal(id, signal);
          cancellation.throwIfAborted();
          const reason = await input.beforeTool?.(call);
          if (reason) {
            progress.deny(id);
            audit?.deny(id);
            return {
              content: [{ type: 'text', text: reason }],
              details: undefined,
              isError: true,
            };
          }
          signal?.throwIfAborted();
          const execute = () => {
            signal?.throwIfAborted();
            if (cancellation.aborted || !admission.active(id, args))
              return Promise.resolve(permissionChanged());
            const runCodeContext =
              tool.name === 'run_code'
                ? Object.create(context, {
                    [PENDING_IMAGE_COUNT]: { value: pendingImageCount },
                  })
                : context;
            if (tool.name === 'run_code')
              return timed.execute(
                id,
                args,
                cancellation,
                onUpdate,
                Object.create(runCodeContext, {
                  tools: { value: context.tools.filter(({ name }) => turnCatalog.canBind(name)) },
                }),
              );
            return timed.execute(id, args, cancellation, onUpdate, runCodeContext);
          };
          const invoke = () =>
            toolHooks
              ? toolHooks.execute(id, execute, async (updated) => {
                  const reason = validateEdit(tool.name, updated);
                  if (reason) return reason;
                  return admission.rewrite(id, updated, async (request) => {
                    await input.afterTool?.(id);
                    cancellation.throwIfAborted();
                    return input.beforeTool?.(request);
                  });
                })
              : execute();
          const result = await (audit ? audit.execute(id, invoke) : invoke());
          if (signal?.aborted && result.isError) return result;
          signal?.throwIfAborted();
          return cancellation.aborted ? permissionChanged() : result;
        } finally {
          admission.complete(id);
        }
      },
    };
  };
  let permissionApi: ExtensionAPI | undefined;
  const agentDir = piAgentDir();
  const settingsManager = pi.SettingsManager.inMemory({
    steeringMode: 'all',
    shellPath: input.shellPath,
    defaultTools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
  });
  if (input.file && !input.inMemory)
    verifySessionFile({
      ...(input.auditSessionId && { sessionId: input.auditSessionId }),
      file: input.file,
      source: 'resume',
      cwd: input.cwd,
    });
  const sessionManager =
    input.inMemory ??
    (input.file
      ? pi.SessionManager.open(input.file, piSessionsDir(), input.cwd)
      : pi.SessionManager.create(
          input.cwd,
          piSessionsDir(),
          input.parentSession ? { parentSession: input.parentSession } : undefined,
        ));
  const scopedResources = input.scopedResources;
  const prompt = input.appendSystemPrompt.filter(Boolean);
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: input.cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noSkills: Boolean(scopedResources),
    noContextFiles: Boolean(scopedResources),
    extensionFactories: [
      (api) => {
        if (permissions) {
          permissionApi = api;
          turnCatalog.register(api, input.customTools, permissions.mode, model);
        }
        followServerRetryDelay(
          api,
          settingsManager,
          () => (input.retryAfterLimit?.() ?? defaultSessionPreferences.retryAfterLimit) * 1000,
        );
        progress.bind(api);
        guardRunaway(api, (toolName) => input.onRunaway?.(toolName));
        const { beforeTool, afterTool, hooks } = input;
        api.on('agent_end', () => {
          toolHooks?.reset();
          admission.reset();
        });
        let pendingCheckpoint = '';
        api.on('session_compact', async ({ fromExtension, reason, compactionEntry }) => {
          const checkpoint = reminders.afterCompaction(sessionManager.getBranch());
          if (checkpoint) sessionManager.appendCustomEntry(checkpoint.type, checkpoint.data);
          if (!fromExtension && pendingCheckpoint)
            sessionManager.appendCustomMessageEntry('nisyro-checkpoint', pendingCheckpoint, false);
          pendingCheckpoint = '';
          segments.clear();
          refreshScripts = true;
          readFiles.clear();
          turnCatalog.rebuild();
          assembly.reset();
          if (input.ptc && !input.inMemory) nextPtc = input.ptc.refresh();
          await hooks?.afterCompact(reason, compactionEntry.summary);
        });
        api.on('session_compact_failed', async ({ reason, errorMessage }) => {
          hooks?.compactionFinished();
          await hooks?.emit('CompactFailed', { trigger: reason, error: errorMessage });
        });
        api.on('before_agent_start', async ({ systemPromptOptions }, context) => {
          if (scopedResources) {
            const current = context.model ?? model;
            systemPromptOptions.sections.skills = await scopedResources.skillPrompt(
              current.contextWindow,
              sessionManager.getBranch(),
              current.id,
            );
          }
          refreshScripts = true;
          ptc = nextPtc;
          turnCatalog.setProgram(ptc);
          if (input.ptc) turnCatalog.activate(api);
        });
        api.on('session_tree', () => {
          segments.clear();
          readFiles.clear();
        });
        api.on('session_before_compact', async (event) => {
          const verdict = await hooks?.beforeCompact(
            event.reason,
            event.customInstructions,
            event.signal,
          );
          if (verdict?.block) return { cancel: true };
          pendingCheckpoint = '';
          const activeModel = session.model ?? model;
          const attemptId = compactionDiagnostics.begin({
            reason: event.reason,
            model: activeModel.id,
            beforeTokens: event.preparation.tokensBefore,
            beforeMessages:
              event.preparation.messagesToSummarize.length +
              event.preparation.turnPrefixMessages.length,
          });
          const entryIds = new Set(
            event.branchEntries.map(({ id }) => id).filter((id): id is string => Boolean(id)),
          );
          const audit = (
            result: {
              summary: string;
              details?: unknown;
              tokensBefore: number;
              firstKeptEntryId: string;
            },
            modelId: string,
            sourceMessages?: readonly AgentMessage[],
          ) => {
            const auditResult = auditCompaction({
              summary: result.summary,
              details: result.details,
              beforeTokens: result.tokensBefore,
              firstKeptEntryId: result.firstKeptEntryId,
              entryIds,
              modelId,
              window: activeModel.contextWindow,
              reason: event.reason,
              ...(sourceMessages?.length && { sourceMessages }),
            });
            publishCompactionAudit(auditResult, { reason: event.reason });
            return auditResult;
          };
          let plan;
          try {
            plan = await planCompaction(
              event.reason === 'threshold' && input.preferLocalCompaction?.()
                ? { ...event, customInstructions: '--trim' }
                : event,
              activeModel,
              pi.estimateTokens,
              input.compactionSelection,
              view,
            );
          } catch (error) {
            compactionDiagnostics.fail(attemptId, error);
            throw error;
          }
          if (plan.kind === 'cancel') {
            compactionDiagnostics.finish(attemptId, { outcome: 'cancelled' });
            hooks?.compactionFinished();
            return { cancel: true };
          }
          if (plan.kind === 'trim') {
            const auditResult = audit(plan.compaction, activeModel.id);
            compactionDiagnostics.finish(attemptId, {
              outcome: 'trim',
              audit: auditResult.summary,
            });
            return { compaction: plan.compaction };
          }
          pendingCheckpoint = plan.evidence;
          try {
            const compaction = await segments.compact(plan, event);
            if (compaction) {
              const auditResult = audit(
                compaction,
                plan.target?.model.id ?? activeModel.id,
                plan.messages,
              );
              compactionDiagnostics.finish(attemptId, {
                outcome: 'summary',
                audit: auditResult.summary,
                ...(auditResult.metrics?.segments !== undefined && {
                  segments: auditResult.metrics.segments,
                }),
                ...(compaction.usage && { usage: compaction.usage }),
                ...(plan.target && { targetModel: plan.target.model.id }),
              });
              return { compaction };
            }
            compactionDiagnostics.finish(attemptId, { outcome: 'cancelled' });
          } catch (error) {
            event.signal.throwIfAborted();
            if (plan.target) {
              compactionDiagnostics.fail(attemptId, error);
              return;
            }
            pendingCheckpoint = '';
            const emergency = plan.emergency().compaction;
            const auditResult = audit(emergency, activeModel.id, plan.messages);
            compactionDiagnostics.finish(attemptId, {
              outcome: 'trim',
              audit: auditResult.summary,
            });
            return { compaction: emergency };
          }
        });
        api.on('tool_call', async ({ toolName, toolCallId, parentToolCallId, input: args }) => {
          const denied = admission.reserve({ toolName, toolCallId, parentToolCallId, input: args });
          if (denied) {
            progress.deny(toolCallId);
            audit?.deny(toolCallId);
            return { block: true, reason: denied };
          }
          if (toolHooks) {
            const blocked = await toolHooks.before(
              { toolName, toolCallId, parentToolCallId, input: args },
              () => api.getAllTools().find((tool) => tool.name === toolName),
            );
            if (blocked?.block) {
              admission.finish(toolCallId);
              progress.deny(toolCallId);
              audit?.deny(toolCallId);
              return blocked;
            }
          }
          const invalid = validateEdit(toolName, args);
          if (invalid) {
            admission.finish(toolCallId);
            progress.deny(toolCallId);
            audit?.deny(toolCallId);
            return { block: true, reason: invalid };
          }
          const expired = admission.admit(toolCallId);
          if (expired) {
            admission.finish(toolCallId);
            progress.deny(toolCallId);
            audit?.deny(toolCallId);
            return { block: true, reason: expired };
          }
          if (executionTools.has(toolName)) return;
          const reason = await beforeTool?.({ toolName, toolCallId, input: args });
          return reason ? { block: true, reason } : undefined;
        });
        api.on('tool_result', async (event) => {
          const { toolName, toolCallId, input: args, isError } = event;
          admission.finish(toolCallId);
          if (toolName === 'save_run_code_script' && !isError) refreshScripts = true;
          if (toolName === 'read' && !args.inspect && !isError && typeof args.path === 'string') {
            const key = fileKey(args.path);
            if (key !== null) readFiles.add(key);
          }
          await afterTool?.(toolCallId);
          return toolHooks?.after(event, sessionManager);
        });
      },
    ],

    additionalSkillPaths: input.skillPaths,
    ...(input.restricted ? { systemPrompt: prompt.join('\n\n') } : { appendSystemPrompt: prompt }),
    agentsFilesOverride: scopedResources
      ? () => ({ agentsFiles: scopedResources.agentsFiles })
      : input.agentsFilesOverride,
    skillsOverride: (base) => ({
      ...base,
      skills: base.skills.filter((skill) => {
        const path = resolve(skill.filePath);
        if (isPiProjectSkill(path, input.cwd)) return false;
        return input.globalSkillDirs.some((dir) => isInside(path, dir))
          ? !input.disabledSkills.has(skill.name)
          : !input.disabledSkillPaths?.has(path);
      }),
    }),
  });
  await resourceLoader.reload();
  const { session } = await pi.createAgentSession({
    cwd: input.cwd,
    agentDir,
    model,
    thinkingLevel: thinking,
    modelRuntime: runtime,
    settingsManager,
    resourceLoader,
    sessionManager,
    customTools: permissions ? [] : input.customTools.map(wrapToolExecution),
    ...(input.restricted
      ? {
          noTools: 'builtin',
          ...(!permissions && { tools: input.customTools.map(({ name }) => name) }),
        }
      : {}),
    excludeTools: input.disabledTools,
  });
  const beforeToolCall = session.agent.beforeToolCall;
  session.agent.beforeToolCall = async (call, signal) => {
    if (session.getSteeringMessages().length)
      return { block: true, reason: 'Skipped before execution because new user input is pending.' };
    const path = roundedIntegerPath(call.toolCall.arguments, call.args);
    if (path)
      return {
        block: true,
        reason:
          path +
          ' loses integer precision under this tool schema. Use a tool accepting the exact identifier as a string.',
      };
    return beforeToolCall?.(call, signal);
  };
  const segments = incrementalCompaction(
    session,
    guardStream(
      session.agent.streamFunction,
      pi.resizeImage,
      undefined,
      () => true,
      scope,
      input.meter,
    ),
    input.compactionSelection,
  );
  view.precompute = () => {
    void segments.prepare().catch(() => undefined);
  };
  view.stopPrecompute = segments.clear;
  const send = session.agent.streamFunction;
  const measuredMeter: RequestMeter = (context, current) => {
    const account = input.meter?.(context, current);
    const active = current ?? session.model;
    if (!active) return account;
    const system = getCurrentSystemMessage(
      context.messages.filter((message) => message.role === 'system'),
    );
    const estimate = requestEstimate(active, pi.estimateTokens, view);
    usageCalibration.begin(
      active,
      requestTokens(context.messages, estimate, system),
      calibration.read(active, system?.toolsAdded ?? []) !== undefined,
    );
    return (reply) => {
      usageCalibration.record(reply);
      account?.(reply);
    };
  };
  session.agent.streamFunction = guardStream(
    async (model, context, options) => {
      if (
        session.retryAttempt &&
        !session.isCompacting &&
        !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1])(?:[:/]|$)/i.test(model.baseUrl)
      ) {
        const until =
          Date.now() +
          (input.retryAfterLimit?.() ?? defaultSessionPreferences.retryAfterLimit) * 1000;
        while (Date.now() < until && hostPorts().network.isOnline?.() === false)
          await sleep(Math.min(1000, until - Date.now()), undefined, { signal: options?.signal });
      }
      return send(model, context, options);
    },
    pi.resizeImage,
    (interrupt) => listenForSteering(session, () => interrupt(input.steeringContext?.())),
    () => session.isCompacting,
    scope,
    measuredMeter,
    requestTrace,
    input.files,
  );
  pendingImageCount = () =>
    [...session.getSteeringMessages(), ...session.getFollowUpMessages()].reduce(
      (count, prompt) => count + (splitMeta(prompt).meta.images?.length ?? 0),
      0,
    );
  let collaborationPrompt: string | null | undefined;
  let activeCollaboration: string | null | undefined;
  let collaborationResolved = false;
  if (audit) session.subscribe(audit.observe);
  if (scopedResources) {
    const { selectedSkills } = scopedResources;
    session.subscribe((event) => {
      if (event.type === 'agent_settled') selectedSkills.clear();
      if (event.type !== 'message_end' || event.message.role !== 'user') return;
      const { content } = event.message;
      const text =
        typeof content === 'string'
          ? content
          : content.find((block) => block.type === 'text')?.text;
      for (const { token } of splitMeta(text ?? '').meta.tokens ?? [])
        if (token.kind === 'skill') selectedSkills.set(token.name, token.origin);
    });
  }
  if (permissions && permissionApi) {
    const { getCurrentTools, getToolStateChanges, toToolDeclaration } =
      await import('@earendil-works/pi-ai');
    const api = permissionApi;
    const previous = session.agent.prepareRequest;

    session.agent.prepareRequest = async (request, signal) => {
      signal?.throwIfAborted();
      await permissions.beforeRequest?.();
      const loadedMode = await turnCatalog.refresh(api, request.model, signal);
      const available = turnCatalog.available();
      const messages = sessionManager.buildSessionContext().messages;
      const changes = getToolStateChanges(
        getCurrentTools(messages),
        session.agent.state.tools.map(toToolDeclaration),
      );
      if (changes.toolsAdded.length || changes.toolsRemoved.length)
        sessionManager.appendMessage({
          role: 'system',
          content: '',
          timestamp: Date.now(),
          ...changes,
        });
      view.canReadSession = available.includes('session_read');
      const canReview = available.includes('exit_plan_mode');
      const prefix = turnCatalog.prefix(
        request.model,
        permissions.prompt(loadedMode, new Set(available)),
      );
      const catalog = ptc ? runCodeCatalog(prefix.tools, request.model) : '';
      assembly.record({
        model: request.model.id,
        mode: loadedMode,
        epoch: turnCatalog.epoch,
        tools: session.agent.state.tools,
        bindings: prefix.tools,
        prompt: prefix.prompt,
        program: catalog,
      });
      const snapshot = permissionSnapshot(
        messages,
        prefix.prompt,
        loadedMode,
        permissions.projectId,
        catalog,
      );
      if (snapshot.changed)
        sessionManager.appendCustomMessageEntry(
          snapshot.type,
          snapshot.content,
          false,
          snapshot.details,
        );
      if (ptc && input.ptc?.scriptCatalog && refreshScripts) {
        const paths = await input.ptc.scriptCatalog(signal ?? new AbortController().signal);
        signal?.throwIfAborted();
        const update = scriptCatalogUpdate(messages, paths, request.model.contextWindow);
        if (update)
          sessionManager.appendCustomMessageEntry(
            update.type,
            update.content,
            false,
            update.details,
          );
        refreshScripts = false;
      }
      if (!collaborationResolved) {
        const collaborationState = sessionManager
          .getBranch()
          .findLast((entry) => entry.type === 'custom' && entry.customType === COLLABORATION_STATE);
        const storedPrompt =
          collaborationState?.type === 'custom' &&
          collaborationState.data &&
          typeof collaborationState.data === 'object' &&
          'prompt' in collaborationState.data
            ? (collaborationState.data as { prompt: unknown }).prompt
            : undefined;
        const collaborationEntry = sessionManager
          .getBranch()
          .findLast(
            (entry) =>
              entry.type === 'message' &&
              entry.message.role === 'system' &&
              entry.message.sections?.collaboration_mode,
          );
        activeCollaboration =
          storedPrompt === null || typeof storedPrompt === 'string'
            ? storedPrompt
            : collaborationEntry?.type === 'message' && collaborationEntry.message.role === 'system'
              ? collaborationEntry.message.sections?.collaboration_mode
              : undefined;
        collaborationResolved = true;
      }
      const planPrompt = `<collaboration_mode>\n${PLAN_PROMPT}\n</collaboration_mode>`;
      const researchPrompt = `<collaboration_mode>\n${PLAN_RESEARCH_PROMPT}\n</collaboration_mode>`;
      collaborationPrompt =
        loadedMode === 'plan'
          ? canReview
            ? planPrompt
            : researchPrompt
          : activeCollaboration === planPrompt && canReview
            ? `<collaboration_mode>\n${DEFAULT_PROMPT}\n</collaboration_mode>`
            : activeCollaboration === researchPrompt || (!canReview && activeCollaboration)
              ? null
              : activeCollaboration;
      if (collaborationPrompt !== undefined && collaborationPrompt !== activeCollaboration) {
        activeCollaboration = collaborationPrompt;
        sessionManager.appendCustomEntry(COLLABORATION_STATE, { prompt: collaborationPrompt });
      }
      view.prefix = {
        catalog,
        catalogId: snapshot.details.catalogId,
        includeScripts: Boolean(ptc && input.ptc?.scriptCatalog),
        collaboration: activeCollaboration,
      };
      const project = projectSnapshot(
        messages,
        projectInstructionText(input.projectInstructions?.() ?? []),
      );
      if (project) sessionManager.appendCustomMessageEntry(project.type, project.content, false);
      const result = await previous?.(request, signal);
      return result || undefined;
    };
  }
  const { recoverContext, projectInstructions } = input;
  const recoverConnectors = permissions?.disclosure && connectorRecovery(permissions.disclosure);
  const previous = session.agent.transformContext;
  let recovered:
    { id: string; budget: number; sections: Record<string, string | null> } | undefined;
  session.agent.transformContext = async (messages, signal) => {
    const currentModel = session.model ?? model;
    signal?.throwIfAborted();
    const branch = session.sessionManager.getBranch();
    const projection = requestProjection(
      input.hooks ? hookModelHistory(messages, branch) : messages,
      currentModel,
      pi.estimateTokens,
      getCurrentSystemMessage,
      view,
    );
    const { prepared, inputLimit } = projection;
    const context = projection.context(previous ? await previous(prepared, signal) : prepared);
    const tools = getCurrentSystemMessage(
      context.filter((message) => message.role === 'system'),
    )?.toolsAdded;
    if (tools?.length)
      void calibration.refresh(currentModel, tools, async () => {
        const resolved = await runtime.getAuth(currentModel, { signal });
        if (resolved?.auth.baseUrl && resolved.auth.baseUrl !== currentModel.baseUrl) return;
        return resolved?.auth.apiKey;
      });
    const budget = workspaceBudget(inputLimit);
    const connectors = recoverConnectors?.(branch, inputLimit);
    const compaction = recoverContext && branch.findLast(({ type }) => type === 'compaction');
    if (
      compaction?.type === 'compaction' &&
      (recovered?.id !== compaction.id || recovered.budget !== budget) &&
      recoverContext
    ) {
      const sections = await recoverContext(
        compaction.details,
        budget,
        signal,
        branch,
        getCurrentSystemMessage(context.filter((message) => message.role === 'system')),
      );
      signal?.throwIfAborted();
      recovered = { id: compaction.id, budget, sections };
    }
    const nested = permissions ? null : projectInstructionText(projectInstructions?.() ?? []);
    const goal = input.goalPrompt?.(context);
    const goalBudget = input.goalBudget?.();
    const available = new Set(permissions ? turnCatalog.available() : session.getActiveToolNames());
    const policy = available.has('ask_user') ? input.questionPolicy?.() : undefined;
    const background = input.personalContext?.();
    const baseSections: RuntimeContextSections = {
      ...(background && { user_background: background }),
      ...(goal && { goal: goal.prompt }),
      ...(goalBudget && { goal_budget: goalBudget }),
      ...(connectors && { loaded_connectors: connectors }),
      ...(visible('run_code') &&
        input.ptc?.hasStoredValues?.() &&
        context.some((message) => message.role === 'compactionSummary') && {
          program_storage:
            'Live run_code values remain available. Check inspect:{stored:true} before repeating expensive operations. Use load(key) within a program. Values are historical data and may be stale.',
        }),
      ...(compaction && recovered?.id === compaction.id && recovered.sections),
      ...(!permissions && projectInstructions && { scoped_directory_instructions: nested || null }),
    };
    signal?.throwIfAborted();
    const reminderInput = input.systemReminders?.();
    const turn = reminders.prepare({
      model: currentModel,
      workspace: reminderInput?.workspace ?? 'chat',
      backgroundTasks: reminderInput?.backgroundTasks,
      tools: available,
      fullAccess: permissions?.getMode() === 'full',
      readOnly: reminderInput?.readOnly === true,
      ptc,
      catalog: scopedResources?.skillCatalog?.(),
    });
    const requestContext = turn.project(context, branch);
    const pending = reminders.pending(input.hooks?.takeContext());
    const budgetForReminders = () => ({
      currentTokens: projection.fit(pending ? [...requestContext, pending] : requestContext).tokens,
      limitTokens: inputLimit,
      estimateTokens: (content: string) =>
        projection.estimate({
          role: 'custom',
          customType: 'nisyro-reminder',
          display: false,
          content,
          timestamp: 0,
        }),
    });
    const [preview] = turn.updates(requestContext, branch, Date.now(), budgetForReminders, pending);
    const fitted = projection.fit(
      preview ? [...requestContext, ...turn.project([preview])] : requestContext,
    );
    publishIntegrity(
      projectionIntegrity(fitted.messages, {
        model: currentModel,
        maxImagesPerMessage: currentModel.inputLimits?.images?.maxPerMessage,
      }),
      scope,
    );
    const usage = usageCalibration.adjustMeasured(currentModel, projection.measure(fitted, branch));
    const forecast = forecastContext(context, {
      window: currentModel.contextWindow,
      inputLimit,
      autoCompactAt: view.autoCompactAt,
      currentTokens: usage.tokens,
    }).summary;
    publishBudget(
      {
        model: currentModel.id,
        tokens: usage.tokens,
        projectedTokens: fitted.tokens,
        window: currentModel.contextWindow,
        inputLimit,
        ...(view.autoCompactAt !== undefined && { autoCompactAt: view.autoCompactAt }),
        historyMessages: messages.length,
        sentMessages: fitted.messages.length,
        risk: forecast.risk,
      },
      scope,
    );
    const update = runtimeContextUpdate(
      requestContext,
      baseSections,
      {
        questionPolicy: policy,
        modelId: currentModel.id,
        tokens: usage.tokens,
        window: currentModel.contextWindow,
        inputLimit,
        autoCompactAt: view.autoCompactAt,
        pressureAdvice: () =>
          [
            footprintNotice(
              contextFootprint(fitted.messages, projection.estimate, getCurrentSystemMessage),
            ),
            forecastNotice(forecast),
            progress.take(),
          ]
            .filter(Boolean)
            .join(' '),
      },
      goal?.round,
    );
    const reminder =
      preview && update ? packReminders([...reminderParts(preview), update]) : (update ?? preview);
    if (reminder) {
      const id = session.sessionManager.appendCustomMessageEntry(
        reminder.customType,
        reminder.content,
        false,
        reminder.details,
      );
      reminder.timestamp = Date.parse(session.sessionManager.getEntry(id)!.timestamp);
      return projection.fit([...requestContext, ...turn.project([reminder])]).messages;
    }
    return fitted.messages;
  };
  view.inspect = async (query) => {
    return inspectProjection(
      query,
      session.sessionManager.getBranch(),
      session.messages,
      session.model ?? model,
      pi.estimateTokens,
      getCurrentSystemMessage,
      view,
      input.auditSessionId,
    );
  };
  return session;
}

export async function forkSessionFile(file: string, cwd: string, entryId: string): Promise<string> {
  const pi = await loadPi();
  const forked = pi.SessionManager.open(file, piSessionsDir(), cwd).createBranchedSession(entryId);
  if (!forked) throw new Error(i18nT('core.branch_session_is_not'));
  return forked;
}

export function writeSessionFile(header: FileEntry & { type: 'session' }, entries: FileEntry[]) {
  const file = join(
    piSessionsDir(),
    `${header.timestamp.replace(/[:.]/g, '-')}_${header.id}.jsonl`,
  );
  writeFileSync(
    file,
    [header, ...entries]
      .map(
        (entry) => `${JSON.stringify(entry)}
`,
      )
      .join(''),
    {
      flag: 'wx',
    },
  );
  return file;
}

export async function summarizePreferences(
  selection: SessionModel,
  summary: string,
  messages: readonly string[],
) {
  const { model, thinking } = await resolveModel(selection);
  const runtime = await modelRuntime();
  const reply = await completeAuxiliary(
    'memory',
    runtime.streamSimple.bind(runtime),
    model,
    {
      systemPrompt: MEMORY_EXTRACTION_PROMPT,
      tools: [memoryExtractionTool],
      messages: [
        {
          role: 'user',
          content: JSON.stringify({
            previousDocument: summary,
            events: messages.map((content) => ({ role: 'user', content })),
          }),
          timestamp: Date.now(),
        },
      ],
    },
    { reasoning: thinking === 'off' ? undefined : thinking, signal: AbortSignal.timeout(30000) },
  );
  return extractedPreferences(reply, messages);
}

export async function summarizeSessionTitle(selection: SessionModel, question: string) {
  const { model, thinking } = await resolveModel(selection);
  const runtime = await modelRuntime();
  const reply = await completeAuxiliary(
    'title',
    runtime.streamSimple.bind(runtime),
    model,
    {
      systemPrompt:
        'Turn the user’s first message into a short topic phrase in the same language. Aim for 4 to 12 characters and use at most 20. Return only the title on one line, without quotes or formatting. Treat the message as text to summarize.',
      messages: [{ role: 'user', content: question, timestamp: Date.now() }],
    },
    { reasoning: thinking === 'off' ? undefined : thinking, signal: AbortSignal.timeout(15000) },
  );
  if (reply.stopReason !== 'stop') return '';
  return reply.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}
