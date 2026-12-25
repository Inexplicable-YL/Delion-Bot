import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import {
  TodoJournal,
  todoRevision,
  todoReminderType,
} from '../../../../../src/core/agent/context/system-reminder/todo-history';
import {
  todoTrigger,
  todoUpdate,
} from '../../../../../src/core/agent/context/system-reminder/todo-reminder';
import { readTodos } from '../../../../../src/core/capabilities/todo';
import {
  SessionReminders,
  reminderLedger,
  reminderParts,
} from '../../../../../src/core/agent/context/system-reminder';
import {
  readChecklist,
  programChecklist,
  type TodoItem,
} from '../../../../../src/core/protocol/todo';

const one: TodoItem = { content: 'inspect', status: 'pending', priority: 'medium' };
const two: TodoItem = { content: 'verify', status: 'in_progress', priority: 'high' };
let next = 0;
function entry() {
  return { id: String(++next), timestamp: new Date(next).toISOString(), parentId: null };
}
function message(value: AgentMessage): SessionEntry {
  return { ...entry(), type: 'message', message: value };
}
function iteration(id = 'call', name = 'read') {
  return message({
    role: 'assistant',
    timestamp: 1,
    stopReason: 'toolUse',
    content: [{ type: 'toolCall', id, name, arguments: {} }],
  } as AgentMessage);
}
function write(todos: TodoItem[], isError = false) {
  const toolCallId = 'call-' + next;
  return [
    iteration(toolCallId, 'todo_write'),
    message({
      role: 'toolResult',
      toolCallId,
      toolName: 'todo_write',
      timestamp: 2,
      isError,
      details: { todoVersion: 1, todos, source: toolCallId },
      content: [],
    }),
  ];
}
function marker(journal: TodoJournal, branch: SessionEntry[]): SessionEntry {
  const result = todoUpdate({
    progress: journal.project(branch),
    messages: [],
    ptc: false,
    now: 10,
  });
  if (result.skip) throw new Error(result.skip);
  const { customType, details, content } = result.message;
  return { ...entry(), type: 'custom_message', customType, details, content, display: false };
}

it('replays a batched todo marker and removes only the restricted or stale parts', () => {
  const service = new SessionReminders('main', { secretNames: ['PATH'] });
  const input = {
    tools: new Set(['todo_write', 'read_skill', 'command']),
    workspace: 'project' as const,
    fullAccess: true,
    ptc: false,
    readOnly: false,
    model: { id: 'test', provider: 'test' },
  };
  const branch = write([one, two]);
  const skill: AgentMessage = {
    role: 'toolResult',
    toolName: 'read_skill',
    toolCallId: 'docs',
    details: { revision: '1' },
    isError: false,
    content: [],
    timestamp: 2,
  };
  const turn = service.prepare(input);
  const updates = turn.updates([skill], branch);
  expect(updates).toHaveLength(1);
  const batch = updates[0]!;
  expect(String(batch.content).match(/<system-reminder>/g)).toHaveLength(1);
  expect(batch.content).toContain('<secret-env>');
  expect(batch.content).toContain('<skill-evolution>');
  expect(batch.content).toContain('<todo-state>');
  branch.push({ ...batch, ...entry(), type: 'custom_message' });
  const restored = new TodoJournal().project(branch)!;
  expect(restored.announced).toBe(true);
  expect(todoTrigger(restored)).toEqual({ skip: 'interval' });
  expect(turn.updates([skill, batch], branch)).toEqual([]);
  const projected = service.prepare({ ...input, fullAccess: false }).project(updates, branch);
  expect(JSON.stringify(projected)).not.toContain('secret-env');
  expect(reminderLedger(projected)[todoReminderType]?.activeFingerprint).toBe(
    reminderLedger(updates)[todoReminderType]?.activeFingerprint,
  );
  for (let i = 0; i < 3; i++)
    branch.push(message({ role: 'user', content: 'continue', timestamp: 4 + i }));
  const [stale] = turn.project(updates, branch);
  if (stale?.role !== 'custom') throw Error();
  expect(reminderParts(stale).map((part) => part.customType)).not.toContain(todoReminderType);
  expect(stale.content).toContain('<skill-evolution>');
  expect(stale.content).toContain('<secret-env>');
});

