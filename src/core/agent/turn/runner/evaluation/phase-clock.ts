import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
type Phase = 'idle' | 'model' | 'tools' | 'retry' | 'compaction' | 'finalization';
interface PhaseTimes {
  ms: number;
  longestMs: number;
  entries: number;
}
function span(): PhaseTimes {
  return { ms: 0, longestMs: 0, entries: 0 };
}
export class PhaseClock {
  private durations: Record<Phase, PhaseTimes> = {
    idle: span(),
    model: span(),
    tools: span(),
    retry: span(),
    compaction: span(),
    finalization: span(),
  };
  private current: Phase = 'idle';
  private since: number;
  private last: number;
  private readonly tools = new Set<string>();
  private requests = 0;
  private compacting = false;
  private retrying = false;
  private finishing = false;
  private invalidTimes = 0;
  private incomplete = 0;
  private switches = 0;
  private overlap = 0;
  private peak = 0;
  private toolWork = 0;
  constructor(private readonly start: number) {
    this.since = start;
    this.last = start;
    this.durations.idle.entries = 1;
  }
  private tick(now: number) {
    if (!Number.isFinite(now) || now < this.last) {
      this.invalidTimes++;
      return this.last;
    }
    const gap = now - this.last;
    if (this.tools.size > 1 || (this.tools.size && this.requests > 0)) this.overlap += gap;
    this.toolWork += this.tools.size * gap;
    this.last = now;
    return now;
  }
  private phase(): Phase {
    if (this.compacting) return 'compaction';
    if (this.retrying) return 'retry';
    if (this.tools.size) return 'tools';
    if (this.requests) return 'model';
    return this.finishing ? 'finalization' : 'idle';
  }
  private transition(now: number) {
    const next = this.phase();
    if (next === this.current) return;
    this.accrue(now);
    this.current = next;
    this.durations[next].entries++;
    this.switches++;
  }
  private accrue(now: number) {
    const current = this.durations[this.current];
    const elapsed = now - this.since;
    current.ms += elapsed;
    current.longestMs = Math.max(elapsed, current.longestMs);
    this.since = now;
  }
  finalize(now: number) {
    this.finishing = true;
    this.transition(this.tick(now));
  }
  observe(event: AgentSessionEvent, now: number) {
    const time = this.tick(now);
    switch (event.type) {
      case 'message_start':
        if (event.message.role === 'assistant') this.requests++;
        break;
      case 'message_end':
        if (event.message.role === 'assistant') {
          if (this.requests) this.requests--;
          else this.incomplete++;
        }
        break;
      case 'tool_execution_start':
        if (this.tools.has(event.toolCallId) || this.tools.size >= 4096) this.incomplete++;
        else this.tools.add(event.toolCallId);
        this.peak = Math.max(this.peak, this.tools.size);
        break;
      case 'tool_execution_end':
        if (!this.tools.delete(event.toolCallId)) this.incomplete++;
        break;
      case 'compaction_start':
        this.compacting = true;
        break;
      case 'compaction_end':
        this.compacting = false;
        break;
      case 'auto_retry_start':
        this.retrying = true;
        break;
      case 'auto_retry_end':
        this.retrying = false;
        break;
      case 'agent_end':
        if (this.requests) {
          this.incomplete += this.requests;
          this.requests = 0;
        }
        break;
      default:
        return;
    }
    this.transition(time);
  }
  finish(now: number) {
    const end = this.tick(now);
    this.accrue(end);
    const total = Math.max(0, end - this.start);
    const phases = Object.fromEntries(
      Object.entries(this.durations).map(([name, info]) => [
        name,
        {
          entries: info.entries,
          ms: Math.round(info.ms),
          longestMs: Math.round(info.longestMs),
          share: total ? info.ms / total : 0,
        },
      ]),
    );
    return {
      phases,
      totalMs: Math.round(total),
      switches: this.switches,
      invalidTimes: this.invalidTimes,
      unmatched: this.incomplete,
      openTools: this.tools.size,
      openRequests: this.requests,
      overlapMs: Math.round(this.overlap),
      peakTools: this.peak,
      toolWorkMs: Math.round(this.toolWork),
    };
  }
}
