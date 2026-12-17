import type { SessionManager, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { live, type Live } from './live';
import { sessionPreferences } from './store';

const GOAL = 'delion-goal';
export const GOAL_ROUND = 'delion-goal-round';

export function restoredGoal(manager: Pick<SessionManager, 'getBranch'>): SessionGoal | undefined {
  const last = manager
    .getBranch()
    .findLast((entry) => entry.type === 'custom' && entry.customType === GOAL);
  if (last?.type !== 'custom' || last.data === null) return;
  const goal = sessionGoalSchema.parse(last.data);
  return goal.status === 'active' ? { ...goal, status: 'paused' } : goal;
}

export function saveGoal(entry: Live, goal: SessionGoal | undefined) {
  entry.session.sessionManager.appendCustomEntry(GOAL, goal ?? null);
  const objectiveChanged = goal?.objective !== entry.goal?.objective;
  if (
    goal?.status === 'active' &&
    (entry.goal?.status !== 'active' || goal.objective !== entry.goal.objective)
  )
    entry.goalStartRound = goal.rounds;
  if (goal?.status !== 'active' || objectiveChanged) clearTimeout(entry.questionTimer);
  entry.goal = goal;
}

export function changeGoal(entry: Live, args: string): 'start' | 'resume' | undefined {
  const goal = entry.goal;
  if (args === 'pause' || args === 'clear') {
    if (!goal) throw new Error('当前会话没有目标');
    if (args === 'pause' && goal.status !== 'active') throw new Error('目标未在执行');
    saveGoal(entry, args === 'clear' ? undefined : { ...goal, status: 'paused' });
    if (goal.status === 'active' && entry.run && !entry.run.cancelled) {
      entry.run.cancelled = 'goal';
      void entry.session.abort();
    }
    return;
  }
  const edit = /^(?:编辑|edit)(?:\s+([\s\S]+))?$/.exec(args);
  if (edit) {
    if (!goal || goal.status === 'complete') throw new Error('请先用 /目标 设置新目标');
    if (!edit[1]) throw new Error('用法：/目标 编辑 新目标描述');
    saveGoal(entry, { ...goal, objective: edit[1] });
    return;
  }
  if (args === 'resume') {
    if (!goal || (goal.status !== 'paused' && goal.status !== 'blocked'))
      throw new Error('只能继续已暂停或受阻的目标');
    const { objective, rounds, maxRounds } = goal;
    saveGoal(entry, {
      objective,
      status: 'active',
      rounds: entry.run ? rounds : rounds + 1,
      maxRounds: rounds >= maxRounds ? maxRounds + sessionPreferences().goalRounds : maxRounds,
    });
    return entry.run ? undefined : 'resume';
  }
  if (goal && goal.status !== 'complete') throw new Error('已有未完成的目标，请编辑或清除当前目标');
  if (entry.run || entry.session.isCompacting) throw new Error('请等待当前回答完成');
  saveGoal(entry, {
    objective: args,
    status: 'active',
    rounds: 1,
    maxRounds: sessionPreferences().goalRounds,
  });
  return 'start';
}

export function goalTools(id: string): ToolDefinition[] {
  const result = (goal?: SessionGoal) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(goal ?? null) }],
    details: undefined,
  });
  return [
    {
      name: 'get_goal',
      label: 'get_goal',
      description:
        'Get the current session goal, status, round budget and blocker, or null if no goal exists.',
      parameters: { type: 'object', properties: {} } as ToolDefinition['parameters'],
      execute: async () => result(live.get(id)?.goal),
    },
    {
      name: 'update_goal',
      label: 'update_goal',
      description:
        'Update the active goal only after the completion or blocked audit passes, or pause it on explicit user request. Report the result to the user.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['complete', 'blocked', 'paused'] },
          reason: {
            type: 'string',
            description: 'Required for blocked. Explain the blocker and how to resolve it.',
          },
        },
        required: ['status'],
      } as ToolDefinition['parameters'],
      async execute(
        _call,
        { status, reason }: { status: 'complete' | 'blocked' | 'paused'; reason?: string },
      ) {
        const entry = live.get(id);
        if (entry?.goal?.status !== 'active') throw new Error('No active goal.');
        if (entry.run?.goalAtRequest !== entry.goal)
          throw new Error(
            'The goal changed during this response. Check the updated objective before reporting its status.',
          );
        if (status === 'blocked' && entry.goal.rounds - entry.goalStartRound! < 2)
          throw new Error(
            'Recheck the blocker and leave the goal active until it persists for three consecutive goal rounds.',
          );
        if (status === 'blocked' && !reason?.trim())
          throw new Error('Provide a reason for the blocker.');
        saveGoal(entry, {
          ...entry.goal,
          status,
          ...(status === 'blocked' && { reason: reason?.trim() }),
        });
        if (status === 'complete' && entry.run) entry.run.completedGoal = entry.goal.objective;
        return result(entry.goal);
      },
    },
  ];
}
