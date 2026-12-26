export type Checkpoint = 'admission' | 'settlement';
export type Strategy = 'summarize' | 'trim' | 'precompute';
export type SkipReason =
  | 'disabled'
  | 'cancelled'
  | 'unavailable'
  | 'insufficient_progress'
  | 'below_threshold'
  | 'in_progress'
  | 'superseded'
  | 'pending_input'
  | 'unchanged'
  | 'no_summary'
  | 'inactive';
export type Operation =
  | { action: Strategy; threshold: number; tokens: number; available: number }
  | { action: 'skip'; reason: SkipReason };
export interface Pressure {
  tokens: number | null | undefined;
  contextWindow: number;
}
export interface Lifecycle {
  enabled: boolean;
  threshold: number;
  customTrigger: boolean;
  cancelled: boolean;
  active: boolean;
  busy: boolean;
  pendingInput: boolean;
  summaryFailed: boolean;
}
export function pressurePlan(
  point: Checkpoint,
  life: Lifecycle,
  usage: Pressure | undefined,
): Operation {
  if (!life.enabled) return { action: 'skip', reason: 'disabled' };
  if (!life.active) return { action: 'skip', reason: 'inactive' };
  if (life.cancelled) return { action: 'skip', reason: 'cancelled' };
  if (life.busy) return { action: 'skip', reason: 'in_progress' };
  if (point === 'settlement' && life.pendingInput)
    return { action: 'skip', reason: 'pending_input' };
  if (
    !usage ||
    usage.tokens == null ||
    !Number.isFinite(usage.tokens) ||
    usage.tokens < 0 ||
    !Number.isFinite(usage.contextWindow) ||
    usage.contextWindow <= 0 ||
    !Number.isFinite(life.threshold) ||
    life.threshold <= 0
  )
    return { action: 'skip', reason: 'unavailable' };
  const threshold = Math.min(life.threshold, usage.contextWindow);
  const tokens = usage.tokens;
  const available = Math.max(0, usage.contextWindow - tokens);
  if (tokens >= threshold && (point === 'admission' || life.customTrigger))
    return { action: life.summaryFailed ? 'trim' : 'summarize', threshold, tokens, available };
  if (point === 'settlement' && tokens >= threshold * 0.8) {
    if (life.summaryFailed) return { action: 'skip', reason: 'no_summary' };
    return { action: 'precompute', threshold, tokens, available };
  }
  return { action: 'skip', reason: 'below_threshold' };
}
export function interrupted(life: Lifecycle, point: Checkpoint): SkipReason | undefined {
  if (!life.active) return 'superseded';
  if (life.cancelled) return 'cancelled';
  if (!life.enabled) return 'disabled';
  if (life.pendingInput && point === 'settlement') return 'pending_input';
}
