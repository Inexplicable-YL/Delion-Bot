import { AsyncLocalStorage } from 'node:async_hooks';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import {
  TodoJournal,
  todoRevision,
  type TodoSnapshot,
} from '../agent/context/system-reminder/todo-history';
import {
  nextTodo,
  todoKey,
  sameTodos,
  summarizeTodos,
  todoStatus,
  todoPriority,
  todoWriteInput,
  validateTodos,
  type TodoItem,
  type TodoResult,
} from '../protocol/todo';

const program = new AsyncLocalStorage<ProgramTodos>();

export class ProgramTodos {
  result?: TodoResult;

  run<T>(invoke: () => T) {
    return program.run(this, invoke);
  }
}

const guardedWrite = todoWriteInput.extend({
  expectedRevision: z.string().min(1).optional(),
});
const readOptions = z.strictObject({
  view: z.enum(['current', 'history', 'changes']).optional(),
  fromRevision: z.string().min(1).optional(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(32).optional(),
  status: todoStatus.optional(),
  priority: todoPriority.optional(),
  revision: z.string().min(1).optional(),
});

type ReadOptions = z.output<typeof readOptions>;

function page<T>(items: readonly T[], options: ReadOptions) {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 16;
  if (offset > items.length)
    throw new Error('Offset exceeds the matching items. Start at offset 0.');
  const selected = items.slice(offset, offset + limit);
  const nextOffset = offset + selected.length;
  return {
    offset,
    items: selected,
    matched: items.length,
    ...(nextOffset < items.length && { nextOffset }),
  };
}

function historyPage(history: readonly TodoSnapshot[], options: ReadOptions) {
  if (options.status || options.priority || options.revision)
    throw new Error('Use view current to select a revision or filter by priority or status.');
  const projected = history.toReversed().map(({ revision, writtenAt, summary, changes }) => ({
    revision,
    writtenAt,
    summary,
    changes: Object.fromEntries(
      Object.entries(changes)
        .filter(([, items]) => items.length)
        .map(([name, items]) => [name, items.length]),
    ),
  }));
  return page(projected, options);
}

function currentPage(todos: readonly TodoItem[], options: ReadOptions) {
  const items = todos.flatMap((item, index) => {
    if (options.status && options.status !== item.status) return [];
    if (options.priority && options.priority !== item.priority) return [];
    return [{ position: index + 1, ...item }];
  });
  return {
    revision: todoRevision(todos),
    summary: summarizeTodos(todos),
    next: nextTodo(todos),
    ...page(items, options),
  };
}

function findRevision(history: readonly TodoSnapshot[], revision: string) {
  const match = history.findLast((item) => item.revision === revision);
  if (!match) throw new Error('Unknown checklist revision in this branch. Read history first.');
  return match;
}

interface ItemVersion {
  position: number;
  item: TodoItem;
}

interface TodoChange {
  action: 'added' | 'removed' | 'updated' | 'moved';
  before?: ItemVersion;
  after?: ItemVersion;
}

function compareTodos(before: readonly TodoItem[], after: readonly TodoItem[]) {
  const prior = new Map(
    before.map((item, index) => [todoKey(item.content), { position: index + 1, item }]),
  );
  const changes: TodoChange[] = [];
  for (const [index, item] of after.entries()) {
    const key = todoKey(item.content);
    const old = prior.get(key);
    prior.delete(key);
    const next = { position: index + 1, item };
    if (!old) changes.push({ action: 'added', after: next });
    else if (!sameTodos([old.item], [item]))
      changes.push({ action: 'updated', before: old, after: next });
    else if (old.position !== next.position)
      changes.push({ action: 'moved', before: old, after: next });
  }
  for (const old of prior.values()) changes.push({ action: 'removed', before: old });
  return changes;
}

function changesPage(
  history: readonly TodoSnapshot[],
  options: ReadOptions,
  current: readonly TodoItem[],
) {
  if (options.status || options.priority)
    throw new Error('Use view current to filter checklist items by status or priority.');
  const selected = options.revision ? findRevision(history, options.revision) : undefined;
  const after = selected?.todos ?? current;
  const index = selected ? history.indexOf(selected) : history.length - 1;
  const before = options.fromRevision
    ? findRevision(history, options.fromRevision).todos
    : (history[index - 1]?.todos ?? []);
  const changes = compareTodos(before, after);
  return {
    fromRevision: todoRevision(before),
    revision: todoRevision(after),
    before: summarizeTodos(before),
    after: summarizeTodos(after),
    ...page(changes, options),
  };
}

export function readTodos(journal: TodoJournal, options: ReadOptions, pending?: TodoResult) {
  const history = journal.history();
  const current = pending?.todos ?? history.at(-1)?.todos ?? [];
  if (options.view === 'changes') {
    if (pending && !options.revision && !options.fromRevision && history.length)
      return changesPage(history, { ...options, fromRevision: history.at(-1)!.revision }, current);
    return changesPage(history, options, current);
  }
  if (options.fromRevision) throw new Error('fromRevision requires view changes.');
  if (options.view === 'history') return historyPage(history, options);
  if (options.revision) return currentPage(findRevision(history, options.revision).todos, options);
  return currentPage(current, options);
}

function toolSchema(schema: z.ZodObject) {
  const { $schema: _, ...parameters } = z.toJSONSchema(schema, { io: 'input', target: 'draft-7' });
  return parameters as ToolDefinition['parameters'];
}

export function todoTools(): ToolDefinition[] {
  return [
    {
      name: 'todo_write',
      label: 'todo_write',
      executionMode: 'sequential',
      description: [
        'Replace the checklist shown above the composer. Use for meaningful multi-step work or when the user asks for a list. Skip trivial or conversational requests.',
        'Include the entire list with priority high, medium or low. Keep descriptions short and distinct. Start one step at a time with in_progress. Mark verified work completed and obsolete items cancelled. Send [] to clear.',
        'Use todo_read to recover missing items. Before delivery, reconcile unfinished work and summarize completed steps in the user’s language. Updating a checklist does not execute work or demonstrate completion.',
      ].join('\n'),
      parameters: toolSchema(guardedWrite),
      async execute(id, input, signal, _update, context) {
        signal?.throwIfAborted();
        const parsed = guardedWrite.safeParse(input);
        if (!parsed.success)
          throw new Error(
            'Provide up to 32 items with content of 1–240 characters, a valid status and a priority.',
          );
        const { todos, expectedRevision } = parsed.data;
        const issue = validateTodos(todos);
        if (issue) throw new Error(issue);
        if (expectedRevision) {
          const current =
            program.getStore()?.result ??
            new TodoJournal().project(context.sessionManager.getBranch())?.snapshot;
          if (todoRevision(current?.todos ?? []) !== expectedRevision)
            throw new Error(
              'The checklist has changed. Read it again and merge outstanding changes before replacing it.',
            );
        }
        const details: TodoResult = { todoVersion: 1, source: id, todos };
        const summary = summarizeTodos(todos);
        return {
          content: [
            { type: 'text', text: JSON.stringify({ revision: todoRevision(todos), ...summary }) },
          ],
          details: { ...details, summary },
        };
      },
    },
    {
      name: 'todo_read',
      label: 'todo_read',
      executionMode: 'sequential',
      description:
        'Read the current branch checklist, including status and priority. Use view history for committed revisions newest first. Pass a revision with view current to inspect an earlier list. Use view changes to compare fromRevision (default previous) to revision (default current). Follow nextOffset for more results. Pass the returned revision as expectedRevision to todo_write to avoid overwriting newer work.',
      parameters: toolSchema(readOptions),
      async execute(_id, input, signal, _update, context) {
        signal?.throwIfAborted();
        const journal = new TodoJournal();
        journal.project(context.sessionManager.getBranch());
        const result = readTodos(journal, readOptions.parse(input), program.getStore()?.result);
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          details: { truncated: result.nextOffset !== undefined },
        };
      },
    },
  ];
}
