export type ContextPressure = 'normal' | 'watch' | 'tight' | 'critical';

export interface BudgetNoticeInput {
  window: number;
  pressure: ContextPressure;
  advice?: string;
  autoCompactAt?: number;
  remaining?: number;
}

const guidance: Record<ContextPressure, string> = {
  normal: 'Keep tool reads and output proportionate to the context window.',
  watch: 'Prefer targeted searches and short excerpts. Avoid repeating large tool outputs.',
  tight:
    'Limit new reads to the evidence needed for the current step. Preserve key decisions, file paths and remaining checks for continuation.',
  critical:
    'Compaction may be imminent. Record unfinished work and verification status concisely. Avoid bulk output and do not repeat completed actions.',
};

export function pressureLevel(
  used: number,
  limit: number,
  previous?: ContextPressure,
): ContextPressure {
  if (!(limit > 0)) return 'critical';
  const ratio = used / limit;
  if (ratio >= 0.95 || (previous === 'critical' && ratio >= 0.9)) return 'critical';
  if (ratio >= 0.85 || ((previous === 'critical' || previous === 'tight') && ratio >= 0.8))
    return 'tight';
  if (ratio >= 0.7 || (previous && previous !== 'normal' && ratio >= 0.65)) return 'watch';
  return 'normal';
}

export function budgetNotice({
  window,
  pressure,
  advice,
  autoCompactAt,
  remaining,
}: BudgetNoticeInput) {
  const boundary =
    autoCompactAt === undefined
      ? 'the response reserve'
      : 'automatic compaction at ' + autoCompactAt + ' tokens';
  const remainingNotice =
    remaining === undefined
      ? ''
      : `At this update, approximately ${remaining} input tokens remain before ${boundary} in a ${window}-token window. `;
  return `${remainingNotice}${guidance[pressure]}${advice ? ' ' + advice : ''}`;
}
