import { expect, it } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';
import { workspaceChatSchema } from '../../../../../src/core/protocol/agent';
import { messageTasks, sessionTasks } from '../../../../../src/modules/chat/view/tab/session-tasks';

const chat = (patch: Partial<WorkspaceChat>) =>
  workspaceChatSchema.parse({
    sessionId: 'session',
    projectId: null,
    cwd: null,
    configured: true,
    providerId: null,
    providerName: null,
    model: 'model',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: [],
    ...patch,
  });

const completed: WorkspaceChat['messages'][number] = {
  role: 'assistant',
  content: '',
  startedAt: 5000,
  task: {
    taskId: 'child',
    kind: 'subagent',
    label: 'Review',
    status: 'completed',
    durationMs: 3000,
    noticeId: 'notice',
    exitCode: 0,
  },
};

it('restores completed tasks from history and deduplicates completion notices', () => {
  const tasks = sessionTasks(chat({ messages: [completed] }), messageTasks([completed]));
  expect(tasks).toEqual([
    {
      id: 'child',
      kind: 'subagent',
      label: 'Review',
      status: 'completed',
      startedAt: 2000,
      finishedAt: 5000,
      durationMs: 3000,
      exitCode: 0,
    },
  ]);
});

it('prioritizes a resumed live task over its earlier completed run', () => {
  const tasks = sessionTasks(
    chat({
      messages: [completed],
      tasks: [{ id: 'child', kind: 'subagent', label: 'Review again', startedAt: 6000 }],
    }),
  );
  expect(tasks).toEqual([
    { id: 'child', kind: 'subagent', label: 'Review again', startedAt: 6000, status: 'running' },
  ]);
});

it('retains a collected subagent through the transition to a completed task snapshot without a notice', () => {
  const task = { id: 'child', kind: 'subagent' as const, label: 'Review', startedAt: 1000 };
  const previous = [{ ...task, status: 'running' as const }];
  expect(sessionTasks(chat({ tasks: [] }), [], previous)).toEqual(previous);
  const finished = [{ ...task, status: 'completed' as const, finishedAt: 4000 }];
  expect(sessionTasks(chat({ tasks: [] }), [], finished)).toEqual(finished);
});

it('retains foreground subagents without treating old background launches as running', () => {
  const tasks = sessionTasks(
    chat({
      messages: [
        {
          role: 'assistant',
          content: '',
          toolResults: [
            {
              id: 'call',
              name: 'task',
              input: { description: 'Review' },
              startedAt: 1000,
              finishedAt: 4000,
              output: { text: '', details: { taskId: 'child', status: 'completed', steps: 2 } },
            },
            {
              id: 'background',
              name: 'task',
              input: { description: 'Old launch' },
              output: {
                text: '',
                details: { taskId: 'old', status: 'running', background: true, steps: 0 },
              },
            },
          ],
        },
      ],
    }),
  );
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({ id: 'child', status: 'completed', finishedAt: 4000 });
});

it('clears only the selected kind while retaining running tasks and later completions', () => {
  const tasks = sessionTasks(
    chat({
      messages: [completed],
      tasks: [{ id: 'running', kind: 'bash', label: 'Build', startedAt: 1000 }],
    }),
    [],
    [
      {
        id: 'failed',
        kind: 'bash',
        label: 'Check',
        status: 'failed',
        startedAt: 1000,
        finishedAt: 4000,
      },
      { id: 'stopped', kind: 'subagent', label: 'Review', status: 'stopped', finishedAt: 4500 },
      { id: 'later', kind: 'bash', label: 'Build again', status: 'completed', finishedAt: 7000 },
    ],
    { bash: 6000 },
  );
  expect(tasks.map(({ id }) => id)).toEqual(['running', 'child', 'stopped', 'later']);
  const resumed = sessionTasks(
    chat({}),
    [],
    [
      {
        id: 'child',
        kind: 'subagent',
        label: 'Review again',
        status: 'completed',
        finishedAt: 8000,
      },
    ],
    { subagent: 6000 },
  );
  expect(resumed).toMatchObject([{ id: 'child', status: 'completed' }]);
});
