import { PhaseClock } from './evaluation/phase-clock';
import { DeliveryEvidence } from './evaluation/delivery';
import { assessTurn } from './evaluation/assessment';
import type { CompactionScheduler } from './compaction/scheduler';
import { AttemptLedger, registerAttempts } from './attempts';
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { channel } from 'node:diagnostics_channel';
import { Redactor } from '../../../data/diagnostics/redact';
import { RequestActivity } from './requests';
import { ToolActivity } from './tools';
import { Intervals } from './activity';
const channelName = 'nisyro.agent.turn.report';
const reports = channel(channelName);
const strictRedactor = new Redactor({ strict: true, limits: { text: 1024 } });
export interface TurnModelInfo {
  provider: string;
  api: string;
  id: string;
  contextWindow: number;
}
export interface TurnIdentity {
  sessionId: string;
  turnId: string;
  source: 'direct' | 'background' | 'scheduled' | 'subagent';
  readOnly: boolean;
  model?: TurnModelInfo;
}
interface Settlement {
  compaction?: ReturnType<CompactionScheduler['snapshot']>;
  status: 'completed' | 'stopped' | 'failed' | 'waiting_input';
  cancelled?: boolean | 'goal' | 'user';
  runaway?: string;
  goalLimited?: boolean;
  hookHalted?: boolean;
  failure?: string;
}
function outcome(value: Settlement) {
  if (value.status === 'waiting_input') return 'waiting_input';
  if (value.cancelled === 'user') return 'user_cancelled';
  if (value.cancelled === 'goal' || value.goalLimited) return 'goal_budget';
  if (value.hookHalted) return 'hook_halted';
  if (value.runaway) return 'repeated_tool';
  return value.status;
}
export class TurnReport {
  readonly attempts: AttemptLedger;
  private requests = new RequestActivity();
  private tools = new ToolActivity();
  private agent = new Intervals();
  private step = new Intervals();
  private started: number;
  private readonly phases: PhaseClock;
  private readonly delivery: DeliveryEvidence;
  private firstEvent?: number;
  private lastEvent?: number;
  private firstReply?: number;
  private firstAction?: number;
  private skipped = 0;
  private agentEnds = 0;
  private retryingEnds = 0;
  private settled = 0;
  private aborted = 0;
  private stepEnds = 0;
  private maxSteering = 0;
  private maxFollowUps = 0;
  private queued = 0;
  private userMessages = 0;
  private customMessages = 0;
  private events = 0;
  private closed = false;
  constructor(
    private identity: TurnIdentity,
    private now: () => number = () => performance.now(),
  ) {
    this.attempts = new AttemptLedger(now);
    this.started = now();
    this.phases = new PhaseClock(this.started);
    this.delivery = new DeliveryEvidence(this.started);
  }
  observe = (event: AgentSessionEvent) => {
    if (this.closed) return;
    const now = this.now();
    this.firstEvent ??= now;
    this.lastEvent = now;
    this.events++;
    try {
      this.phases.observe(event, now);
      this.delivery.observe(event, now);
      this.requests.observe(event, now);
      switch (event.type) {
        case 'agent_start':
          this.agent.start(now);
          break;
        case 'agent_end':
          this.agent.stop(now);
          this.agentEnds++;
          if (event.willRetry) this.retryingEnds++;
          break;
        case 'agent_settled':
          this.settled++;
          if (event.aborted) this.aborted++;
          break;
        case 'turn_start':
          this.step.start(now);
          break;
        case 'turn_end':
          this.step.stop(now);
          this.stepEnds++;
          break;
        case 'message_end':
          if (event.message.role === 'user') this.userMessages++;
          else if (event.message.role === 'custom') this.customMessages++;
          break;
        case 'message_update':
          if (
            event.assistantMessageEvent.type === 'text_delta' &&
            event.assistantMessageEvent.delta.length
          )
            this.firstReply ??= now;
          break;
        case 'tool_execution_start':
          this.firstAction ??= now;
          this.tools.start(event, now);
          break;
        case 'tool_execution_update':
          this.tools.update(event);
          break;
        case 'tool_execution_end':
          this.tools.end(event, now);
          break;
        case 'queue_update':
          this.queued++;
          this.maxSteering = Math.max(this.maxSteering, event.steering.length);
          this.maxFollowUps = Math.max(this.maxFollowUps, event.followUp.length);
          break;
      }
    } catch {
      this.skipped++;
    }
  };
  finalizing() {
    if (!this.closed) this.phases.finalize(this.now());
  }
  finish(settlement: Settlement) {
    if (this.closed) return;
    this.closed = true;
    const now = this.now();
    const elapsed = (timestamp?: number) =>
      timestamp === undefined ? undefined : Math.max(0, Math.round(timestamp - this.started));
    const attempts = this.attempts.close();
    const requestSummary = this.requests.snapshot(now);
    const toolSummary = this.tools.close(now);
    const errors: Array<{ stage: string; code: string; tool?: string; snippet: string }> = [
      ...requestSummary.errorExcerpts,
      ...toolSummary.errorExcerpts,
    ];
    if (settlement.status === 'failed' && settlement.failure && settlement.failure.trim()) {
      const snippet = strictRedactor.text(settlement.failure.trim().slice(0, 4096), 1024);
      if (snippet) errors.push({ stage: 'turn', code: 'TURN_FAILED', snippet });
    }
    const model =
      this.identity.model || requestSummary.model
        ? {
            provider: requestSummary.model?.provider ?? this.identity.model?.provider ?? 'unknown',
            api: requestSummary.model?.api ?? this.identity.model?.api ?? 'unknown',
            id: requestSummary.model?.id ?? this.identity.model?.id ?? 'unknown',
            contextWindow: this.identity.model?.contextWindow ?? 0,
          }
        : undefined;
    return {
      schemaVersion: 2,
      evaluation: assessTurn(
        settlement.status,
        this.delivery.finish(now),
        this.phases.finish(now),
        settlement.compaction,
        attempts,
      ),
      ...this.identity,
      model,
      status: settlement.status,
      outcome: outcome(settlement),
      events: this.events,
      skipped: this.skipped,
      durationMs: elapsed(now),
      firstEventMs: elapsed(this.firstEvent),
      lastEventMs: elapsed(this.lastEvent),
      firstReplyMs: elapsed(this.firstReply),
      firstActionMs: elapsed(this.firstAction),
      agent: {
        ...this.agent.snapshot(now),
        ends: this.agentEnds,
        retrying: this.retryingEnds,
        settled: this.settled,
        aborted: this.aborted,
      },
      steps: { ...this.step.snapshot(now), ends: this.stepEnds },
      queue: {
        updates: this.queued,
        steeringPeak: this.maxSteering,
        followUpPeak: this.maxFollowUps,
        userMessages: this.userMessages,
        customMessages: this.customMessages,
      },
      requests: requestSummary,
      attempts,
      tools: toolSummary,
      errors: errors.slice(0, 4),
    };
  }
}
export function observeTurn(session: Pick<AgentSession, 'subscribe'>, identity: TurnIdentity) {
  const report = new TurnReport(identity);
  const unsubscribe = session.subscribe(report.observe);
  const release = registerAttempts(identity, report.attempts);
  let closed = false;
  const close = (settlement: Settlement) => {
    if (closed) return;
    closed = true;
    release();
    unsubscribe();
    const summary = report.finish(settlement);
    if (summary && reports.hasSubscribers) reports.publish(summary);
  };
  return Object.assign(close, { finalizing: () => report.finalizing() });
}
