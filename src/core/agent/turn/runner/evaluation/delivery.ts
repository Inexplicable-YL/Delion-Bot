import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { AssistantMessage } from '@earendil-works/pi-ai';
type Outcome =
  | 'answered'
  | 'tool_only'
  | 'reasoning_only'
  | 'empty'
  | 'partial'
  | 'interrupted'
  | 'deferred'
  | 'missing';
interface ToolTrace {
  ordinal: number;
  state: 'requested' | 'active' | 'succeeded' | 'failed';
  requestAt: number;
  startAt?: number;
}
export class DeliveryEvidence {
  private readonly calls = new Map<string, ToolTrace>();
  private readonly issues = {
    duplicateRequests: 0,
    duplicateStarts: 0,
    duplicateEnds: 0,
    untrackedStarts: 0,
    untrackedResults: 0,
    misordered: 0,
    dropped: 0,
  };
  private ordinal = 0;
  private starts = 0;
  private replies = 0;
  private empty = 0;
  private reasoningOnly = 0;
  private toolOnly = 0;
  private truncated = 0;
  private requested = 0;
  private rejected = 0;
  private completed = 0;
  private failed = 0;
  private longestWait = 0;
  private latest?: number;
  private previousFailure = false;
  private recovered = 0;
  private consecutiveErrors = 0;
  private maxErrors = 0;
  private firstAnswer?: number;
  private bytes = 0;
  private maxCalls = 0;
  private last: Outcome = 'missing';
  constructor(private readonly since: number) {}
  private request(id: string, now: number) {
    if (this.calls.has(id)) {
      this.issues.duplicateRequests++;
      return;
    }
    if (this.calls.size >= 8192) {
      this.issues.dropped++;
      return;
    }
    this.calls.set(id, { ordinal: this.ordinal, state: 'requested', requestAt: now });
  }
  private message(message: AssistantMessage, now: number) {
    this.ordinal++;
    let visible = false;
    let reasoning = false;
    let tools = 0;
    const failed = message.stopReason === 'error' || message.stopReason === 'aborted';
    for (const item of message.content) {
      if (item.type === 'text') {
        if (item.text.trim()) visible = true;
        this.bytes += Buffer.byteLength(item.text);
      } else if (item.type === 'thinking') reasoning = true;
      else if (item.type === 'toolCall') {
        tools++;
        if (item.argumentsError) this.rejected++;
        if (!failed) {
          this.requested++;
          this.request(item.id, now);
        }
      }
    }
    this.maxCalls = Math.max(this.maxCalls, tools);
    if (failed) {
      this.last = 'interrupted';
      this.previousFailure = true;
      return;
    }
    if (this.previousFailure) {
      this.recovered++;
      this.previousFailure = false;
    }
    if (message.stopReason === 'deferred') {
      this.last = 'deferred';
      return;
    }
    if (visible) {
      this.replies++;
      this.firstAnswer ??= now;
      this.last = 'answered';
    } else if (tools) {
      this.toolOnly++;
      this.last = 'tool_only';
    } else if (reasoning) {
      this.reasoningOnly++;
      this.last = 'reasoning_only';
    } else {
      this.empty++;
      this.last = 'empty';
    }
    if (message.stopReason === 'length') {
      this.truncated++;
      this.last = 'partial';
    }
  }
  private start(id: string, now: number) {
    const prior = this.calls.get(id);
    if (!prior) {
      this.issues.untrackedStarts++;
      this.request(id, now);
    } else if (prior.state !== 'requested') {
      this.issues.duplicateStarts++;
      return;
    }
    const trace = this.calls.get(id);
    if (!trace) return;
    trace.startAt = now;
    trace.state = 'active';
    this.starts++;
    this.longestWait = Math.max(this.longestWait, now - trace.requestAt);
  }
  private end(id: string, error: boolean, now: number) {
    const call = this.calls.get(id);
    if (!call) {
      this.issues.untrackedResults++;
      return;
    }
    if (call.state === 'succeeded' || call.state === 'failed') {
      this.issues.duplicateEnds++;
      return;
    }
    if (
      call.state === 'requested' ||
      call.ordinal > this.ordinal ||
      now < (call.startAt ?? call.requestAt)
    )
      this.issues.misordered++;
    call.state = error ? 'failed' : 'succeeded';
    this.latest = now;
    if (error) {
      this.failed++;
      this.consecutiveErrors++;
      this.maxErrors = Math.max(this.maxErrors, this.consecutiveErrors);
    } else {
      this.completed++;
      this.consecutiveErrors = 0;
    }
  }
  observe(event: AgentSessionEvent, now: number) {
    switch (event.type) {
      case 'message_end':
        if (event.message.role === 'assistant') this.message(event.message, now);
        break;
      case 'tool_execution_start':
        this.start(event.toolCallId, now);
        break;
      case 'tool_execution_end':
        this.end(event.toolCallId, event.isError, now);
        break;
    }
  }
  finish(now: number) {
    let waiting = 0;
    let active = 0;
    for (const item of this.calls.values()) {
      if (item.state === 'requested') waiting++;
      if (item.state === 'active') active++;
    }
    return {
      response: {
        last: this.last,
        count: this.ordinal,
        answered: this.replies,
        empty: this.empty,
        reasoningOnly: this.reasoningOnly,
        toolOnly: this.toolOnly,
        partial: this.truncated,
        bytes: this.bytes,
        recovered: this.recovered,
        firstAnswerMs:
          this.firstAnswer === undefined
            ? undefined
            : Math.max(0, Math.round(this.firstAnswer - this.since)),
      },
      actions: {
        requested: this.requested,
        invalidArguments: this.rejected,
        started: this.starts,
        completed: this.completed,
        failed: this.failed,
        peakBatch: this.maxCalls,
        maxConsecutiveFailures: this.maxErrors,
        waiting,
        active,
        longestWaitMs: Math.round(this.longestWait),
        afterLastToolMs:
          this.latest === undefined ? undefined : Math.max(0, Math.round(now - this.latest)),
      },
      issues: { ...this.issues },
    };
  }
}
