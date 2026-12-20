import { expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { taskOutputResult } from '../../../../src/core/agent/tasks/task-output';
import { recallOutput } from '../../../../src/core/agent/context/result-history';
import { goalEvidence, goalRoundHistory } from '../../../../src/core/agent/goal/goal-evidence';

const goal = {
  objective: 'prepare deliverables',
  status: 'active' as const,
  rounds: 2,
  maxRounds: 10,
};
const marker = { type: 'custom', customType: 'nisyro-goal', data: goal };
const result = (id: string, name: string, isError: boolean) => ({
  type: 'message',
  message: {
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    isError,
    content: [{ type: 'text', text: 'private output' }],
  },
});

it('isolates the active goal and distinguishes nested effects from a failed parent program', () => {
  const parent = result('program', 'run_code', true);
  const branch = [
    result('prior', 'read', false),
    { ...marker, data: { ...goal, rounds: 1 } },
    {
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'program',
            name: 'run_code',
            arguments: { code: 'private program' },
          },
          { type: 'toolCall', id: 'lost', name: 'edit', arguments: { path: 'unfinished.md' } },
        ],
      },
    },
    {
      ...parent,
      message: {
        ...parent.message,
        nestedCalls: {
          calls: [
            {
              name: 'write',
              status: 'ok',
              arguments: { path: 'saved.md', content: 'private text' },
            },
            { name: 'command', status: 'error', arguments: { command: 'private command' } },
          ],
        },
      },
    },
    marker,
    result('audit', 'get_goal', false),
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  expect(evidence.counts).toEqual({ ok: 1, error: 2, unfinished: 1 });
  expect(evidence.recent).toContainEqual({
    programRef: expect.any(String),
    callOffset: 0,
    name: 'write',
    nested: true,
    path: 'saved.md',
    outcome: 'ok',
  });
  expect(JSON.stringify(evidence)).not.toContain('private');
});

