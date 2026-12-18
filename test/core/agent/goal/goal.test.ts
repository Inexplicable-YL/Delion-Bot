import { afterEach, expect, it, vi } from 'vitest';
import { goalTools, saveGoal } from '../../../../src/core/agent/goal/goal';
import { live, type Live, type Run } from '../../../../src/core/agent/session/live';

afterEach(() => vi.useRealTimers());

function goalEntry(steering: string[] = []): Live {
  const session: Pick<Live['session'], 'getSteeringMessages'> & {
    sessionManager: Pick<Live['session']['sessionManager'], 'appendCustomEntry' | 'getBranch'>;
  } = {
    getSteeringMessages: () => steering,
    sessionManager: { appendCustomEntry: vi.fn(), getBranch: () => [] },
  };
  return { session } as Live;
}

it('clears a pending goal auto-answer timer when the objective is edited', () => {
  vi.useFakeTimers();
  const fired = vi.fn();
  const entry = goalEntry();
  entry.goal = { objective: '检查 A', status: 'active', rounds: 1, maxRounds: 5 };
  entry.questionTimer = setTimeout(fired, 60_000) as never;

  saveGoal(entry, { objective: '检查 B', status: 'active', rounds: 1, maxRounds: 5 });
  vi.advanceTimersByTime(60_000);

  expect(fired).not.toHaveBeenCalled();
});

it('counts one observation per round and resets a blocker after a gap, new condition or changed objective', async ({
  onTestFinished,
}) => {
  const id = 'goal-audit';
  const entry = goalEntry();
  const run: Pick<Run, 'notices'> = { notices: [] };
  entry.run = run as Run;
  live.set(id, entry);
  onTestFinished(() => {
    live.delete(id);
  });
  const update = goalTools(id).find((tool) => tool.name === 'update_goal')!;
  const check = (rounds: number, blockerKey: string, status = 'active', objective = 'goal') => {
    saveGoal(entry, { objective, status: 'active', rounds, maxRounds: 20 });
    entry.run!.goalAtRequest = entry.goal;
    return update.execute(
      'check',
      { status, blockerKey, reason: 'checked at ' + rounds },
      undefined,
      undefined,
      undefined as never,
    );
  };
  await check(5, 'offline');
  await check(5, 'offline');
  await expect(check(6, 'offline', 'blocked')).rejects.toThrow();
  await check(8, 'offline');
  await check(9, 'missing');
  await check(10, 'missing', 'active', 'edited');
  await expect(check(11, 'missing', 'blocked', 'edited')).rejects.toThrow();
  await check(12, 'missing', 'blocked', 'edited');
  expect(entry.goal).toMatchObject({ status: 'blocked', reason: 'checked at 12' });
});

it('keeps a goal active until queued inputs and new task results have been reviewed', async ({
  onTestFinished,
}) => {
  const id = 'goal-settlement';
  const steering = ['added requirement'];
  const notices = [{ collected: false }];
  const goal = {
    objective: 'publish local preview',
    status: 'active' as const,
    rounds: 1,
    maxRounds: 8,
  };
  const entry = {
    goal,
    ...goalEntry(steering),
    goalTasks: new Set(['build', 'preview']),
    run: { goalAtRequest: goal, notices },
  } as Live;
  live.set(id, entry);
  onTestFinished(() => {
    live.delete(id);
  });
  const tool = goalTools(id).find((tool) => tool.name === 'update_goal')!;
  const finish = () =>
    tool.execute(
      'settle',
      {
        status: 'complete',
        ongoingTasks: [{ taskId: 'preview', reason: 'The user requested a running preview.' }],
      },
      undefined,
      undefined,
      undefined as never,
    );
  await expect(finish()).rejects.toThrow(/user message/);
  steering.length = 0;
  await expect(finish()).rejects.toThrow(/task result/);
  notices.length = 0;
  await expect(finish()).rejects.toThrow(/build/);
  expect(entry.goal?.status).toBe('active');
  entry.goalTasks!.delete('build');
  await finish();
  expect(entry.goal?.status).toBe('complete');
});

