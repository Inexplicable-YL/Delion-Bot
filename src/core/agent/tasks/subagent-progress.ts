import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';

function targetOf(args: unknown): string {
  const input = (args ?? {}) as Record<string, unknown>;
  const target = ['command', 'path', 'pattern', 'query', 'url']
    .map((key) => input[key])
    .find((item): item is string => typeof item === 'string');
  return target?.slice(0, 256).split(/\r?\n/, 1)[0] ?? '';
}

export type SubagentProgressView = {
  started: number;
  completed: number;
  failed: number;
  active: string[];
  interrupted: number;
};

export class SubagentProgress {
  private readonly calls = new Map<string, { name: string; target: string }>();
  private completed = 0;
  private failed = 0;
  private interrupted = 0;

  finish() {
    this.interrupted += this.calls.size;
    this.calls.clear();
  }

  get steps() {
    return this.completed + this.failed + this.interrupted + this.calls.size;
  }

  get current() {
    return [...this.calls.values()].at(-1);
  }

  snapshot(): SubagentProgressView {
    return {
      started: this.steps,
      interrupted: this.interrupted,
      completed: this.completed,
      failed: this.failed,
      active: [...this.calls.values()].map((call) => call.name),
    };
  }

  observe(event: AgentSessionEvent) {
    if (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return false;
    if (event.parentToolCallId) return false;
    if (event.type === 'tool_execution_start') {
      this.calls.set(event.toolCallId, { name: event.toolName, target: targetOf(event.args) });
      return true;
    }
    if (!this.calls.delete(event.toolCallId)) return false;
    if (event.isError) this.failed++;
    else this.completed++;
    return true;
  }
}
