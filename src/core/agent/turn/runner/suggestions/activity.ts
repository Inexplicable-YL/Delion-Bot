import type { TaskFacts, CommandFacts } from '../../../tools/execution-facts';
export interface Observation {
  name: string;
  outcome: 'ok' | 'error' | 'unfinished';
  path?: string;
  nested?: boolean;
  command?: CommandFacts;
  outputRef?: string;
  programRef?: string;
  callsComplete?: boolean;
  callOffset?: number;
}
export interface Activity {
  operations: readonly Observation[];
  tasks: ReadonlyMap<string, TaskFacts>;
  running?: ReadonlyMap<string, number>;
  repeats?: number;
  finalRound?: boolean;
  partialHistory?: boolean;
}
export type OperationKind =
  | 'inspection'
  | 'modification'
  | 'program'
  | 'command'
  | 'background'
  | 'discovery'
  | 'request'
  | 'other';
export function kindOf(name: string): OperationKind {
  switch (name) {
    case 'read':
    case 'ls':
    case 'find':
    case 'grep':
    case 'glob':
    case 'search':
    case 'session_read':
    case 'recall_output':
      return 'inspection';
    case 'write':
    case 'edit':
    case 'delete':
    case 'mkdir':
    case 'apply_patch':
    case 'save_run_code_script':
      return 'modification';
    case 'run_code':
      return 'program';
    case 'bash':
    case 'command':
      return 'command';
    case 'task':
    case 'task_list':
    case 'task_output':
    case 'task_stop':
    case 'subagent':
      return 'background';
    case 'tool_search':
    case 'read_skill':
    case 'session_search':
      return 'discovery';
    case 'ask_user':
      return 'request';
    default:
      return 'other';
  }
}
function distinctPath(input: string | undefined) {
  if (!input || input.length > 4096 || input.endsWith('?') || /\p{Cc}/u.test(input)) return;
  return input;
}
export function inspectActivity(input: Activity) {
  const { operations, tasks, running } = input;
  const changed = new Map<string, number>();
  const inspected = new Set<string>();
  const unconfirmed = new Set<string>();
  const failingPaths = new Map<string, number>();
  const taskIds = new Set<string>();
  const clearFailures = new Set<number>();
  const readFailures = new Map<string, number[]>();
  let edits = 0;
  let lastEdit = -1;
  let lastCommand = -1;
  let lastExit = -1;
  let lastFailed = -1;
  let lastTimeout = -1;
  let uncertainEffects = 0;
  let uncertainReads = 0;
  let uncertainPrograms = 0;
  let unfinishedQuestion = false;
  let repeatedInspection = 0;
  let repeatedFailure = 0;
  let longestFailure = 0;
  let consecutiveInspections = 0;
  let lastFailureKind: OperationKind | undefined;
  let nestedFailures = 0;
  let commands = 0;
  const groups = new Map<OperationKind, number>();
  const failures: number[] = [];
  const unknown: number[] = [];
  for (const [index, op] of operations.entries()) {
    const kind = kindOf(op.name);
    groups.set(kind, (groups.get(kind) ?? 0) + 1);
    const path = distinctPath(op.path);
    const command = op.command;
    const background = command?.taskId;
    if (background) taskIds.add(background);
    if (op.callsComplete === false) uncertainPrograms++;
    const error = op.outcome === 'error' || command?.timedOut || !!command?.exitCode;
    const ok = op.outcome === 'ok' && !error;
    if (error) {
      failures.push(index);
      if (op.nested) nestedFailures++;
      if (path) failingPaths.set(path, index);
      if (kind === 'inspection' && path) {
        const entries = readFailures.get(path) ?? [];
        entries.push(index);
        readFailures.set(path, entries);
      }
      repeatedFailure = kind === lastFailureKind ? repeatedFailure + 1 : 1;
      lastFailureKind = kind;
      longestFailure = Math.max(repeatedFailure, longestFailure);
    } else {
      repeatedFailure = 0;
      lastFailureKind = undefined;
    }
    if (op.outcome === 'unfinished') {
      unknown.push(index);
      if (kind === 'request') unfinishedQuestion = true;
      else if (kind === 'inspection' || kind === 'discovery') uncertainReads++;
      else uncertainEffects++;
    }
    if (kind === 'command') {
      commands++;
      if (!background || error) {
        lastCommand = index;
        if (command?.timedOut) lastTimeout = index;
        if (error) lastFailed = index;
        if (ok && command?.exitCode === 0) lastExit = index;
      }
    }
    if (kind === 'modification' && ok) {
      edits++;
      lastEdit = index;
      if (path) {
        changed.set(path, index);
        unconfirmed.add(path);
        inspected.delete(path);
      }
    }
    if (kind === 'inspection' || kind === 'discovery') {
      consecutiveInspections++;
      if (ok && path && op.name === 'read') {
        if (inspected.has(path)) repeatedInspection++;
        inspected.add(path);
        unconfirmed.delete(path);
        for (const failed of readFailures.get(path) ?? [])
          if (operations[failed]?.name === 'read') clearFailures.add(failed);
        readFailures.delete(path);
        if (failingPaths.has(path) && clearFailures.has(failingPaths.get(path)!))
          failingPaths.delete(path);
      }
    } else if (kind !== 'program') consecutiveInspections = 0;
  }
  const active = new Set<string>();
  const stopping = new Set<string>();
  const taskErrors = new Set<string>();
  const unknownTasks = new Set<string>();
  for (const [id, status] of tasks) {
    if (
      status.status === 'failed' ||
      status.status === 'stopped' ||
      status.timedOut ||
      status.exitCode
    )
      taskErrors.add(id);
    else if (status.status === 'stopping') stopping.add(id);
    else if (status.status === 'running') active.add(id);
  }
  for (const id of taskIds) if (!tasks.has(id) && !running?.has(id)) unknownTasks.add(id);
  if (running) {
    for (const id of running.keys()) {
      if (!stopping.has(id)) active.add(id);
      taskErrors.delete(id);
    }
    for (const id of active)
      if (!running.has(id)) {
        active.delete(id);
        unknownTasks.add(id);
      }
  }
  return {
    groups,
    edits,
    changed,
    inspected,
    unconfirmed,
    failingPaths,
    lastEdit,
    lastCommand,
    lastExit,
    lastFailed,
    lastTimeout,
    commands,
    uncertainEffects,
    uncertainReads,
    uncertainPrograms,
    unfinishedQuestion,
    repeatedInspection,
    consecutiveInspections,
    longestFailure,
    nestedFailures,
    failures: failures.filter((i) => !clearFailures.has(i)),
    unknown,
    active,
    stopping,
    taskErrors,
    unknownTasks,
  };
}
export type Observations = ReturnType<typeof inspectActivity>;