it('keeps the objective active until a failed check is accounted for', async ({
  onTestFinished,
}) => {
  const id = 'goal-review-failure';
  const entry = goalEntry();
  const goal = {
    objective: 'verify input rejection',
    status: 'active' as const,
    rounds: 1,
    maxRounds: 5,
  };
  saveGoal(entry, goal);
  const run: Pick<Run, 'notices' | 'goalAtRequest'> = { notices: [], goalAtRequest: goal };
  entry.run = run as Run;
  vi.spyOn(entry.session.sessionManager, 'getBranch').mockReturnValue([
    { type: 'custom', customType: 'delion-goal', data: goal },
    {
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'command',
        toolCallId: 'test',
        isError: true,
        content: [],
      },
    },
  ] as ReturnType<Live['session']['sessionManager']['getBranch']>);
  live.set(id, entry);
  onTestFinished(() => {
    live.delete(id);
  });
  const tool = goalTools(id).find((tool) => tool.name === 'update_goal')!;
  const finish = (reason?: string, reviewRef?: string) =>
    tool.execute(
      'end',
      { status: 'complete', reason, reviewRef },
      undefined,
      undefined,
      undefined as never,
    );
  await expect(finish()).rejects.toThrow(/command/);
  const earlier = entry.session.sessionManager.getBranch();
  vi.mocked(entry.session.sessionManager.getBranch).mockReturnValue([
    ...earlier,
    ...Array.from({ length: 205 }, (_, i) => ({
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'read',
        toolCallId: 'read-' + i,
        isError: false,
        content: [],
        timestamp: 10 + i,
      },
    })),
  ] as ReturnType<Live['session']['sessionManager']['getBranch']>);
  await expect(finish()).rejects.toThrow(/command/);
  const inspect = goalTools(id).find((tool) => tool.name === 'get_goal')!;
  const review = async (issueCursor?: object) => {
    const report = await inspect.execute(
      'inspect',
      { activityScope: 'span', issueCursor },
      undefined,
      undefined,
      undefined as never,
    );
    const block = report.content[0]!;
    if (block.type !== 'text') throw new Error('Missing review');
    return JSON.parse(block.text).activity;
  };
  const initial = await review();
  expect(initial).toMatchObject({
    counts: { error: 1, ok: 205 },
    countsPartial: false,
    reviewRef: expect.any(String),
  });
  vi.mocked(entry.session.sessionManager.getBranch).mockReturnValue([
    { type: 'custom', customType: 'delion-goal', data: goal },
    {
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'command',
        toolCallId: 'lint',
        isError: false,
        details: { command: { exitCode: 1 } },
        content: [],
        timestamp: 2,
      },
    },
  ] as ReturnType<Live['session']['sessionManager']['getBranch']>);
  await expect(finish()).rejects.toThrow(/command/);
  vi.mocked(entry.session.sessionManager.getBranch).mockReturnValue([
    { type: 'custom', customType: 'delion-goal', data: entry.goal },
    {
      type: 'custom_message',
      customType: 'delion-task',
      details: {
        taskId: 'build',
        kind: 'bash',
        label: 'build',
        durationMs: 17,
        noticeId: 'finished',
        status: 'failed',
        exitCode: 3,
      },
    },
  ] as ReturnType<Live['session']['sessionManager']['getBranch']>);
  await expect(finish()).rejects.toThrow();
  expect(entry.goal?.status).toBe('active');
  const reason =
    'The invalid file was rejected with the expected exit code. A valid input succeeded.';
  await expect(finish(reason)).rejects.toThrow(/reviewRef/);
  await expect(finish(reason, initial.reviewRef)).rejects.toThrow(/reviewRef/);
  const failedTask = entry.session.sessionManager.getBranch();
  vi.mocked(entry.session.sessionManager.getBranch).mockReturnValue([
    ...failedTask,
    ...Array.from({ length: 9 }, (_, i) => ({
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'command',
        toolCallId: 'check-' + i,
        isError: true,
        content: [],
        timestamp: i + 3,
      },
    })),
  ] as ReturnType<Live['session']['sessionManager']['getBranch']>);
  const page = await review();
  expect(page.reviewRef).toBeUndefined();
  expect(page.nextIssues).toMatchObject({ before: 1, tasksBefore: 0 });
  await expect(finish(reason, page.nextIssues.marker)).rejects.toThrow(/reviewRef/);
  const current = await review(page.nextIssues);
  expect(current.reviewRef).toEqual(expect.any(String));
  await expect(finish(undefined, current.reviewRef)).rejects.toThrow();
  await finish(reason, current.reviewRef);
  expect(entry.goal).toMatchObject({ status: 'complete', reason });
});
