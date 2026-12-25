import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import {
  programChecklist,
  readTodoResult,
  sameTodos,
  summarizeTodos,
  todoChanges,
  type TodoItem,
  type TodoResult,
} from '../../../protocol/todo';
import { splitMeta } from '../../session/message-input';
import { ToolBatch } from '../../session/repair';
import { isSteeringBoundary } from '../../stream/stream-steering';
import { reminderFingerprint } from './state';
import { renderTodoReminder } from './todo-content';
import { storedReminder, type ReminderMessage } from './batch';

export const todoReminderType = 'nisyro-reminder-todo-state';
export const todoCheckpointType = 'nisyro-todo-checkpoint';
const counter = z.int().nonnegative();
const checkpointData = z.strictObject({
  version: z.literal(1),
  boundary: z.string().min(1),
  source: z.string().min(1),
  position: counter,
  revision: z.string().min(1),
  iterations: counter,
  users: counter,
  sinceReminder: counter,
  sinceUserReminder: counter,
  level: counter,
  lastActive: z.boolean(),
  announced: z.boolean(),
});

const checkpoint = z.strictObject({
  data: checkpointData,
  fingerprint: z.string().min(1),
});
export const todoMarker = z.strictObject({
  version: z.literal(1),
  compact: z.boolean(),
  ptc: z.boolean(),
  revision: z.string().min(1),
  source: z.string().min(1),
  reason: z.enum(['active', 'cadence', 'recovered', 'settled']),
  level: z.int().nonnegative(),
  iterations: z.int().nonnegative(),
  users: z.int().nonnegative(),
  fingerprint: z.string().min(1),
});

export type TodoMarker = z.infer<typeof todoMarker>;

export function todoRevision(todos: readonly TodoItem[]) {
  return reminderFingerprint('todo_write', todos);
}

export function committedChecklist(message: Extract<AgentMessage, { role: 'toolResult' }>) {
  if (message.isError) return;
  if (message.toolName === 'todo_write') {
    const value = readTodoResult(message.details);
    return value?.source === message.toolCallId ? value : undefined;
  }
  if (message.toolName !== 'run_code' || !message.nestedCalls) return;
  const program = message.details;
  return programChecklist({
    calls: message.nestedCalls.calls,
    todoResult:
      program && typeof program === 'object' && 'todoResult' in program
        ? program.todoResult
        : undefined,
  });
}

function userInput(message: Extract<AgentMessage, { role: 'user' }>) {
  const text =
    typeof message.content === 'string'
      ? message.content
      : (message.content.find((block) => block.type === 'text')?.text ?? '');
  const { meta, scheduledInput } = splitMeta(text);
  return !scheduledInput && !meta.task;
}

export interface TodoSnapshot extends TodoResult {
  revision: string;
  writtenAt: string;
  entryId: string;
  summary: ReturnType<typeof summarizeTodos>;
  changes: ReturnType<typeof todoChanges>;
}

export interface TodoProgress {
  snapshot: TodoSnapshot;
  iterations: number;
  users: number;
  sinceReminder: number;
  sinceUserReminder: number;
  level: number;
  recovered: boolean;
  announced: boolean;
  lastActive: boolean;
}

function written(result: TodoResult, entry: SessionEntry, previous?: TodoProgress): TodoProgress {
  const before = previous?.snapshot.todos ?? [];
  const same = previous && sameTodos(before, result.todos);
  const summary = summarizeTodos(result.todos);
  return {
    snapshot: {
      ...result,
      summary,
      revision: todoRevision(result.todos),
      writtenAt: entry.timestamp,
      entryId: entry.id,
      changes: todoChanges(before, result.todos),
    },
    iterations: 0,
    users: 0,
    sinceReminder: previous?.sinceReminder ?? 0,
    sinceUserReminder: previous?.sinceUserReminder ?? 0,
    level: same ? previous.level : 0,
    recovered: false,
    announced: same ? previous.announced : false,
    lastActive: previous?.lastActive ?? false,
  };
}

export function validTodoEnvelope(message: {
  display: boolean;
  content: unknown;
  details?: unknown;
}) {
  if (message.display || typeof message.content !== 'string') return;
  const parsed = todoMarker.safeParse(message.details);
  if (!parsed.success) return;
  if (parsed.data.fingerprint !== reminderFingerprint(todoReminderType, message.content)) return;
  return parsed.data;
}

function acceptMarker(progress: TodoProgress, entry: ReminderMessage) {
  if (entry.customType !== todoReminderType) return;
  const marker = validTodoEnvelope(entry);
  if (!marker) return;
  if (
    marker.source !== progress.snapshot.entryId ||
    marker.revision !== progress.snapshot.revision ||
    marker.iterations !== progress.iterations ||
    marker.users !== progress.users ||
    marker.level !== progress.level + Number(marker.reason === 'cadence') ||
    (marker.reason === 'recovered') !== progress.recovered ||
    (marker.reason === 'cadence' && (!progress.announced || !progress.sinceReminder)) ||
    entry.content !== renderTodoReminder(progress, marker.reason, marker.ptc, marker.compact) ||
    (marker.reason === 'settled') !== (progress.snapshot.summary.active === 0)
  )
    return;
  progress.announced = true;
  progress.recovered = false;
  progress.lastActive = progress.snapshot.summary.active > 0;
  progress.level = marker.level;
  progress.sinceReminder = 0;
  progress.sinceUserReminder = 0;
}

