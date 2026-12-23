import type { HookEvent } from '../../protocol/hook-preferences';
import type { HookPayload } from './events';

export interface TurnSnapshot {
  ordinal: number;
  source: string;
  elapsed_ms: number;
  prompt_count: number;
  tool_calls: number;
  nested_calls: number;
  tool_failures: number;
  permission_requests: number;
  background_tasks: number;
  child_sessions: number;
  compact_count: number;
  stop_attempts: number;
  previous?: PriorTurn;
}
interface PriorTurn {
  id: string;
  status: 'completed' | 'failed' | 'stopped';
  duration_ms: number;
  tool_calls: number;
  tool_failures: number;
}

interface State {
  id: string;
  startedAt: number;
  status: PriorTurn['status'];
  snapshot: TurnSnapshot;
  tools: Set<string>;
}

export class HookTurnContext {
  private current?: State;
  private previous?: PriorTurn;
  private ordinal = 0;

  begin(id: string, source: string) {
    this.current = {
      id,
      startedAt: Date.now(),
      status: 'completed',
      tools: new Set(),
      snapshot: {
        source,
        ordinal: this.ordinal + 1,
        elapsed_ms: 0,
        prompt_count: 0,
        tool_calls: 0,
        nested_calls: 0,
        tool_failures: 0,
        permission_requests: 0,
        background_tasks: 0,
        child_sessions: 0,
        compact_count: 0,
        stop_attempts: 0,
        previous: this.previous,
      },
    };
  }

  prompt(source: string) {
    if (!this.current) return;
    const snapshot = this.current.snapshot;
    if (!snapshot.prompt_count) snapshot.source = source;
    snapshot.prompt_count++;
  }

  note(event: HookEvent, payload: HookPayload) {
    const state = this.current;
    if (!state) return;
    const metrics = state.snapshot;
    switch (event) {
      case 'PreToolUse': {
        const id = payload.tool_use_id;
        if (id && state.tools.has(id)) return;
        if (id) state.tools.add(id);
        metrics.tool_calls++;
        if (payload.parent_tool_use_id) metrics.nested_calls++;
        break;
      }
      case 'PermissionRequest':
        metrics.permission_requests++;
        break;
      case 'PostToolUse':
        if (payload.tool_facts?.status === 'background') metrics.background_tasks++;
        break;
      case 'PostToolUseFailure':
        metrics.tool_failures++;
        break;
      case 'PostCompact':
        metrics.compact_count++;
        break;
      case 'Stop':
      case 'SubagentStop':
        metrics.stop_attempts++;
        break;
      case 'TurnFailed':
        state.status = 'failed';
        break;
      case 'TurnCancelled':
        state.status = 'stopped';
        break;
    }
  }

  snapshot(children: number): TurnSnapshot | undefined {
    const state = this.current;
    if (!state) return;
    return {
      ...state.snapshot,
      child_sessions: children,
      elapsed_ms: Math.max(0, Date.now() - state.startedAt),
    };
  }

  finish(accepted: boolean) {
    const state = this.current;
    this.current = undefined;
    if (!state || !accepted) return;
    this.ordinal = state.snapshot.ordinal;
    this.previous = {
      id: state.id,
      status: state.status,
      duration_ms: Math.max(0, Date.now() - state.startedAt),
      tool_calls: state.snapshot.tool_calls,
      tool_failures: state.snapshot.tool_failures,
    };
  }

  last() {
    return this.previous;
  }

  reset() {
    this.current = undefined;
    this.previous = undefined;
    this.ordinal = 0;
  }
}
