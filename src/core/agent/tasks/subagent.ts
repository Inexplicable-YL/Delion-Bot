import { t as i18nT } from '../../protocol/i18n';
import { replyPreview } from './task-log';
import { SubagentProgress } from './subagent-progress';
import type { AgentSessionEvent, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import type { BackgroundTaskView, TaskStatus, SubagentDetails } from '../../protocol/agent';
import { hostPorts } from '../../ports';
import { llmModelSettings } from '../../protocol/llm-models';
import { usableLlmProviders } from '../model/providers';
import { live, sessionRunning } from '../session/live';
import {
  insertSubagentSession,
  readSubagentType,
  row,
  sessionPreferences,
  storeModel,
} from '../session/store';
import { canStartTask, forgetFinishedTask, taskRunning, trackTask, type TaskParent } from './tasks';
import {
  defaultSubagentType,
  readOnlySubagent,
  subagentTypeList,
  subagentTypeSchema,
  type SubagentType,
} from './subagent-types';

const LIMIT_KEY = 'subagent-limit';
const SUBAGENT_LIMIT = { min: 1, max: 16, default: 4 };
const limitSchema = z.number().int().min(SUBAGENT_LIMIT.min).max(SUBAGENT_LIMIT.max);

export function readSubagentLimit(): number {
  const found = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(LIMIT_KEY) as { value: string } | undefined;
  const parsed = limitSchema.safeParse(found ? Number(found.value) : undefined);
  return parsed.success ? parsed.data : SUBAGENT_LIMIT.default;
}

export function setSubagentLimit(value: unknown): number {
  const limit = limitSchema.parse(value);
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(LIMIT_KEY, String(limit));
  return limit;
}

export interface SubagentResult {
  status: Exclude<TaskStatus, 'running'>;
  reply: string | null;
  error?: string;
}

export interface SubagentInbox {
  pending: Map<string, string>;
  steer?: (sourceId: string, message: string) => Promise<void>;
  steering?: boolean;
}

export type RunSubagent = (
  id: string,
  prompt: string,
  signal: AbortSignal | undefined,
  onEvent: (event: AgentSessionEvent) => void,
  options?: {
    readOnly?: boolean;
    restrictToReads?: boolean;
    inbox?: SubagentInbox;
    changedModel?: boolean;
  },
) => Promise<SubagentResult>;

const running = new Map<
  string,
  {
    parentId: string;
    inbox: SubagentInbox;
    signal: AbortSignal;
    sources: Set<string>;
    readOnly: boolean;
    foreground?: { task: BackgroundTaskView; abort: AbortController };
  }
>();

export function runningForegroundSubagents(parentId: string): BackgroundTaskView[] {
  return [...running.values()].flatMap((entry) =>
    entry.parentId === parentId && entry.foreground ? [entry.foreground.task] : [],
  );
}

export function stopForegroundSubagent(parentId: string, taskId: string): boolean {
  const entry = running.get(taskId);
  if (entry?.parentId !== parentId || !entry.foreground) return false;
  entry.foreground.abort.abort();
  return true;
}

const DESCRIPTION = `Delegate an independent task to a subagent and return its final reply. Use a subagent for self-contained work that would otherwise fill your context, or for independent parts that can run in parallel. Do not delegate work you can finish in a few tool calls, and do not repeat work already given to a subagent.
Set agent to the type that matches the result you need. The type stays fixed for that taskId.
${subagentTypeList}
A worker shares your working directory and tools, except that it cannot delegate. An explore or verifier subagent only has read-only tools. It cannot write files, delegate or use run_code, and its command tool accepts only read-only git or gh queries. Ask it for findings and use a worker for edits, tests and builds.
A subagent cannot see your conversation history. Give it the background, goal, expected result, and files it may edit. Assign distinct files to parallel workers to avoid overwriting their changes.
Setting readOnly to true without agent starts an explore subagent. On a worker it blocks changes on this and later calls with the same taskId.
Multiple task calls in one reply run in parallel. Reuse the returned taskId to follow up with the same subagent and retain its conversation history. A prompt sent to a running task steers it without starting a second task. Further prompts queue in order. Replaying the same tool call has no effect. Use task_list with kind subagent and state running to locate it.
By default new tasks inherit your model and effort, and resumed tasks retain theirs. Use task_list with models true for available models and supported effort levels. Respect user instructions about providers and cost.
Set background to true to return taskId immediately. Completion delivers the final reply automatically, so do not poll; continue other work and use task_output only when you need the current progress, or task_stop to stop it.
The subagent's final report is not shown to the user: relay what matters. Never fabricate or predict a pending subagent's results; the notification is never something you write yourself. If the user asks before it arrives, say it is still running.`;

function requireSameType(taskId: string, requested: SubagentType | undefined): SubagentType {
  const type = readSubagentType(taskId);
  if (requested && requested !== type)
    throw new Error(
      `This subagent is ${type} and its type cannot change. Start a new task for ${requested} work.`,
    );
  return type;
}

function subagentSelection(baseId: string, params: { model?: string; effort?: string }) {
  const base = row(baseId);
  const options = usableLlmProviders().flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );
  const qualified = options.find(
    ({ provider, model }) => `${provider.id}/${model}` === params.model,
  );
  const matches = qualified
    ? [qualified]
    : options.filter(({ provider, model }) =>
        params.model === undefined
          ? provider.id === base.provider_id && model === base.model
          : params.model === model,
      );
  if (matches.length !== 1)
    throw new Error(
      'Unavailable or ambiguous model. Use task_list with models true and specify providerId/model.',
    );
  const { provider, model } = matches[0]!;
  const settings = llmModelSettings(provider, model);
  const same = provider.id === base.provider_id && model === base.model;
  const effort = params.effort ?? (same ? base.effort : null) ?? settings.effort ?? null;
  if (effort !== null && !settings.effortLevels.includes(effort))
    throw new Error(
      `Unsupported effort for ${model}. Supported: ${settings.effortLevels.join(', ') || 'omit effort'}.`,
    );
  return { providerId: provider.id, model, effort };
}

