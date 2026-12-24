import { incompleteProgram } from './program-history';
import { ActivityRecords } from './activity-records';
import { isMissingToolResult, ToolBatch } from '../session/repair';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import {
  TASK_NOTICE,
  noticeFacts,
  mergeTaskFacts,
  failedExecution,
  programFacts,
  toolFacts,
  type TaskFacts,
  type ExecutionFacts,
} from '../tools/execution-facts';
import { hasResultHistory, resultRef } from './result-history';
import { splitMeta } from '../session/message-input';
import { summaryFileLists } from './summary-fidelity';

export const fileLists = z.object({
  modifiedFiles: z.array(z.string()),
  readFiles: z.array(z.string()),
});

const fileTools = new Set(['read', 'write', 'edit', 'delete']);
function executionSummary(name: string, facts: ExecutionFacts | undefined) {
  if (name === 'command' && facts?.command) {
    const { exitCode, timedOut, taskId } = facts.command;
    return [
      exitCode != null && 'exit=' + exitCode,
      timedOut && 'timed out',
      taskId && 'task=' + JSON.stringify(excerpt(taskId, 96)),
    ]
      .filter(Boolean)
      .join(' ');
  }
  if ((name === 'task' || name === 'task_output' || name === 'task_list') && facts?.task) {
    const { taskId, status, kind, exitCode, timedOut, errorCode } = facts.task;
    return [
      kind,
      JSON.stringify(excerpt(taskId, 96)),
      status,
      exitCode != null && 'exit=' + exitCode,
      timedOut && 'timed out',
      errorCode,
    ]
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

export function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const head = Math.floor((limit - 3) / 2);
  const tail = limit - 3 - head;
  return (
    text.slice(0, head).replace(/[\ud800-\udbff]$/, '') +
    '...' +
    text.slice(-tail).replace(/^[\udc00-\udfff]/, '')
  );
}

export function activityCheckpoint(
  messages: readonly AgentMessage[],
  earlier: readonly AgentMessage[] = [],
  budget = 3000,
) {
  let batch: ToolBatch | undefined;
  const changes = new Map<string, string>();
  const records = new ActivityRecords();
  const unknown = (name: string, path: unknown) => {
    const target = typeof path === 'string' ? ' ' + JSON.stringify(excerpt(path, 256)) : '';
    records.add(
      'outcome unknown; verify before retrying: ' + excerpt(name, 100) + target,
      'unknown',
    );
  };
  const finishBatch = () => {
    if (!batch) return;
    for (const call of batch.pending.values())
      unknown(call.name, fileTools.has(call.name) ? call.arguments.path : undefined);
    batch = undefined;
  };
  const tasks = new Map<string, { facts: TaskFacts; source?: string }>();
  const observeTask = (task: TaskFacts, source?: string) => {
    const previous = tasks.get(task.taskId);
    const facts = mergeTaskFacts(previous?.facts, task);
    if (
      previous &&
      facts === previous.facts &&
      (previous.source || !source || task.status !== facts.status)
    )
      return;
    const ref = source ?? (previous?.facts.status === facts.status ? previous.source : undefined);
    tasks.set(task.taskId, { facts, source: ref });
    records.add(
      ['task', executionSummary('task', { task: facts }), ref].filter(Boolean).join(' '),
      failedExecution({ task: facts })
        ? 'failure'
        : facts.status === 'completed'
          ? 'observation'
          : 'change',
      'task:' + task.taskId,
    );
  };
  const refreshTasks = (page: TaskFacts[]) => {
    for (const task of page) if (tasks.has(task.taskId)) observeTask(task);
  };
  for (let index = -earlier.length; index < messages.length; index++) {
    const message = index < 0 ? earlier[earlier.length + index]! : messages[index]!;
    if (message.role === 'user') {
      finishBatch();
      records.beginTurn();
    }
    const file = (name: string, path: string, source?: string) => {
      const label = name + ' ' + JSON.stringify(excerpt(path, 256));
      records.add(
        source ? label + ' ' + source : label,
        name === 'read' ? 'observation' : 'change',
        label,
      );
      if (index < 0) return;
      if (name === 'read' && changes.has(path)) return;
      changes.delete(path);
      changes.set(path, name);
    };
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content.find((block) => block.type === 'text')?.text;
      if (text)
        for (const image of splitMeta(text).meta.images ?? [])
          records.add('image ' + JSON.stringify(excerpt(image.name, 256)));
    }
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') finishBatch();
    if (message.role === 'assistant') {
      finishBatch();
      batch = new ToolBatch(message);
    }
    if (message.role === 'custom' && message.customType === TASK_NOTICE) {
      const notice = noticeFacts(message.details);
      if (notice) observeTask(notice);
    }
    if (message.role === 'toolResult') {
      const call = batch?.pending.get(message.toolCallId);
      if (call && !batch?.accept(message)) continue;
      const path = call && fileTools.has(call.name) ? call.arguments.path : undefined;
      const direct = call && typeof path === 'string' ? { name: call.name, path } : undefined;
      if (isMissingToolResult(message)) {
        unknown(message.toolName, path);
        continue;
      }
      if (direct) {
        const source =
          direct.name === 'write' || direct.name === 'edit'
            ? 'recall_output input=true ref=' + resultRef(message)
            : undefined;
        if (message.isError)
          records.add(
            ['failed', direct.name, JSON.stringify(excerpt(direct.path, 256)), source]
              .filter(Boolean)
              .join(' '),
            'failure',
          );
        else file(direct.name, direct.path, source);
      }
      const name = message.toolName;
      const execution = toolFacts(name, message.details);
      const facts = executionSummary(name, execution);
      const programRef = name === 'run_code' ? resultRef(message) : undefined;
      if (programRef && incompleteProgram(message)) {
        records.add(
          [
            message.isError && 'failed',
            'run_code incomplete; verify effects before retrying;',
            'recall_output ref=' + programRef,
            'callOffset=0',
          ]
            .filter(Boolean)
            .join(' '),
          'unknown',
        );
      } else if (execution?.taskPage) {
        refreshTasks(execution.taskPage);
      } else if (execution?.task) {
        observeTask(
          execution.task,
          hasResultHistory(name) ? 'recall_output ref=' + resultRef(message) : undefined,
        );
      } else if (
        facts ||
        name === 'command' ||
        name === 'run_code' ||
        name === 'task_output' ||
        (message.isError && !direct)
      ) {
        const ref =
          hasResultHistory(name) && 'recall_output ref=' + (programRef ?? resultRef(message));
        records.add(
          [message.isError && 'failed', excerpt(name, 100), facts, ref].filter(Boolean).join(' '),
          message.isError || failedExecution(execution) ? 'failure' : 'observation',
        );
      } else if (name === 'task' || name === 'task_list') {
        records.add(name + ' result; verify current status with task_list');
      }
      const nested = name === 'run_code' ? programFacts(message.details) : undefined;
      for (const [callOffset, call] of (message.nestedCalls?.calls ?? []).entries()) {
        const path = call.arguments?.path;
        if (call.status === 'ok' && fileTools.has(call.name) && typeof path === 'string')
          file(
            call.name,
            path,
            programRef && (call.name === 'write' || call.name === 'edit')
              ? 'recall_output input=true ref=' + programRef + ' callOffset=' + callOffset
              : undefined,
          );
        const child = nested?.[call.id];
        const outcome = executionSummary(call.name, child);
        if (call.name === 'task_list' && child?.taskPage) refreshTasks(child.taskPage);
        if (
          child?.task &&
          (call.name === 'task' || call.name === 'task_list' || call.name === 'task_output')
        ) {
          observeTask(
            child.task,
            programRef && 'program ref=' + programRef + ' callOffset=' + callOffset,
          );
        } else if (outcome || call.status !== 'ok') {
          records.add(
            [
              'nested',
              excerpt(call.name, 100),
              call.status,
              outcome,
              programRef && 'program ref=' + programRef + ' callOffset=' + callOffset,
            ]
              .filter(Boolean)
              .join(' '),
            call.status !== 'ok' || failedExecution(child) ? 'failure' : 'observation',
          );
        }
      }
    }
    if (
      (message.role === 'toolResult' || message.role === 'user') &&
      Array.isArray(message.content)
    ) {
      const images = message.content.filter((block) => block.type === 'image');
      if (images.length)
        records.add(
          message.role +
            ' images: ' +
            images.length +
            ' ' +
            [...new Set(images.map((image) => image.mimeType))].join(', '),
        );
    }
  }
  finishBatch();
  return { text: records.render(budget), changes };
}

export function includeCheckpointFiles(
  files: { read: Set<string>; written: Set<string>; edited: Set<string> },
  changes: ReadonlyMap<string, string>,
  previousDetails: unknown,
  previousSummary = '',
) {
  const previous = fileLists.safeParse(previousDetails);
  files.read.clear();
  files.written.clear();
  files.edited.clear();
  if (previous.success) {
    for (const path of previous.data.modifiedFiles) files.edited.add(path);
    for (const path of previous.data.readFiles) files.read.add(path);
  } else {
    const { modified, read } = summaryFileLists(previousSummary);
    for (const path of modified.values) files.edited.add(path);
    for (const path of read.values) files.read.add(path);
  }
  for (const [path, name] of changes) {
    if (name === 'read' && (files.written.has(path) || files.edited.has(path))) continue;
    files.read.delete(path);
    files.written.delete(path);
    files.edited.delete(path);
    if (name === 'read') files.read.add(path);
    if (name === 'write') files.written.add(path);
    if (name === 'edit') files.edited.add(path);
  }
}