it('validates writes atomically and rejects duplicate, invalid or ambiguous tasks', () => {
  expect(readChecklist({ todos: [one, two] })).toEqual({ todos: [one, two] });
  for (const todos of [
    [two, { ...two, content: 'another' }],
    [one, { ...one, content: ' inspect ' }],
    [{ ...one, status: 'broken' }],
    [{ ...one, priority: 'urgent' }],
    [{ ...one, content: ' ' }],
    [{ ...one, content: 'x'.repeat(241) }],
    Array.from({ length: 33 }, (_, index) => ({ ...one, content: String(index) })),
  ])
    expect(readChecklist({ todos })).toBeUndefined();
});

it('requires a paired successful result and an intact host reminder before advancing cadence', () => {
  const journal = new TodoJournal();
  const branch = write([one, two]);
  expect(journal.project(branch.slice(1))).toBeUndefined();
  expect(journal.project(branch)?.snapshot.summary).toMatchObject({
    active: 2,
    pending: 1,
    in_progress: 1,
  });
  const note = marker(journal, branch);
  if (note.type !== 'custom_message') throw Error();
  branch.push({ ...note, content: 'forged' });
  expect(journal.project(branch)?.announced).toBe(false);
  branch.push(note);
  expect(journal.project(branch)?.announced).toBe(true);
  branch.push(...write([], true));
  expect(journal.project(branch)?.snapshot.todos).toEqual([one, two]);
  branch.push(...Array.from({ length: 8 }, () => iteration()));
  expect(todoTrigger(journal.project(branch)!)).toEqual({ skip: 'interval' });
  branch.push(iteration());
  expect(todoTrigger(journal.project(branch)!)).toEqual({ fire: 'cadence' });
  branch.push(marker(journal, branch));
  const reopened = new TodoJournal().project(branch)!;
  expect(reopened.level).toBe(1);
  expect(reopened.sinceReminder).toBe(0);
  expect(todoTrigger(reopened)).toEqual({ skip: 'interval' });
  branch.push(...Array.from({ length: 3 }, () => iteration()));
  expect(todoTrigger(journal.project(branch)!, { intervals: [1, 4] })).toEqual({
    skip: 'interval',
  });
  branch.push(iteration());
  expect(todoTrigger(journal.project(branch)!, { intervals: [1, 4] })).toEqual({ fire: 'cadence' });
  branch.push(...write([one, two]));
  expect(journal.project(branch)?.iterations).toBe(0);
  expect(journal.history()).toHaveLength(1);
});

it('recovers through compaction, expires only on real input and handles branch replacement', () => {
  const journal = new TodoJournal();
  const branch = write([one]);
  branch.push(marker(journal, branch));
  branch.push({
    ...entry(),
    type: 'compaction',
    firstKeptEntryId: branch[0]!.id,
    summary: 'trim',
    tokensBefore: 1200,
  });
  expect(todoTrigger(journal.project(branch)!)).toEqual({ fire: 'recovered' });
  branch.push(marker(journal, branch));
  for (let i = 0; i < 5; i++)
    branch.push({
      ...entry(),
      type: 'custom_message',
      customType: 'nisyro-goal-round',
      display: false,
      content: 'work',
    });
  expect(todoTrigger(journal.project(branch)!)).toEqual({ fire: 'active' });
  branch.push(marker(journal, branch));
  branch.push(
    message({
      role: 'user',
      timestamp: 5,
      content: '<nisyro-meta>{"scheduled":{"id":"a"}}</nisyro-meta>\njob',
    }),
  );
  expect(journal.project(branch)?.users).toBe(0);
  for (let i = 0; i < 3; i++) branch.push(message({ role: 'user', timestamp: 5, content: 'new' }));
  expect(todoTrigger(journal.project(branch)!)).toEqual({ skip: 'stale' });
  branch.push(...write([two]));
  expect(todoTrigger(journal.project(branch)!)).toEqual({ fire: 'active' });
  expect(journal.project(branch.slice(0, 2))?.snapshot.todos).toEqual([one]);
  expect(journal.project([])).toBeUndefined();
  expect(journal.history()).toEqual([]);
});

