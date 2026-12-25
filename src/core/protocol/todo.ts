import { z } from 'zod';

export const todoStatus = z.enum(['pending', 'in_progress', 'completed', 'cancelled']);
export const todoPriority = z.enum(['high', 'medium', 'low']);

export const todoItem = z.strictObject({
  content: z.string().trim().min(1).max(240),
  status: todoStatus,
  priority: todoPriority,
});

export const todoWriteInput = z.strictObject({
  todos: z.array(todoItem).max(32),
});

export type TodoItem = z.output<typeof todoItem>;
export type TodoStatus = TodoItem['status'];
export type TodoPriority = TodoItem['priority'];
export type Checklist = z.output<typeof todoWriteInput>;

export function isOpenTodo(item: TodoItem) {
  return item.status === 'pending' || item.status === 'in_progress';
}

export function todoKey(content: string) {
  return content.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

export function validateTodos(todos: readonly TodoItem[]) {
  const seen = new Set<string>();
  let active = false;
  for (const [index, item] of todos.entries()) {
    const key = todoKey(item.content);
    if (!key || /\p{Cc}/u.test(key)) return `Item ${index + 1} needs a readable description.`;
    if (seen.has(key))
      return `Item ${index + 1} repeats an earlier description. Give each step distinct content.`;
    seen.add(key);
    if (item.status !== 'in_progress') continue;
    if (active) return 'Only one item can be in progress. Leave later steps pending.';
    active = true;
  }
}

export function readChecklist(value: unknown) {
  const parsed = todoWriteInput.safeParse(value);
  if (!parsed.success || validateTodos(parsed.data.todos)) return;
  return parsed.data;
}

export function summarizeTodos(todos: readonly TodoItem[]) {
  const counts = { pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
  const priorities = { high: 0, medium: 0, low: 0 };
  for (const item of todos) {
    counts[item.status]++;
    if (isOpenTodo(item)) priorities[item.priority]++;
  }
  return {
    ...counts,
    total: todos.length,
    active: counts.pending + counts.in_progress,
    priorities,
  };
}

export function nextTodo(todos: readonly TodoItem[]) {
  const started = todos.find((item) => item.status === 'in_progress');
  if (started) return started;
  for (const priority of ['high', 'medium', 'low'] as const) {
    const match = todos.find((item) => item.status === 'pending' && item.priority === priority);
    if (match) return match;
  }
}

export function sameTodos(a: readonly TodoItem[], b: readonly TodoItem[]) {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.content === b[index]?.content &&
        item.status === b[index]?.status &&
        item.priority === b[index]?.priority,
    )
  );
}

export function todoChanges(before: readonly TodoItem[], after: readonly TodoItem[]) {
  const prior = new Map(before.map((item) => [todoKey(item.content), item]));
  const changes = {
    added: [] as string[],
    removed: [] as string[],
    completed: [] as string[],
    cancelled: [] as string[],
    reopened: [] as string[],
    started: [] as string[],
    reprioritized: [] as string[],
  };
  for (const item of after) {
    const key = todoKey(item.content);
    const previous = prior.get(key);
    prior.delete(key);
    if (!previous) changes.added.push(item.content);
    if (previous && previous.priority !== item.priority) changes.reprioritized.push(item.content);
    if (item.status === previous?.status) continue;
    if (previous && !isOpenTodo(previous) && isOpenTodo(item)) changes.reopened.push(item.content);
    if (item.status === 'in_progress') changes.started.push(item.content);
    if (item.status === 'completed') changes.completed.push(item.content);
    if (item.status === 'cancelled') changes.cancelled.push(item.content);
  }
  for (const item of prior.values()) changes.removed.push(item.content);
  return changes;
}

const resultSchema = z.object({
  todoVersion: z.literal(1),
  todos: todoWriteInput.shape.todos,
  source: z.string().min(1),
});

export function readTodoResult(value: unknown) {
  if (unconfirmed(value)) return;
  const parsed = resultSchema.safeParse(value);
  if (!parsed.success || validateTodos(parsed.data.todos)) return;
  return parsed.data;
}

export type TodoResult = z.output<typeof resultSchema>;

function unconfirmed(value: unknown) {
  if (!value || typeof value !== 'object') return true;
  return (
    ('cancelled' in value && value.cancelled === true) ||
    ('status' in value && value.status === 'cancelled') ||
    ('outcomeUnknown' in value && value.outcomeUnknown === true) ||
    ('isError' in value && value.isError === true)
  );
}

const nested = z.object({
  todoResult: z.unknown().optional(),
  calls: z.array(z.unknown()),
});
const child = z.object({
  id: z.string().min(1),
  name: z.literal('todo_write'),
  status: z.literal('ok'),
  arguments: z.unknown().optional(),
});

export function programChecklist(value: unknown) {
  const parsed = nested.safeParse(value);
  if (!parsed.success) return;
  const { calls, todoResult } = parsed.data;
  const stored = readTodoResult(todoResult);
  for (let index = calls.length - 1; index >= 0; index--) {
    if (unconfirmed(calls[index])) continue;
    const completed = child.safeParse(calls[index]);
    if (!completed.success) continue;
    if (stored?.source === completed.data.id) return stored;
    const written = readChecklist(completed.data.arguments);
    if (written) return { ...written, source: completed.data.id, todoVersion: 1 as const };
  }
}
