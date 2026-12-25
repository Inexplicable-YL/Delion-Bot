// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';
import { t } from '../../../../../src/core/protocol/i18n';
import type { TodoItem } from '../../../../../src/core/protocol/todo';
import { TodoBar } from '../../../../../src/modules/chat/view/composer/TodoBar';
import { sessionTodos } from '../../../../../src/modules/chat/view/tab/session-todos';

const todos: TodoItem[] = [
  { content: 'First', priority: 'low', status: 'completed' },
  { content: 'Second', priority: 'medium', status: 'in_progress' },
  { content: 'Third', priority: 'high', status: 'pending' },
  { content: 'Old', priority: 'high', status: 'cancelled' },
];

function write(items: TodoItem[]): WorkspaceChat['messages'][number] {
  return {
    role: 'assistant',
    content: '',
    toolResults: [
      {
        name: 'todo_write',
        id: 'a',
        input: {},
        finishedAt: 1,
        output: { text: '', details: { source: 'a', todoVersion: 1, todos: items } },
      },
    ],
  };
}

it('expands the current checklist, reflects progress and collapses without losing any items', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    const render = (items: TodoItem[]) =>
      act(async () =>
        root.render(<TodoBar list={sessionTodos([write(items)])!} embedded={false} />),
      );
    await render(todos);
    const button = host.querySelector('button')!;
    const arrow = button.querySelector('svg:last-child')!;
    const clickArrow = () =>
      act(async () => {
        arrow.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    const list = host.querySelector('ol')!;
    const preview = button.querySelector('[aria-live="polite"]')!;
    expect(button.querySelector('span')?.textContent).toBe('任务');
    expect(preview.textContent).toBe('1/3 · Second');
    expect(button.getAttribute('aria-controls')).toBe(list.id);
    expect(list.hidden).toBe(true);
    await clickArrow();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
    expect(list.children).toHaveLength(4);
    expect(preview.textContent).toBe('2 进行中 · 2 已处理');
    expect(list.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(list.querySelectorAll('li > svg')).toHaveLength(4);
    expect(Array.from(list.children, (row) => row.textContent)).toEqual([
      'First' + t('chat.todo_completed'),
      'Second' + t('chat.todo_in_progress'),
      'Third' + t('chat.todo_pending'),
      'Old' + t('chat.todo_cancelled'),
    ]);
    await render(
      todos.map((item) =>
        item.status === 'in_progress' ? { ...item, status: 'completed' } : item,
      ),
    );
    expect(list.hidden).toBe(false);
    expect(preview.textContent).toBe('1 进行中 · 3 已处理');
    await clickArrow();
    expect(list.hidden).toBe(true);
    expect(preview.textContent).toBe('2/3 · Third');
    await act(async () => button.click());
    expect(list.hidden).toBe(false);
    await render([todos[0]!]);
    expect(preview.textContent).toBe('1 已完成');
    await act(async () => button.click());
    expect(list.hidden).toBe(true);
    expect(preview.textContent).toBe('1 已完成');
    await render([todos[0]!, todos[3]!]);
    expect(preview.textContent).toBe('1 已完成');
    await clickArrow();
    expect(list.hidden).toBe(false);
    expect(preview.textContent).toBe('1 已完成');
    await render([todos[3]!]);
    expect(preview.textContent).toBe('0 已完成');
    await clickArrow();
    expect(list.hidden).toBe(true);
    expect(preview.textContent).toBe('0 已完成');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('uses compacted history until an authoritative new snapshot supersedes it', () => {
  const prior = write(todos);
  const failed = write([]);
  failed.toolResults![0]!.output!.isError = true;
  expect(sessionTodos([failed], [prior])?.current?.content).toBe('Second');
  expect(sessionTodos([write([])], [prior])).toBeUndefined();
  const settled = write([todos[0]!]);
  expect(sessionTodos([settled])?.summary.completed).toBe(1);
  expect(sessionTodos([settled, { role: 'user', content: 'new request' }])).toBeUndefined();
  const program = write([]);
  const step = program.toolResults![0]!;
  step.name = 'run_code';
  step.output!.details = {
    calls: [
      { id: '1', name: 'todo_write', status: 'ok', arguments: { todos } },
      { id: '2', name: 'todo_write', status: 'unfinished', arguments: { todos: [] } },
    ],
  };
  expect(sessionTodos([program])?.todos).toEqual(todos);
});