function recoverChecklist(branch: readonly SessionEntry[]) {
  for (let index = branch.length - 1; index > 0; index--) {
    const item = branch[index]!;
    if (item.type === 'context_edit' || item.type === 'branch_summary') return;
    if (item.type !== 'custom' || item.customType !== todoCheckpointType) continue;
    const saved = checkpoint.safeParse(item.data);
    if (!saved.success) return;
    const { data, fingerprint } = saved.data;
    if (reminderFingerprint(todoCheckpointType, data) !== fingerprint) return;
    const boundary = branch[index - 1]!;
    if (
      boundary.type !== 'compaction' ||
      boundary.id !== data.boundary ||
      item.parentId !== boundary.id
    )
      return;
    if (data.position >= index - 1) return;
    const source = branch[data.position];
    if (
      source?.type !== 'message' ||
      source.id !== data.source ||
      source.message.role !== 'toolResult'
    )
      return;
    const result = committedChecklist(source.message);
    if (!result || todoRevision(result.todos) !== data.revision) return;
    const restored = written(result, source);
    if (!restored.snapshot.summary.active) return;
    const progress: TodoProgress = {
      ...restored,
      iterations: data.iterations,
      users: data.users,
      sinceReminder: data.sinceReminder,
      sinceUserReminder: data.sinceUserReminder,
      level: data.level,
      announced: data.announced,
      lastActive: data.lastActive,
      recovered: true,
    };
    return { progress, offset: index + 1 };
  }
}

export class TodoJournal {
  constructor(private readonly scope: 'history' | 'current' = 'history') {}
  private anchor?: SessionEntry;
  private length = 0;
  private batch?: ToolBatch;
  private current?: TodoProgress;
  private snapshots: TodoSnapshot[] = [];

  private reset() {
    this.current = undefined;
    this.snapshots = [];
    this.batch = undefined;
  }

  project(branch: readonly SessionEntry[]) {
    if (this.length && branch[this.length - 1] !== this.anchor) {
      this.reset();
      this.length = 0;
    }
    if (!this.length && this.scope === 'current') {
      const saved = recoverChecklist(branch);
      if (saved) {
        this.current = saved.progress;
        this.length = saved.offset;
      }
    }
    for (let index = this.length; index < branch.length; index++) this.record(branch[index]!);
    this.length = branch.length;
    this.anchor = branch.at(-1);
    return this.current && { ...this.current };
  }

  history() {
    return this.snapshots.slice();
  }

  checkpoint(branch: readonly SessionEntry[]) {
    const boundary = branch.at(-1);
    if (boundary?.type !== 'compaction') return;
    const progress = this.project(branch);
    if (!progress?.snapshot.summary.active) return;
    const { snapshot } = progress;
    const position = branch.findLastIndex((item) => item.id === snapshot.entryId);
    if (position < 0) return;
    const data: z.output<typeof checkpointData> = {
      version: 1,
      boundary: boundary.id,
      source: snapshot.entryId,
      position,
      revision: snapshot.revision,
      iterations: progress.iterations,
      users: progress.users,
      sinceReminder: progress.sinceReminder,
      sinceUserReminder: progress.sinceUserReminder,
      level: progress.level,
      lastActive: progress.lastActive,
      announced: progress.announced,
    };
    return { data, fingerprint: reminderFingerprint(todoCheckpointType, data) };
  }

  private record(entry: SessionEntry) {
    const progress = this.current;
    if (entry.type === 'context_edit' || entry.type === 'branch_summary') {
      this.reset();
      return;
    }
    if (entry.type === 'compaction') {
      this.batch = undefined;
      if (progress) progress.recovered = true;
      return;
    }
    if (entry.type === 'custom_message' && progress) {
      if (entry.customType === 'nisyro-goal-round') progress.sinceUserReminder++;
      const marker = storedReminder(entry, todoReminderType);
      if (marker) acceptMarker(progress, marker);
      return;
    }
    if (entry.type !== 'message') return;
    const message = entry.message;
    if (message.role === 'user') {
      this.batch = undefined;
      if (progress) {
        if (userInput(message)) progress.users++;
        progress.sinceUserReminder++;
      }
      return;
    }
    if (message.role === 'assistant') {
      this.batch = new ToolBatch(message);
      if (
        progress &&
        message.stopReason !== 'error' &&
        message.stopReason !== 'aborted' &&
        !isSteeringBoundary(message)
      ) {
        progress.iterations++;
        progress.sinceReminder++;
      }
      return;
    }
    if (message.role !== 'toolResult' || !this.batch?.accept(message)) return;
    const next = committedChecklist(message);
    if (!next) return;
    this.current = written(next, entry, progress);
    if (
      this.scope === 'history' &&
      (!progress || progress.snapshot.revision !== this.current.snapshot.revision)
    )
      this.snapshots.push(this.current.snapshot);
  }
}