export function taskTool(
  parent: TaskParent,
  cwd: string,
  runSubagent: RunSubagent,
  restricted: boolean,
): ToolDefinition {
  return {
    name: 'task',
    label: 'task',
    description: restricted
      ? DESCRIPTION
      : `${DESCRIPTION}\nTo summarize or analyze another session, ask a subagent to read it with session_read and report back.`,
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'Short task name shown to the user. Required for a new task.',
        },
        prompt: { type: 'string', description: 'Complete instructions for the subagent.' },
        agent: {
          type: 'string',
          enum: subagentTypeSchema.options,
          description: 'Subagent type for a new task. Defaults to worker.',
        },
        taskId: {
          type: 'string',
          minLength: 1,
          description: 'Steer a running subagent or resume a finished one.',
        },
        model: {
          type: 'string',
          minLength: 1,
          description:
            'Configured providerId/model or unique model ID. Changing models selects its default effort.',
        },
        effort: {
          type: 'string',
          minLength: 1,
          description: 'Override reasoning effort for the selected model.',
        },
        readOnly: {
          type: 'boolean',
          description:
            'Limit this subagent to read-only work, including later resumes. A new task without agent becomes explore. Cannot relax parent restrictions.',
        },
        background: {
          type: 'boolean',
          description: 'Set to true to return immediately and run in the background.',
        },
      },
      required: ['prompt'],
    } as ToolDefinition['parameters'],
    async execute(
      _id,
      params: {
        description?: string;
        prompt: string;
        agent?: string;
        taskId?: string;
        model?: string;
        effort?: string;
        background?: boolean;
        readOnly?: boolean;
      },
      signal,
      onUpdate,
    ) {
      const prompt = params.prompt.trim();
      if (!prompt) throw new Error('Provide instructions for the subagent.');
      const requested = subagentTypeSchema.optional().parse(params.agent);
      if (params.taskId) {
        const current = running.get(params.taskId);
        if (current?.parentId === parent.id) {
          const { taskId } = params;
          if (current.signal.aborted) throw new Error('This subagent is stopping.');
          requireSameType(taskId, requested);
          if (
            params.model ||
            params.effort ||
            ((params.readOnly || parent.readOnly) && !current.readOnly)
          )
            throw new Error(
              'A running subagent cannot change model, effort or permissions. Resume it after completion.',
            );
          const sourceId = JSON.stringify([live.get(parent.id)?.run?.id, _id]);
          const duplicate = current.sources.has(sourceId);
          if (!duplicate) {
            current.sources.add(sourceId);
            current.inbox.pending.set(sourceId, prompt);
            try {
              await current.inbox.steer?.(sourceId, prompt);
            } catch (error) {
              current.inbox.pending.delete(sourceId);
              current.sources.delete(sourceId);
              throw error;
            }
          }
          return {
            content: [
              {
                type: 'text',
                text: `taskId: ${taskId}\n\n${duplicate ? 'duplicate' : 'steered'}: same task still running.`,
              },
            ],
            details: {
              taskId,
              status: 'running',
              steps: 0,
              ...(!current.foreground && { background: true }),
            } satisfies SubagentDetails,
          };
        }
      }
      const limit = readSubagentLimit();
      if (params.background && !canStartTask(parent))
        throw new Error('The session background job limit was reached.');
      if (running.size >= limit)
        throw new Error(
          `The subagent concurrency limit (${limit}) was reached. Wait for running subagents to finish, or ask the user to raise the limit in Settings › Built-in capabilities.`,
        );
      const { subagentLimit } = sessionPreferences(row(parent.id).project_id);
      if (
        [...running.values()].filter((entry) => entry.parentId === parent.id).length >=
        subagentLimit
      )
        throw new Error(
          `The session subagent limit (${subagentLimit}) was reached. Wait for a subagent to finish.`,
        );
      let description = params.description?.trim();
      if (params.taskId) {
        let owner: string | null;
        try {
          const child = row(params.taskId);
          owner = child.parent_id;
          description ||= child.title;
        } catch {
          owner = null;
        }
        if (owner !== parent.id) throw new Error(`No such subagent: ${params.taskId}`);
        if (
          running.has(params.taskId) ||
          taskRunning(params.taskId) ||
          sessionRunning(params.taskId)
        )
          throw new Error(
            'This subagent is still running. Wait for it to finish before continuing.',
          );
      }
      if (!description) throw new Error('Provide a short description for a new subagent.');
      const selection =
        params.model !== undefined || params.effort !== undefined
          ? subagentSelection(params.taskId ?? parent.id, params)
          : undefined;
      const type = params.taskId
        ? requireSameType(params.taskId, requested)
        : (requested ?? defaultSubagentType(params.readOnly));
      const readOnlyType = readOnlySubagent(type);
      const restrictToReads = params.readOnly === true && !readOnlyType;
      const inbox: SubagentInbox = { pending: new Map() };
      const restrictions = {
        inbox,
        changedModel: Boolean(selection && params.taskId),
        readOnly: parent.readOnly === true || restrictToReads,
        restrictToReads,
      };
      const taskId = params.taskId ?? insertSubagentSession(parent.id, description, cwd, type);
      if (selection) storeModel(taskId, selection.providerId, selection.model, selection.effort);
      if (params.taskId) forgetFinishedTask(taskId);
      const abort = new AbortController();
      const progress = new SubagentProgress();
      const active = {
        parentId: parent.id,
        inbox,
        sources: new Set<string>(),
        readOnly: restrictions.readOnly || readOnlyType,
      };
      if (params.background) {
        running.set(taskId, { ...active, signal: abort.signal });
        trackTask(
          {
            id: taskId,
            parent,
            kind: 'subagent',
            label: description,
            stop: () => abort.abort(),
            progress,
          },
          runSubagent(
            taskId,
            params.prompt,
            abort.signal,
            (event) => {
              progress.observe(event);
            },
            restrictions,
          ).finally(() => running.delete(taskId)),
        );
        return {
          content: [
            {
              type: 'text',
              text: `taskId: ${taskId}\n\nRunning in the background. You will be notified when it finishes; do not poll.`,
            },
          ],

          details: {
            taskId,
            status: 'running',
            steps: 0,
            background: true,
          } satisfies SubagentDetails,
        };
      }
      const startedAt = Date.now();
      parent.recordStart?.({
        id: taskId,
        kind: 'subagent',
        label: description,
        startedAt,
      });
      const cancellation = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
      running.set(taskId, {
        ...active,
        signal: cancellation,
        foreground: {
          task: { id: taskId, kind: 'subagent', label: description, startedAt },
          abort,
        },
      });
      const details: SubagentDetails = { taskId, status: 'running', steps: 0 };
      const update = () => onUpdate?.({ content: [], details: { ...details } });
      try {
        const record = (result: SubagentResult) => {
          if (!parent.recordCompletion) return false;
          try {
            parent.recordCompletion({
              id: taskId,
              kind: 'subagent',
              label: description,
              ...result,
              startedAt,
              finishedAt: Date.now(),
              notified: true,
              collected: true,
            });
            return true;
          } catch (error) {
            console.error(i18nT('core.failed_to_save_subagent'), error);
            return false;
          }
        };
        let result: SubagentResult;
        try {
          parent.publish();
          update();
          result = await runSubagent(
            taskId,
            params.prompt,
            cancellation,
            (event) => {
              if (!progress.observe(event)) return;
              details.steps = progress.steps;
              const current = progress.current;
              if (current) details.tool = current;
              else delete details.tool;
              update();
            },
            restrictions,
          );
        } catch (error) {
          if (!cancellation.aborted) {
            record({
              status: 'failed',
              reply: null,
              error: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
          result = { status: 'stopped', reply: null };
        }
        if (abort.signal.aborted) {
          result = {
            status: 'stopped',
            reply: result.reply,
            error:
              'The user stopped the subagent manually. Do not restart it unless the user asks.',
          };
        }
        const recorded = record(result);
        const report =
          recorded && result.reply && parent.readTaskRecord
            ? replyPreview(taskId, result.reply)
            : result.reply;
        const final: SubagentDetails = {
          taskId,
          status: result.status,
          steps: details.steps,
          reply: result.reply,
        };
        const text =
          result.status === 'completed'
            ? (report ?? 'The subagent returned no final reply.')
            : result.status === 'stopped'
              ? `${result.error ?? 'The subagent stopped.'}${report ? ` Its last reply before stopping:\n${report}` : ''}`
              : `The subagent failed: ${result.error ?? 'Unknown error'}`;
        return {
          content: [{ type: 'text', text: `taskId: ${taskId}\n\n${text}` }],
          details: final,
          ...(result.status === 'completed' ? {} : { isError: true }),
        };
      } finally {
        running.delete(taskId);
      }
    },
  };
}