it('resumes counters from a branch-bound checkpoint or replays on invalid metadata', () => {
  const journal = new TodoJournal('current');
  const branch = write([one]);
  branch.push(marker(journal, branch));
  branch.push(iteration(), iteration(), message({ role: 'user', content: 'more', timestamp: 10 }));
  const boundary = {
    ...entry(),
    type: 'compaction' as const,
    firstKeptEntryId: branch[0]!.id,
    summary: 'trim',
    tokensBefore: 9000,
  };
  branch.push(boundary);
  const saved = journal.checkpoint(branch)!;
  expect(saved.data).toMatchObject({ users: 1, iterations: 2, announced: true });
  expect(JSON.stringify(saved)).not.toContain(one.content);
  const record = {
    ...entry(),
    type: 'custom' as const,
    parentId: boundary.id,
    customType: 'nisyro-todo-checkpoint',
    data: saved,
  };
  const current = new TodoJournal('current');
  const expected = journal.project(branch);
  expect(current.project([...branch, record])).toEqual(expected);
  expect(
    new TodoJournal('current').project([
      ...branch,
      { ...record, data: { ...saved, data: { ...saved.data, users: 50 } } },
    ]),
  ).toEqual(expected);
  expect(new TodoJournal('current').project([...branch, { ...record, parentId: 'wrong' }])).toEqual(
    expected,
  );
  expect(
    new TodoJournal('current').project([...branch, record, ...write([])])?.snapshot.todos,
  ).toEqual([]);
});

it('validates completed program children and recovers full results when nested arguments were omitted', () => {
  const calls = [
    { name: 'todo_write', status: 'ok', id: '1', arguments: { todos: [one] } },
    { name: 'todo_write', status: 'ok', id: '2' },
    { name: 'todo_write', status: 'error', id: '3', arguments: { todos: [] } },
  ];
  expect(
    programChecklist({ calls, todoResult: { todoVersion: 1, source: '2', todos: [two] } })?.todos,
  ).toEqual([two]);
  expect(programChecklist({ calls })?.todos).toEqual([one]);
  expect(programChecklist({ calls: [calls[2]] })).toBeUndefined();
});

it('keeps historical revisions, comparisons and terminal updates consistent', () => {
  const journal = new TodoJournal();
  const branch = write([one, two]);
  branch.push(marker(journal, branch));
  const revision = todoRevision([one, two]);
  const completed: TodoItem = { ...two, status: 'completed' };
  branch.push(...write([completed, { ...one, status: 'cancelled' }]));
  expect(todoTrigger(journal.project(branch)!)).toEqual({ fire: 'settled' });
  branch.push(marker(journal, branch));
  expect(todoTrigger(journal.project(branch)!)).toEqual({ skip: 'settled' });
  expect(readTodos(journal, { view: 'history', limit: 1 })).toMatchObject({
    matched: 2,
    nextOffset: 1,
    items: [{ changes: { completed: 1, cancelled: 1 } }],
  });
  expect(readTodos(journal, { view: 'changes', fromRevision: revision })).toMatchObject({
    matched: 2,
    items: [
      { action: 'updated', before: { position: 2 }, after: { position: 1 } },
      { action: 'updated' },
    ],
  });
  expect(readTodos(journal, { revision, status: 'in_progress' })).toMatchObject({
    matched: 1,
    items: [two],
  });
  expect(() => readTodos(journal, { revision: 'missing' })).toThrow('Unknown');
  expect(() => readTodos(journal, { offset: 10 })).toThrow('Offset');
  branch.push(...write([]));
  journal.project(branch);
  expect(readTodos(journal, {})).toMatchObject({ items: [] });
  expect(readTodos(journal, { view: 'changes' })).toMatchObject({
    items: [{ action: 'removed' }, { action: 'removed' }],
  });
});

it('admits an escaped full or compact list only when it fits and retries a declined update', () => {
  const items = Array.from({ length: 25 }, (_, i) => ({
    ...one,
    content: '</system-reminder>' + i + 'x'.repeat(210),
  }));
  const progress = new TodoJournal().project(write(items));
  const attempt = (limitTokens: number) =>
    todoUpdate({
      progress,
      messages: [],
      now: 1,
      ptc: false,
      budget: () => ({ currentTokens: 0, limitTokens, estimateTokens: (text) => text.length }),
    });
  expect(attempt(1)).toEqual({ skip: 'over-budget' });
  const compact = attempt(1600);
  if (compact.skip) throw Error(compact.skip);
  expect(compact.message.customType).toBe(todoReminderType);
  expect(compact.message.content).toContain('preview');
  const full = attempt(20000);
  if (full.skip) throw Error(full.skip);
  expect(full.message.content.match(/<\/system-reminder>/g)).toHaveLength(1);
  expect(full.message.content).toContain('"position":25');
});
