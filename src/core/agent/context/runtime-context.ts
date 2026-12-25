import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { questionPolicyPrompt, type QuestionPolicy } from '../../capabilities/ask-user';
import { textTokens } from './text-cost';
import { segmentStart } from './request-prefix';
import { escapeQuotedTags, reminderParts, systemReminderService } from './system-reminder';
import { budgetNotice, pressureLevel, type ContextPressure } from './system-reminder/budget';

const RUNTIME_CONTEXT = 'nisyro-context';

export type RuntimeContextSections = Record<string, string | null>;

export interface RuntimeContextDetails {
  sections: RuntimeContextSections;
  full: boolean;
  goalRound?: string;
  budget?: {
    window: number;
    inputLimit: number;
    pressure: ContextPressure;
    advice?: string;
    autoCompactAt?: number;
    remaining?: number;
  };
}

export function runtimeContextDetails(message: AgentMessage): RuntimeContextDetails | undefined {
  if (message.role !== 'custom') return;
  const runtime = reminderParts(message).find((part) => part.customType === RUNTIME_CONTEXT);
  const details = runtime?.details as Partial<RuntimeContextDetails> | undefined;
  return details &&
    typeof details.full === 'boolean' &&
    details.sections &&
    typeof details.sections === 'object'
    ? (details as RuntimeContextDetails)
    : undefined;
}

function changedContextSections(previous: RuntimeContextSections, current: RuntimeContextSections) {
  const entries: RuntimeContextSections = {};
  for (const [name, value] of Object.entries(current))
    if (!Object.hasOwn(previous, name) || previous[name] !== value) entries[name] = value;
  for (const name of Object.keys(previous)) if (!Object.hasOwn(current, name)) entries[name] = null;
  return entries;
}

function renderContextSections(sections: Record<string, string | null>) {
  const reminder = systemReminderService.build({ sections });
  return `<nisyro-context>\n${escapeQuotedTags(reminder, ['nisyro-context'])}\n</nisyro-context>`;
}

export function runtimeSnapshot(message: AgentMessage, sections: Set<string>) {
  const details = runtimeContextDetails(message);
  const budget = details?.budget;
  if (!details || budget?.remaining === undefined) return;
  for (const name of Object.keys(details.sections)) sections.add(name);
  return {
    full: details.full,
    render: () =>
      renderContextSections({
        ...Object.fromEntries([...sections].map((name) => [name, null])),
        ...details.sections,
        docs: null,
        ...(details.goalRound && { goal_round: details.goalRound }),
        context_budget: budgetNotice(budget),
      }),
  };
}

export function runtimeContextUpdate(
  messages: readonly AgentMessage[],
  current: RuntimeContextSections,
  usage: {
    questionPolicy?: QuestionPolicy;
    modelId?: string;
    tokens: number;
    window: number;
    inputLimit: number;
    autoCompactAt?: number;
    pressureAdvice?: () => string | undefined;
  },
  goalRound?: string,
) {
  const start = segmentStart(messages);
  let latest: RuntimeContextDetails | undefined;
  let complete = false;
  for (let index = messages.length - 1; index >= start; index--) {
    const details = runtimeContextDetails(messages[index]!);
    if (!details) continue;
    latest ??= details;
    if (details.full) {
      complete = true;
      break;
    }
  }
  const previous = complete ? latest : undefined;
  if (usage.questionPolicy) {
    const policy = questionPolicyPrompt(usage.questionPolicy, previous?.sections.question_policy);
    if (policy) current = { ...current, question_policy: policy };
  }
  const sections: RuntimeContextSections = previous
    ? changedContextSections(previous.sections, current)
    : { ...current, docs: null };
  if (sections.goal && goalRound) sections.goal_round = goalRound;
  const changed = Object.keys(sections).length > 0;
  const { window, inputLimit } = usage;
  const autoCompactAt =
    usage.autoCompactAt !== undefined && usage.autoCompactAt < inputLimit
      ? usage.autoCompactAt
      : undefined;
  const threshold = autoCompactAt ?? inputLimit;
  const sameWindow =
    previous?.budget?.window === window &&
    previous.budget.inputLimit === inputLimit &&
    previous.budget.autoCompactAt === autoCompactAt;
  const additional = changed ? renderContextSections(sections) : '';
  const used = usage.tokens + textTokens(additional, usage.modelId);
  const pressure = pressureLevel(
    used,
    threshold,
    sameWindow ? previous?.budget?.pressure : undefined,
  );
  if (!changed && sameWindow && previous?.budget?.pressure === pressure) return;
  const remaining = Math.max(0, threshold - used);
  const budget = {
    window,
    inputLimit,
    pressure,
    remaining,
    ...(pressure !== 'normal' && usage.pressureAdvice && { advice: usage.pressureAdvice() }),
    ...(autoCompactAt !== undefined && { autoCompactAt }),
  };
  const details: RuntimeContextDetails = {
    sections: current,
    full: !complete,
    ...(current.goal && goalRound && { goalRound }),
    budget,
  };
  return {
    role: 'custom' as const,
    customType: RUNTIME_CONTEXT,
    content: renderContextSections({ ...sections, context_budget: budgetNotice(budget) }),
    display: false,
    details,
    timestamp: Date.now(),
  };
}