it('bounds the activity window even when the newest tool returned a long result', () => {
  const branch = [
    marker,
    ...Array.from({ length: 230 }, (_, index) => result(String(index), 'command', false)),
    result('last', 'read', true),
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  expect(evidence.partial).toBe(true);
  expect(evidence.recent.at(-1)).toMatchObject({ name: 'read', outcome: 'error' });
  expect(evidence.counts).toEqual({ ok: 199, error: 1, unfinished: 0 });
});

it('limits the audit to the active span after resuming a paused goal', () => {
  const branch = [
    { ...marker, data: { ...goal, rounds: 1 } },
    result('earlier', 'command', true),
    { ...marker, data: { ...goal, rounds: 1, status: 'paused' } },
    result('unrelated', 'read', false),
    marker,
    result('after', 'edit', false),
  ] as SessionEntry[];
  const audit = goalEvidence(branch, goal);
  expect(audit).toEqual({
    scope: 'recent',
    countsPartial: false,
    partial: true,
    counts: { ok: 1, error: 0, unfinished: 0 },
    recent: [{ name: 'edit', outcome: 'ok', outputRef: expect.any(String) }],
  });
  expect(recallOutput(branch, { ref: audit.recent[0]!.outputRef })).toMatchObject({
    tool: 'edit',
    isError: false,
  });
});

it('separates successful reads from the terminal status and de-duplicates task pages and notices', () => {
  const task = { taskId: 'build', status: 'failed' as const, kind: 'bash' as const, exitCode: 17 };
  const page = taskOutputResult({
    ...task,
    statusText: 'failed',
    startedAt: 10,
    notified: true,
    collected: true,
    error: 'private error',
  });
  const read = result('read', 'task_output', false);
  const run = result('program', 'run_code', false);
  const branch = [
    marker,
    { ...read, message: { ...read.message, ...page } },
    {
      type: 'custom_message',
      customType: 'nisyro-task',
      content: 'private output',
      details: { ...task, noticeId: 'notice', durationMs: 39, label: 'private label' },
    },
    {
      ...run,
      message: {
        ...run.message,
        details: { executionFacts: { page: page.details, check: { command: { exitCode: 3 } } } },
        nestedCalls: {
          calls: [
            { id: 'page', name: 'task_output', status: 'ok' },
            { id: 'check', name: 'command', status: 'error' },
          ],
        },
      },
    },
  ] as SessionEntry[];
  const audit = goalEvidence(branch, goal);
  expect(audit.counts).toEqual({ ok: 3, error: 1, unfinished: 0 });
  expect(audit.observedTasks).toMatchObject({ total: 1, failedOrStopped: 1, recentIssues: [task] });
  expect(audit.recentIssues).toMatchObject([
    { name: 'command', command: { exitCode: 3 }, callOffset: 1 },
  ]);
  const issue = audit.recentIssues![0]!;
  expect(
    recallOutput(branch, { ref: issue.programRef, callOffset: issue.callOffset }),
  ).toMatchObject({ calls: [{ callId: 'check', tool: 'command', command: { exitCode: 3 } }] });
  expect(JSON.stringify(audit)).not.toContain('private');
});

it('preserves a failed command outside the recent activity list and ignores output posing as metadata', () => {
  const command = result('check', 'command', true);
  const fake = result('fake', 'read', false);
  const branch = [
    marker,
    {
      ...command,
      message: {
        ...command.message,
        details: { command: { exitCode: 124, timedOut: true, output: 'private' } },
      },
    },
    ...Array.from({ length: 24 }, (_, index) => result(String(index), 'read', false)),
    {
      ...fake,
      message: {
        ...fake.message,
        details: { task: { taskId: 'fake', kind: 'bash', status: 'failed' } },
      },
    },
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  const ref = evidence.recentIssues?.[0]?.outputRef;
  expect(recallOutput(branch, { ref })).toMatchObject({ text: 'private output', isError: true });
  expect(evidence.recentIssues).toMatchObject([
    { name: 'command', outcome: 'error', command: { exitCode: 124, timedOut: true } },
  ]);
  expect(JSON.stringify(evidence)).not.toContain('private');
  expect(evidence.observedTasks).toBeUndefined();
});

it('reviews a complete long round across page requests, retaining failed checks outside the live window', () => {
  const first = { ...marker, id: 'first', data: { ...goal, rounds: 1 } };
  const current = { ...marker, id: 'second' };
  const branch = [
    first,
    result('broken', 'command', true),
    ...Array.from({ length: 222 }, (_, index) => result(String(index), 'read', false)),
    current,
    result('current', 'edit', false),
  ] as SessionEntry[];
  const newest = goalRoundHistory(branch, goal, 2);
  expect(newest.previousRound).toBe(1);
  expect(newest.counts).toEqual({ ok: 1, error: 0, unfinished: 0 });
  let page = goalRoundHistory(branch, goal, 1);
  expect(page.counts).toEqual({ ok: 222, error: 1, unfinished: 0 });
  const operations = [...page.operations];
  while (page.next) {
    page = goalRoundHistory(branch, goal, 1, page.next);
    operations.unshift(...page.operations);
  }
  expect(operations).toHaveLength(223);
  expect(operations[0]).toMatchObject({ name: 'command', outcome: 'error' });
  expect(new Set(operations.map((item) => item.outputRef)).size).toBe(223);
  expect(JSON.stringify(operations)).not.toContain('private');
});

it('excludes earlier goals and paused spans and rejects cursors from a different round', () => {
  const branch = [
    { ...marker, id: 'previous', data: { ...goal, rounds: 1 } },
    result('old', 'command', true),
    { ...marker, data: { ...goal, status: 'paused' } },
    { ...marker, id: 'resume' },
    result('now', 'read', false),
  ] as SessionEntry[];
  expect(() => goalRoundHistory(branch, goal, 1)).toThrow();
  expect(() =>
    goalRoundHistory(branch, goal, 2, { marker: 'previous', before: 1, tasksBefore: 0 }),
  ).toThrow();
  const current = goalRoundHistory(branch, goal, 2);
  expect(current.counts.error).toBe(0);
  expect(current.previousRound).toBeUndefined();
});

it('pages completed tasks independently of tool calls and retains only the latest observation in a round', () => {
  const task = result('worker', 'task', false);
  const branch = [
    { ...marker, id: 'current' },
    {
      ...task,
      message: {
        ...task.message,
        details: { taskId: 'worker', status: 'completed', reply: 'private report' },
      },
    },
    ...Array.from({ length: 27 }, (_, i) => ({
      type: 'custom_message',
      customType: 'nisyro-task',
      details: {
        taskId: String(i),
        kind: 'bash',
        status: 'failed',
        exitCode: 17,
        label: 'private label',
        noticeId: String(i),
        durationMs: 10,
      },
    })),
    {
      type: 'custom_message',
      customType: 'nisyro-task',
      details: {
        taskId: '0',
        kind: 'bash',
        status: 'completed',
        exitCode: 0,
        label: 'private label',
        noticeId: 'new',
        durationMs: 20,
      },
    },
  ] as SessionEntry[];
  let page = goalRoundHistory(branch, goal, 2);
  expect(page.taskCounts).toMatchObject({ completed: 2, failed: 26 });
  expect(page.tasks.at(-1)).toMatchObject({ taskId: '0', exitCode: 0 });
  const tasks = [...page.tasks];
  while (page.next) {
    page = goalRoundHistory(branch, goal, 2, page.next);
    expect(page.operations).toHaveLength(0);
    tasks.unshift(...page.tasks);
  }
  expect(tasks).toHaveLength(28);
  expect(tasks[0]).toEqual({ kind: 'subagent', taskId: 'worker', status: 'completed' });
  expect(tasks[1]).toMatchObject({ status: 'failed', exitCode: 17 });
  expect(JSON.stringify(tasks)).not.toContain('private');
});

it('distinguishes a successful tool response from command success in direct and program results', () => {
  const direct = result('direct', 'command', false);
  const program = result('program', 'run_code', false);
  const branch = [
    marker,
    { ...direct, message: { ...direct.message, details: { command: { timedOut: true } } } },
    {
      ...program,
      message: {
        ...program.message,
        details: {
          executionFacts: {
            failed: { command: { exitCode: 7 } },
            passed: { command: { exitCode: 0 } },
            queued: { command: { taskId: 'build' } },
          },
        },
        nestedCalls: {
          complete: true,
          calls: ['failed', 'passed', 'queued'].map((id) => ({
            id,
            name: 'command',
            status: 'ok',
            arguments: {},
          })),
        },
      },
    },
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  expect(evidence.counts).toEqual({ error: 2, ok: 3, unfinished: 0 });
  expect(evidence.recentIssues).toMatchObject([
    { command: { timedOut: true }, outcome: 'error' },
    { command: { exitCode: 7 }, outcome: 'error', nested: true, programRef: expect.any(String) },
  ]);
});

it('counts earlier failures beyond the recent window without merging pre-resume activity', () => {
  const previous = { ...marker, data: { ...goal, status: 'paused' as const, rounds: 1 } };
  const branch = [
    marker,
    result('old', 'write', true),
    previous,
    marker,
    result('first', 'command', true),
    ...Array.from({ length: 215 }, (_, i) => result('r' + i, 'read', false)),
  ] as SessionEntry[];
  expect(goalEvidence(branch, goal)).toMatchObject({
    scope: 'recent',
    countsPartial: true,
    counts: { ok: 200, error: 0 },
  });
  const span = goalEvidence(branch, goal, 'span');
  expect(span).toMatchObject({
    scope: 'span',
    partial: true,
    countsPartial: false,
    counts: { ok: 215, error: 1, unfinished: 0 },
    recentIssues: [{ name: 'command' }],
  });
  expect(span.recent).toHaveLength(24);
});

it('pages operation failures and task outcomes independently and invalidates changed reviews', () => {
  const branch = [
    marker,
    ...Array.from({ length: 18 }, (_, i) => result('check-' + i, 'command', true)),
    ...Array.from({ length: 9 }, (_, i) => ({
      type: 'custom_message',
      customType: 'nisyro-task',
      details: {
        taskId: 'task-' + i,
        kind: 'bash',
        label: 'check',
        status: 'failed',
        durationMs: 1,
        noticeId: 'notice-' + i,
        exitCode: 2,
      },
    })),
  ] as SessionEntry[];
  const first = goalEvidence(branch, goal, 'span');
  const second = goalEvidence(branch, goal, 'span', first.nextIssues);
  const last = goalEvidence(branch, goal, 'span', second.nextIssues);
  const pages = [first, second, last];
  expect(pages.map((page) => page.recentIssues?.length)).toEqual([8, 8, 2]);
  expect(pages.map((page) => page.observedTasks?.recentIssues.length)).toEqual([8, 1, 0]);
  expect(
    new Set(pages.flatMap((page) => page.recentIssues?.map((item) => item.outputRef))).size,
  ).toBe(18);
  expect(last.nextIssues).toBeUndefined();
  expect(() => goalEvidence(branch, goal, 'span', { ...first.nextIssues!, before: 1 })).toThrow();
  const changed = [...branch, result('added', 'command', true)] as SessionEntry[];
  expect(() => goalEvidence(changed, goal, 'span', first.nextIssues)).toThrow();
});

it('tracks a targeted task lookup through a program without collecting the report', () => {
  const run = result('p', 'run_code', false);
  const task = {
    taskId: 'old-build',
    kind: 'bash',
    status: 'failed',
    timedOut: true,
    errorCode: 'BACKGROUND_RUNTIME_LIMIT',
    exitCode: 4,
  };
  const branch = [
    marker,
    {
      ...run,
      message: {
        ...run.message,
        details: { executionFacts: { lookup: { task } } },
        nestedCalls: { calls: [{ id: 'lookup', name: 'task_list', status: 'ok' }] },
      },
    },
  ] as SessionEntry[];
  const audit = goalEvidence(branch, goal, 'span');
  expect(audit).toMatchObject({
    counts: { ok: 2, error: 0 },
    observedTasks: { failedOrStopped: 1, recentIssues: [task] },
    reviewRef: expect.any(String),
  });
});

it('audits interrupted batches as unknown without inventing a readable result', () => {
  const interrupted = result('upload', 'command', true);
  const assistant = {
    type: 'message',
    message: {
      role: 'assistant',
      content: [
        { type: 'toolCall', name: 'command', id: 'upload', arguments: {} },
        { type: 'toolCall', name: 'write', id: 'save', arguments: { path: 'saved.md' } },
        { type: 'toolCall', name: 'write', id: 'save', arguments: { path: 'duplicate.md' } },
      ],
    },
  };
  const branch = [
    marker,
    assistant,
    result('save', 'read', true),
    result('save', 'write', false),
    result('save', 'write', true),
    { ...interrupted, message: { ...interrupted.message, details: { outcomeUnknown: true } } },
    { type: 'compaction' },
    { ...assistant, message: { ...assistant.message, stopReason: 'aborted' } },
  ] as SessionEntry[];
  const audit = goalEvidence(branch, goal, 'span');
  expect(audit.counts).toEqual({ ok: 1, error: 0, unfinished: 1 });
  expect(audit.reviewRef).toEqual(expect.any(String));
  expect(audit.recentIssues).toEqual([{ name: 'command', outcome: 'unfinished' }]);
  const history = goalRoundHistory(branch, goal, 2);
  expect(history.operations).toEqual(audit.recent);
  expect(history.changedPaths).toEqual(['saved.md']);
});

it('keeps terminal task evidence when a stale nested lookup and a shorter notice arrive later', () => {
  const task = {
    taskId: 'build',
    kind: 'bash',
    status: 'failed',
    exitCode: 3,
    timedOut: true,
    errorCode: 'BACKGROUND_RUNTIME_LIMIT',
  };
  const read = result('read', 'task_output', false);
  const run = result('program', 'run_code', false);
  const branch = [
    marker,
    { ...read, message: { ...read.message, details: { task } } },
  ] as SessionEntry[];
  const initial = goalEvidence(branch, goal, 'span');
  const delayed = [
    ...branch,
    {
      type: 'custom_message',
      customType: 'nisyro-task',
      details: {
        taskId: 'build',
        kind: 'bash',
        label: 'build',
        status: 'failed',
        durationMs: 50,
        noticeId: 'done',
        exitCode: 3,
      },
    },
    {
      ...run,
      message: {
        ...run.message,
        details: {
          executionFacts: {
            before: { task: { taskId: 'build', kind: 'bash', status: 'running' } },
          },
        },
        nestedCalls: { calls: [{ id: 'before', name: 'task_list', status: 'ok' }] },
      },
    },
  ] as SessionEntry[];
  const audit = goalEvidence(delayed, goal, 'span');
  expect(audit.observedTasks?.recentIssues).toEqual([task]);
  expect(audit.reviewRef).toBe(initial.reviewRef);
  expect(goalRoundHistory(delayed, goal, 2).tasks).toEqual([task]);
});

it('keeps task pages stable across repeat observations and rejects a changed task order', () => {
  const notice = (id: number, status: 'failed' | 'running') => {
    const lookup = result('lookup-' + id + '-' + status, 'task_list', false);
    return {
      ...lookup,
      message: {
        ...lookup.message,
        details: { task: { taskId: 'job-' + id, kind: 'bash', status } },
      },
    };
  };
  const branch = [
    marker,
    ...Array.from({ length: 14 }, (_, id) => notice(id, id === 0 ? 'running' : 'failed')),
  ] as SessionEntry[];
  const round = goalRoundHistory(branch, goal, 2);
  const issues = goalEvidence(branch, goal, 'span');
  const repeated = [
    ...branch,
    { ...notice(1, 'failed'), message: { ...notice(1, 'failed').message, toolCallId: 'repeat' } },
  ] as SessionEntry[];
  expect(goalRoundHistory(repeated, goal, 2, round.next).tasks.map((task) => task.taskId)).toEqual([
    'job-0',
    'job-1',
  ]);
  expect(goalEvidence(repeated, goal, 'span', issues.nextIssues).recentIssues).toBeUndefined();
  const changed = [...branch, notice(0, 'failed')] as SessionEntry[];
  expect(() => goalRoundHistory(changed, goal, 2, round.next)).toThrow();
  expect(() => goalEvidence(changed, goal, 'span', issues.nextIssues)).toThrow();
});

it('limits page-based updates to goal tasks already observed directly or through a program', () => {
  const task = { taskId: 'build', kind: 'bash', status: 'running' };
  const lookup = result('active', 'task_output', false);
  const page = {
    taskPage: [
      { ...task, status: 'failed', exitCode: 3 },
      { taskId: 'old', kind: 'bash', status: 'failed' },
    ],
  };
  const list = result('all', 'task_list', false);
  const run = result('program', 'run_code', false);
  const initial = [marker, { ...lookup, message: { ...lookup.message, details: { task } } }];
  for (const update of [
    { ...list, message: { ...list.message, details: page } },
    {
      ...run,
      message: {
        ...run.message,
        details: { executionFacts: { child: page } },
        nestedCalls: {
          complete: true,
          calls: [{ id: 'child', name: 'task_list', arguments: {}, status: 'ok' }],
        },
      },
    },
  ]) {
    const audit = goalEvidence([...initial, update] as SessionEntry[], goal, 'span');
    expect(audit.observedTasks).toMatchObject({
      total: 1,
      failedOrStopped: 1,
      recentIssues: [{ taskId: 'build', exitCode: 3 }],
    });
    expect(audit.reviewRef).toEqual(expect.any(String));
  }
});

it.each([false, true])(
  'reviews an incomplete program separately from known child effects when parent error is %s',
  (isError) => {
    const run = result('program', 'run_code', isError);
    const branch = [
      marker,
      {
        ...run,
        message: {
          ...run.message,
          nestedCalls: {
            complete: false,
            calls: [{ id: 'saved', name: 'edit', status: 'ok', arguments: { path: 'known.md' } }],
          },
        },
      },
    ] as SessionEntry[];
    const audit = goalEvidence(branch, goal, 'span');
    expect(audit.reviewRef).toEqual(expect.any(String));
    expect(audit.counts).toEqual({ ok: 1, unfinished: isError ? 0 : 1, error: isError ? 1 : 0 });
    expect(audit.recentIssues).toMatchObject([
      { name: 'run_code', callsComplete: false, callCount: 1 },
    ]);
    const ref = audit.recentIssues![0]!.outputRef;
    expect(recallOutput(branch, { ref, callOffset: 0 })).toMatchObject({
      complete: false,
      calls: [{ callOffset: 0, path: 'known.md', status: 'ok' }],
    });
    expect(goalRoundHistory(branch, goal, 2).changedPaths).toEqual(['known.md']);
  },
);

it('walks oversized mixed issue and round pages across window changes without dropping work or changing review identity', () => {
  const branch = [marker] as SessionEntry[];
  for (let i = 0; i < 37; i++) {
    const id = 'edit-' + i;
    const path = String.fromCodePoint(0x4e2d).repeat(225) + i + '.txt';
    branch.push(
      ...([
        {
          type: 'message',
          message: {
            role: 'assistant',
            stopReason: 'toolUse',
            content: [{ type: 'toolCall', name: 'edit', id, arguments: { path } }],
          },
        },
        result(id, 'edit', true),
        {
          type: 'custom_message',
          customType: 'nisyro-task',
          details: {
            taskId: 'task-' + i,
            kind: 'bash',
            label: 'check',
            status: 'failed',
            durationMs: 4,
            noticeId: 'note-' + i,
            exitCode: 7,
          },
        },
      ] as SessionEntry[]),
    );
  }
  const audit = goalEvidence(branch, goal, 'span');
  const paths: string[] = [];
  const tasks: string[] = [];
  let next: typeof audit.nextIssues;
  do {
    const budget = paths.length % 2 === 0 ? 1700 : 3000;
    const page = goalEvidence(branch, goal, 'span', next, budget);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(budget + 512);
    expect(page.reviewRef).toBe(audit.reviewRef);
    paths.push(...(page.recentIssues ?? []).map((item) => item.path!));
    tasks.push(...(page.observedTasks?.recentIssues ?? []).map((task) => task.taskId));
    next = page.nextIssues;
    expect(paths.length + tasks.length).toBeLessThanOrEqual(74);
  } while (next);
  expect(new Set(paths).size).toBe(37);
  expect(new Set(tasks).size).toBe(37);
  const reviewed: string[] = [];
  const observed: string[] = [];
  let cursor: ReturnType<typeof goalRoundHistory>['next'];
  do {
    const page = goalRoundHistory(branch, goal, goal.rounds, cursor, 1550);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2062);
    reviewed.push(...page.operations.map((item) => item.path!));
    observed.push(...page.tasks.map((task) => task.taskId));
    cursor = page.next;
    expect(reviewed.length + observed.length).toBeLessThanOrEqual(74);
  } while (cursor);
  expect(reviewed.sort()).toEqual(paths.sort());
  expect(observed.sort()).toEqual(tasks.sort());
});
