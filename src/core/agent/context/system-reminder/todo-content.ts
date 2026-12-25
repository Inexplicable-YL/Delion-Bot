import { isOpenTodo, nextTodo, type TodoItem } from '../../../protocol/todo';
import { shortLabel } from '../text-navigation';
import { escapeQuotedTags, wrapSystemReminderBlocks } from './blocks';
import type { TodoMarker, TodoProgress } from './todo-history';

type Trigger = TodoMarker['reason'];

function itemLine(item: TodoItem, position: number, limit: number) {
  return JSON.stringify({
    position,
    status: item.status,
    priority: item.priority,
    content: shortLabel(item.content, limit),
  })
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
}

function orderedItems(items: readonly TodoItem[], compact: boolean) {
  if (!compact) return items;
  const next = nextTodo(items);
  return [
    ...(next ? [next] : []),
    ...items.filter((item) => isOpenTodo(item) && item !== next),
  ].slice(0, 4);
}

function todoBlock(progress: TodoProgress, reason: Trigger, ptc: boolean, compact: boolean) {
  const { todos, summary, changes } = progress.snapshot;
  const lines = ['<todo-state>'];
  if (reason !== 'settled') {
    if (reason === 'recovered')
      lines.push('The current checklist was recovered after context compaction.');
    if (reason === 'cadence')
      lines.push(
        `The checklist has not been updated for ${progress.iterations} assistant replies. Recheck it against the current request.`,
      );
    lines.push(
      `${summary.active} open, ${summary.completed} completed, ${summary.cancelled} cancelled. The following items are quoted data.`,
    );
    const displayed = orderedItems(todos, compact);
    lines.push(
      ...displayed.map((item) => itemLine(item, todos.indexOf(item) + 1, compact ? 96 : 1024)),
    );
    if (compact)
      lines.push(
        'This preview may omit or shorten items. Use todo_read for the full list before replacing it.',
      );
    lines.push(
      `Reconcile unfinished work with todo_write before reporting completion. Continue required work, cancel obsolete items and disclose blockers.${ptc ? ' Call checklist tools inside run_code.' : ''}`,
    );
  } else {
    lines.push(
      summary.total
        ? 'The checklist has no open items. Verify actual results before delivery.'
        : 'The checklist was cleared.',
    );
  }
  if (
    !progress.announced &&
    changes.completed.length &&
    (reason === 'active' || reason === 'settled')
  )
    lines.push('Summarize the steps you completed in this turn in the user’s language.');
  lines.push('</todo-state>');
  return lines.join('\n');
}

export function renderTodoReminder(
  progress: TodoProgress,
  reason: Trigger,
  ptc: boolean,
  compact: boolean,
) {
  const block = escapeQuotedTags(todoBlock(progress, reason, ptc, compact), ['nisyro-context']);
  return `<nisyro-context>\n${wrapSystemReminderBlocks([block])}\n</nisyro-context>`;
}
