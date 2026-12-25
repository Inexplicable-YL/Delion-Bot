import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { Activity, Distribution } from './activity';

type Start = Extract<AgentSessionEvent, { type: 'tool_execution_start' }>;
type End = Extract<AgentSessionEvent, { type: 'tool_execution_end' }>;
type Update = Extract<AgentSessionEvent, { type: 'tool_execution_update' }>;
type Category = 'program' | 'connector' | 'command' | 'read' | 'edit' | 'control' | 'other';
type Disposition = 'completed' | 'failed' | 'interrupted' | 'denied' | 'skipped';
interface Span {
  start: number;
  category: Category;
  parent?: string;
  updates: number;
}
const latencyBuckets = [
  1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 300000,
];
function category(name: string): Category {
  if (name.startsWith('mcp_')) return 'connector';
  switch (name) {
    case 'run_code':
    case 'save_run_code_script':
      return 'program';
    case 'command':
    case 'bash':
      return 'command';
    case 'read':
    case 'find':
    case 'grep':
    case 'ls':
    case 'session_read':
    case 'session_search':
      return 'read';
    case 'write':
    case 'edit':
      return 'edit';
    case 'ask_user':
    case 'exit_plan_mode':
    case 'tool_search':
      return 'control';
    default:
      return 'other';
  }
}
function record(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
function failure(result: unknown): Disposition | undefined {
  if (!record(result) || !record(result.details)) return;
  switch (result.details.errorCode) {
    case 'PERMISSION_CHANGED':
    case 'PERMISSION_DENIED':
    case 'SANDBOX_DENIED':
      return 'denied';
    case 'ABORTED':
    case 'CANCELLED':
    case 'TOOL_CANCELLED':
      return 'interrupted';
  }
}
function classify(event: End): Disposition {
  const reason = failure(event.result);
  if (reason) return reason;
  if (event.isError && event.durationMs === undefined) return 'skipped';
  return event.isError ? 'failed' : 'completed';
}
class Totals {
  private readonly latency = new Distribution(latencyBuckets);
  private statuses: Record<Disposition, number> = {
    completed: 0,
    failed: 0,
    interrupted: 0,
    denied: 0,
    skipped: 0,
  };
  private updates = 0;
  private nested = 0;
  private elapsed = 0;
  record(span: Span, disposition: Disposition, now: number, duration?: number) {
    const elapsed = Math.max(0, now - span.start);
    this.elapsed += elapsed;
    this.statuses[disposition]++;
    this.updates += span.updates;
    if (span.parent) this.nested++;
    if (duration !== undefined) this.latency.record(duration);
  }
  snapshot() {
    return {
      statuses: { ...this.statuses },
      updates: this.updates,
      children: this.nested,
      elapsedMs: Math.round(this.elapsed),
      executionMs: this.latency.snapshot(),
    };
  }
}
export class ToolActivity {
  private readonly parents = new Activity();
  private readonly nested = new Activity();
  private readonly totals = new Totals();
  private readonly groups = new Map<Category, Totals>();
  private readonly running = new Map<string, Span>();
  private orphanEnds = 0;
  private duplicateStarts = 0;
  private orphanUpdates = 0;
  private missingParents = 0;
  private renamed = 0;
  private overflow = 0;
  start(event: Start, now: number) {
    const id = event.toolCallId;
    if (this.running.has(id)) {
      this.duplicateStarts++;
      return;
    }
    if (this.running.size >= 4096) {
      this.overflow++;
      return;
    }
    const parent = event.parentToolCallId;
    if (parent && !this.running.has(parent)) this.missingParents++;
    this.running.set(id, { category: category(event.toolName), parent, start: now, updates: 0 });
    if (parent) this.nested.begin(now);
    else this.parents.begin(now);
  }
  update(event: Update) {
    const span = this.running.get(event.toolCallId);
    if (span) span.updates++;
    else this.orphanUpdates++;
  }
  end(event: End, now: number) {
    const span = this.running.get(event.toolCallId);
    if (!span) {
      this.orphanEnds++;
      return;
    }
    if (category(event.toolName) !== span.category) this.renamed++;
    this.running.delete(event.toolCallId);
    this.complete(span, classify(event), now, event.durationMs);
  }
  private complete(span: Span, status: Disposition, now: number, duration?: number) {
    const group = this.groups.get(span.category) ?? new Totals();
    this.groups.set(span.category, group);
    group.record(span, status, now, duration);
    this.totals.record(span, status, now, duration);
    if (span.parent) this.nested.end(now);
    else this.parents.end(now);
  }
  close(now: number) {
    const abandoned = this.running.size;
    for (const span of this.running.values()) this.complete(span, 'interrupted', now);
    this.running.clear();
    return {
      parents: this.parents.snapshot(now),
      nested: this.nested.snapshot(now),
      total: this.totals.snapshot(),
      categories: Object.fromEntries(
        [...this.groups].map(([name, group]) => [name, group.snapshot()]),
      ),
      anomalies: {
        abandoned,
        renamed: this.renamed,
        missingParents: this.missingParents,
        duplicateStarts: this.duplicateStarts,
        orphanEnds: this.orphanEnds,
        orphanUpdates: this.orphanUpdates,
        overflow: this.overflow,
      },
    };
  }
}
