// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';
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
    expect(button.textContent).toContain('1/3');
    expect(button.textContent).toContain('Second');
    expect(button.getAttribute('aria-controls')).toBe(list.id);
    expect(list.hidden).toBe(true);
    await clickArrow();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
    expect(list.children).toHaveLength(4);
    expect(list.querySelectorAll('[data-slot="spinner"]')).toHaveLength(1);
    expect(list.children[1]?.querySelector('[data-slot="spinner"]')).not.toBeNull();
    for (const item of todos) expect(list.textContent).toContain(item.content);
    await render(
      todos.map((item) =>
        item.status === 'in_progress' ? { ...item, status: 'completed' } : item,
      ),
    );
    expect(list.hidden).toBe(false);
    expect(button.textContent).toContain('2/3');
    expect(button.textContent).toContain('Third');
    expect(list.querySelector('[data-slot="spinner"]')).toBeNull();
    await clickArrow();
    expect(list.hidden).toBe(true);
    await act(async () => button.click());
    expect(list.hidden).toBe(false);
    await act(async () => button.click());
    expect(list.hidden).toBe(true);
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
