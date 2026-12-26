import { cancelQuestion } from '../turn/runner/question-timeout';
import { t as i18nT } from '../../protocol/i18n';
import type { SessionManager, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { sessionGoalSchema } from '../../protocol/agent';
import {
  GOAL,
  goalEvidence,
  goalRoundHistory,
  type GoalHistoryCursor,
  type GoalIssueCursor,
} from './goal-evidence';
import { GOAL_TASKS, GOAL_RESUMED_TASKS, resumeTaskHistory } from './goal-tasks';
import { stopTask, type StoredTask } from '../tasks/tasks';
import { live, type Live } from '../session/live';
import type { RequestMeter } from '../stream/stream-guard';
import {
  storedGoalSchema,
  GOAL_USAGE,
  budgetSchema,
  goalOptions,
  tickGoal,
  startGoalClock,
  stopGoalClock,
  recordGoalRequest,
  exhausted,
  renewBudget,
  type Goal,
} from './goal-budget';
import { reviewGoal } from './goal-review';
import { sessionPreferences } from '../session/store';

export { GOAL_ROUND } from './goal-continuation';

export function restoredGoal(manager: Pick<SessionManager, 'getBranch'>): Goal | undefined {
  const branch = manager.getBranch();
  const index = branch.findLastIndex(
    (entry) => entry.type === 'custom' && entry.customType === GOAL,
  );
  const last = branch[index];
  if (last?.type !== 'custom' || last.data === null) return;
  const goal = storedGoalSchema.parse(last.data);
  const usage = branch
    .slice(index + 1)
    .findLast((entry) => entry.type === 'custom' && entry.customType === GOAL_USAGE);
  if (usage?.type === 'custom') goal.budget = budgetSchema.parse(usage.data);
  return goal.status === 'active' ? { ...goal, status: 'paused' } : goal;
}

export function saveGoal(entry: Live, goal: Goal | undefined) {
  if (entry.goalClock && entry.goal?.budget !== goal?.budget) stopGoalClock(entry);
  if (goal?.status !== 'active') stopGoalClock(entry);
  else tickGoal(entry);
  entry.session.sessionManager.appendCustomEntry(GOAL, structuredClone(goal ?? null));
  const objectiveChanged = goal?.objective !== entry.goal?.objective;
  if (goal && goal.status !== 'complete' && !objectiveChanged && entry.goalTasks?.size)
    entry.session.sessionManager.appendCustomEntry(GOAL_TASKS, [...entry.goalTasks]);
  if (!goal || goal.status === 'complete' || objectiveChanged) delete entry.goalTasks;
  if (goal?.status === 'active') entry.goalTasks ??= new Map();
  if (
    goal?.status !== 'active' ||
    entry.goal?.status !== 'active' ||
    objectiveChanged ||
    (entry.goalBlocker && goal.rounds > entry.goalBlocker.round + 1)
  )
    delete entry.goalBlocker;
  if (goal?.status !== 'active' || objectiveChanged) cancelQuestion(entry);
  entry.goal = goal;
  if (goal?.status === 'active') beginGoalTime(entry);
}

export function beginGoalTime(entry: Live) {
  startGoalClock(entry, () => limitGoal(entry, true));
}

export function limitGoal(entry: Live, interrupt = false) {
  const goal = entry.goal;
  if (goal?.status !== 'active' || !exhausted(tickGoal(entry))) return false;
  saveGoal(entry, {
    ...goal,
    status: 'blocked',
    reason: i18nT('core.the_automatic_execution_limit'),
  });
  if (entry.run) entry.run.goalLimited = true;
  for (const id of entry.goalTasks?.keys() ?? []) {
    stopTask(id, 'session', 'subagent');
    const child = live.get(id);
    if (child?.run) {
      child.run.goalLimited = true;
      child.run.cancelled = 'goal';
      void child.session.abort();
    }
  }
  if (interrupt && entry.run) {
    entry.run.cancelled = 'goal';
    if (entry.session.isCompacting) entry.session.abortCompaction();
    void entry.session.abort();
  }
  return true;
}

export function goalMeter(id: string, parentId?: string | null): RequestMeter {
  return (context) => {
    const entry = live.get(parentId ?? id);
    if (!entry || (parentId && !entry.goalTasks?.has(id))) return;
    if (
      entry.run?.goalLimited ||
      (parentId && exhausted(entry.goal?.budget) && entry.goal?.status === 'blocked')
    )
      throw new Error(i18nT('core.the_automatic_execution_limit'));
    if (entry.goal?.status !== 'active' && !entry.run?.completedGoal) return;
    if (limitGoal(entry, true) || exhausted(entry.goal?.budget))
      throw new Error(i18nT('core.the_automatic_execution_limit'));
    return recordGoalRequest(entry, context);
  };
}

export function changeGoal(
  entry: Live,
  args: string,
  records: readonly StoredTask[] = [],
  projectId: string | null = null,
): 'start' | 'resume' | undefined {
  const goal = entry.goal;
  if (args === 'pause' || args === 'clear') {
    if (!goal) throw new Error(i18nT('core.there_are_no_goals'));
    if (args === 'pause' && goal.status !== 'active')
      throw new Error(i18nT('core.target_is_not_executing'));
    saveGoal(entry, args === 'clear' ? undefined : { ...goal, status: 'paused' });
    if (goal.status === 'active' && entry.run && !entry.run.cancelled) {
      entry.run.cancelled = 'goal';
      void entry.session.abort();
    }
    return;
  }
  const edit = /^(?:编辑|edit)(?:\s+([\s\S]+))?$/.exec(args);
  if (edit) {
    if (!goal || goal.status === 'complete') throw new Error(i18nT('core.please_set_a_new'));
    if (!edit[1]) throw new Error(i18nT('core.usage_target_edit_new'));
    saveGoal(entry, { ...goal, objective: edit[1] });
    return;
  }
  if (args === 'resume') {
    if (!goal || (goal.status !== 'paused' && goal.status !== 'blocked'))
      throw new Error(i18nT('core.can_only_resume_paused'));
    const { objective, rounds, maxRounds } = goal;
    const manager = entry.session.sessionManager;
    const branch = manager.getBranch();
    const last = branch.findLast((item) => item.type === 'custom' && item.customType === GOAL);
    if (last?.type === 'custom' && sessionGoalSchema.safeParse(last.data).data?.status === 'active')
      manager.appendCustomEntry(GOAL, goal);
    const { active, outcomes } = resumeTaskHistory(branch, records, GOAL);
    entry.goalTasks = active;
    saveGoal(entry, {
      objective,
      budget: renewBudget(goal.budget),
      status: 'active',
      rounds: entry.run ? rounds : rounds + 1,
      maxRounds:
        rounds >= maxRounds ? maxRounds + sessionPreferences(projectId).goalRounds : maxRounds,
    });
    if (outcomes.length) manager.appendCustomEntry(GOAL_RESUMED_TASKS, outcomes);
    return entry.run ? undefined : 'resume';
  }
  if (goal && goal.status !== 'complete') throw new Error(i18nT('core.there_are_unfinished_goals'));
  if (entry.run || entry.session.isCompacting) throw new Error(i18nT('core.please_wait_for_the'));
  saveGoal(entry, {
    ...goalOptions(args),
    status: 'active',
    rounds: 1,
    maxRounds: sessionPreferences(projectId).goalRounds,
  });
  return 'start';
}

export function goalTools(id: string): ToolDefinition[] {
  const result = (
    goal?: Goal,
    blocker?: Live['goalBlocker'],
    activity?: ReturnType<typeof goalEvidence> & { runningTasks: string[] },
    history?: ReturnType<typeof goalRoundHistory>,
    review?: string,
  ) => ({
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          goal
            ? {
                ...goal,
                ...(blocker && { blocker }),
                ...(activity && { activity }),
                ...(history && { history }),
                ...(review && { review }),
              }
            : null,
        ),
      },
    ],

    details: undefined,
  });
  return [
    {
      name: 'get_goal',
      label: 'get_goal',
      description:
        'Get the current session goal, status, round and resource budgets (cumulative tokens, requests and activeMs, limits in tokens, requests and seconds, grant on resume), and blocker, or null if no goal exists. For an active goal, set includeActivity to review tool outcomes since its last start, edit or resume, and running goal tasks. Activity defaults to 200 recent messages. Set activityScope to span to count all operations and latest observed task outcomes since the last start, edit or resume. countsPartial means the message limit excluded earlier results in this span; partial also covers shortened lists or a resume boundary. For a span review, pass each activity.nextIssues unchanged as issueCursor to read older failures. Only the last issue page returns activity.reviewRef for completion. Use activityRound to audit one round in the current active span, latest operations first by page. Pass history.next as activityCursor with the same round for earlier pages, then use previousRound to move back. Counts cover the entire selected round. Tasks show the last observed status per task in that round. Use task_output for the current status and report.',
      parameters: {
        type: 'object',
        properties: {
          includeActivity: { type: 'boolean' },
          activityScope: { type: 'string', enum: ['recent', 'span'] },
          issueCursor: {
            type: 'object',
            properties: {
              marker: { type: 'string', minLength: 1 },
              before: { type: 'integer', minimum: 0 },
              tasksBefore: { type: 'integer', minimum: 0 },
            },
            required: ['marker', 'before', 'tasksBefore'],
          },
          activityRound: { type: 'integer', minimum: 1 },
          activityCursor: {
            type: 'object',
            properties: {
              marker: { type: 'string', minLength: 1 },
              before: { type: 'integer', minimum: 0 },
              tasksBefore: { type: 'integer', minimum: 0 },
            },
            required: ['marker', 'before', 'tasksBefore'],
          },
        },
      } as ToolDefinition['parameters'],
      execute: async (
        _id,
        {
          includeActivity,
          activityScope,
          issueCursor,
          activityRound,
          activityCursor,
        }: {
          includeActivity?: boolean;
          activityScope?: 'recent' | 'span';
          issueCursor?: GoalIssueCursor;
          activityRound?: number;
          activityCursor?: GoalHistoryCursor;
        },
      ) => {
        const entry = live.get(id);
        if (entry) tickGoal(entry);
        if (
          issueCursor &&
          (activityScope === 'recent' ||
            activityRound !== undefined ||
            entry?.goal?.status !== 'active')
        )
          throw new Error('issueCursor requires an active span summary.');
        if (activityScope && activityRound !== undefined)
          throw new Error('Use activityScope for summaries or activityRound for a single round.');
        if (activityCursor && !activityRound)
          throw new Error('activityCursor requires activityRound.');
        const window = entry?.session.model?.contextWindow ?? 16_384;
        const runningTasks = [...(entry?.goalTasks?.keys() ?? [])];
        const fixedBytes = Buffer.byteLength(
          JSON.stringify({ goal: entry?.goal, blocker: entry?.goalBlocker, runningTasks }),
        );
        const byteLimit = Math.max(1024, Math.min(12_288, window - fixedBytes - 768));
        if (activityRound !== undefined) {
          if (entry?.goal?.status !== 'active') throw new Error('No active goal.');
          const history = goalRoundHistory(
            entry.session.sessionManager.getBranch(),
            entry.goal,
            activityRound,
            activityCursor,
            byteLimit,
          );
          return result(entry.goal, entry.goalBlocker, undefined, history);
        }
        const activity =
          (includeActivity || activityScope || issueCursor) && entry?.goal?.status === 'active'
            ? {
                ...goalEvidence(
                  entry.session.sessionManager.getBranch(),
                  entry.goal,
                  issueCursor ? 'span' : activityScope,
                  issueCursor,
                  byteLimit,
                ),
                runningTasks,
              }
            : undefined;
        if (activity?.nextIssues) delete activity.reviewRef;
        return result(entry?.goal, entry?.goalBlocker, activity);
      },
    },
    {
      name: 'update_goal',
      label: 'update_goal',
      description:
        'Record a verified blocker with status active, blockerKey and reason. Only mark blocked after three consecutive rounds with the same key. Call this tool alone after reviewing other results. Mark complete after verification, or pause only at user request.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['active', 'complete', 'blocked', 'paused'] },
          reviewRef: {
            type: 'string',
            minLength: 1,
            description:
              'For completion with failed or unfinished work, review get_goal with activityScope span and pass its current activity.reviewRef with an explanation in reason.',
          },
          ongoingTasks: {
            type: 'array',
            description:
              'For completion only: identify any goal tasks that are meant to remain running and why. Wait for all other results.',
            items: {
              type: 'object',
              properties: {
                taskId: { type: 'string', minLength: 1 },
                reason: { type: 'string', minLength: 1, maxLength: 512 },
              },
              required: ['taskId', 'reason'],
            },
          },
          blockerKey: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            description:
              'Stable identifier for the same external blocker. Reuse across rounds even when the explanation changes.',
          },
          reason: {
            type: 'string',
            description:
              'Required for blocker checks. For completion after recent failed or unfinished operations, explain the evidence that resolves them or why the outcomes were expected.',
          },
        },
        required: ['status'],
      } as ToolDefinition['parameters'],
      async execute(
        _call,
        {
          status,
          reason,
          blockerKey,
          reviewRef,
          ongoingTasks = [],
        }: {
          status: 'active' | 'complete' | 'blocked' | 'paused';
          reason?: string;
          blockerKey?: string;
          reviewRef?: string;
          ongoingTasks?: { taskId: string; reason: string }[];
        },
        signal,
      ) {
        const entry = live.get(id);
        if (entry?.goal?.status !== 'active') throw new Error('No active goal.');
        if (entry.run?.goalAtRequest !== entry.goal)
          throw new Error(
            'The goal changed during this response. Check the updated objective before reporting its status.',
          );
        const message = entry.run.lastAssistant;
        if (
          message?.role === 'assistant' &&
          message.content.filter((part) => part.type === 'toolCall').length > 1
        )
          throw new Error(
            'Review the results of the other calls first, then call update_goal alone.',
          );
        if (status !== 'paused') {
          if (entry.session.getSteeringMessages().length)
            throw new Error(
              'A new user message is waiting. Read it and reassess the goal before updating its status.',
            );
          if (entry.run.notices.some((notice) => !notice.collected))
            throw new Error('A task result is waiting. Check it before updating the goal.');
        }
        if (status === 'complete' || status === 'blocked') {
          const pending = [...(entry.goalTasks?.keys() ?? [])].filter(
            (taskId) =>
              status !== 'complete' ||
              !ongoingTasks.some((task) => task.taskId === taskId && task.reason.trim()),
          );
          if (pending.length)
            throw new Error(
              'Goal work is still running. Collect these results before settlement: ' +
                pending.join(', '),
            );
        }
        let review;
        if (status === 'complete') {
          const branch = entry.session.sessionManager.getBranch();
          const activity = goalEvidence(
            branch,
            entry.goal,
            'span',
            undefined,
            Math.min(12288, Math.floor((entry.session.model?.contextWindow ?? 16384) / 4)),
          );
          const { counts, recentIssues, observedTasks, reviewRef: currentReview } = activity;
          const taskIssues = observedTasks?.failedOrStopped ?? 0;
          if (currentReview && (currentReview !== reviewRef || !reason?.trim())) {
            const names = [...new Set(recentIssues?.map((item) => item.name))];
            throw new Error(
              'The active goal span contains ' +
                counts.error +
                ' failed and ' +
                counts.unfinished +
                ' unfinished operations' +
                (names.length ? ' (' + names.join(', ') + ')' : '') +
                (taskIssues ? ' and ' + taskIssues + ' failed or stopped tasks' : '') +
                '. Review get_goal with activityScope set to span. Follow each activity.nextIssues as issueCursor until activity.reviewRef is available. Resolve outstanding work first. For expected or superseded failures, pass the current activity.reviewRef as reviewRef and explain the verification evidence in reason.',
            );
          }
          if (entry.goal.budget?.verify) {
            if (exhausted(tickGoal(entry)))
              throw new Error('No remaining budget for independent review.');
            const proposal = entry.goal;
            const tasks = [...(entry.goalTasks?.keys() ?? [])];
            review = await reviewGoal(
              id,
              entry.cwd,
              branch,
              { objective: proposal.objective, reason, ongoingTasks, activity },
              goalMeter(id),
              signal,
            );
            signal?.throwIfAborted();
            if (
              entry.goal !== proposal ||
              entry.run.cancelled ||
              entry.session.getSteeringMessages().length ||
              entry.run.notices.some((notice) => !notice.collected) ||
              tasks.some((taskId) => !entry.goalTasks?.has(taskId))
            )
              throw new Error(
                'The goal, instructions or task results changed during review. Reassess before completing.',
              );
          }
        }
        if (status === 'active' || status === 'blocked') {
          const key = blockerKey?.trim().normalize('NFKC').toLowerCase();
          if (!key || !reason?.trim())
            throw new Error(
              'Provide a stable blockerKey and a reason describing the current check.',
            );
          const round = entry.goal.rounds;
          const previous = entry.goalBlocker;
          const consecutive =
            previous?.key !== key
              ? 1
              : previous.round === round
                ? previous.consecutive
                : previous.round === round - 1
                  ? previous.consecutive + 1
                  : 1;
          entry.goalBlocker = { key, round, consecutive };
          if (status === 'active') return result(entry.goal, entry.goalBlocker);
          if (consecutive < 3)
            throw new Error(
              `This blocker has been checked in ${consecutive} of 3 consecutive rounds. Leave the goal active and recheck it next round.`,
            );
        }
        saveGoal(entry, {
          ...entry.goal,
          status,
          ...((status === 'blocked' || status === 'complete') &&
            reason?.trim() && { reason: reason.trim() }),
        });
        if (status === 'complete' && entry.run) entry.run.completedGoal = entry.goal.objective;
        return result(entry.goal, undefined, undefined, undefined, review);
      },
    },
  ];
}
