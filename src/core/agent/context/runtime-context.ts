import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { extraTokenUnits } from './text-cost';
import { segmentStart } from './request-prefix';

const RUNTIME_CONTEXT = 'delion-context';

export type RuntimeContextSections = Record<string, string | null>;

interface RuntimeContextDetails {
  sections: RuntimeContextSections;
  full: boolean;
  goalRound?: string;
  budget?: {
    window: number;
    inputLimit: number;
    pressure: Pressure;
    advice?: string;
    autoCompactAt?: number;
    remaining?: number;
  };
}

function runtimeContextDetails(message: AgentMessage): RuntimeContextDetails | undefined {
  if (message.role !== 'custom' || message.customType !== RUNTIME_CONTEXT) return undefined;
  const details = message.details as Partial<RuntimeContextDetails> | undefined;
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
  const text = Object.entries(sections).flatMap(([name, value]) =>
    value === null
      ? [`Removed system prompt section "${name}".`]
      : value
        ? [`Updated system prompt section "${name}":\n\n${value}`]
        : [],
  );
  return `<delion-context>\n${text.join('\n\n')}\n</delion-context>`;
}

type Pressure = 'normal' | 'watch' | 'tight' | 'critical';

function pressureLevel(used: number, limit: number, previous?: Pressure): Pressure {
  const ratio = used / limit;
  if (ratio >= 0.95 || (previous === 'critical' && ratio >= 0.9)) return 'critical';
  if (ratio >= 0.85 || ((previous === 'critical' || previous === 'tight') && ratio >= 0.8))
    return 'tight';
  if (ratio >= 0.7 || (previous && previous !== 'normal' && ratio >= 0.65)) return 'watch';
  return 'normal';
}

const guidance: Record<Pressure, string> = {
  normal: 'Keep tool reads and output proportionate to the context window.',
  watch: 'Prefer targeted searches and short excerpts. Avoid repeating large tool outputs.',
  tight:
    'Limit new reads to the evidence needed for the current step. Preserve key decisions, file paths and remaining checks for continuation.',
  critical:
    'Compaction may be imminent. Record unfinished work and verification status concisely. Avoid bulk output and do not repeat completed actions.',
};

function budgetNotice({
  window,
  pressure,
  advice,
  autoCompactAt,
  remaining,
}: NonNullable<RuntimeContextDetails['budget']>) {
  const boundary =
    autoCompactAt === undefined
      ? 'the response reserve'
      : 'automatic compaction at ' + autoCompactAt + ' tokens';
  return `At this update, approximately ${remaining} input tokens remain before ${boundary} in a ${window}-token window. ${guidance[pressure]}${advice ? ' ' + advice : ''}`;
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
  const used = usage.tokens + Math.ceil((additional.length + extraTokenUnits(additional)) / 4);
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
