import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { ToolBatch, isMissingToolResult } from '../session/repair';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
type Input = {
  assistantId: string;
  resultId: string;
  args: object;
};

export const hasInputHistory = (name: string) =>
  name === 'write' || name === 'edit' || name === 'run_code';

export class RecordedInputs {
  private readonly inputs = new Map<Result, Input>();
  private readonly edited = new Set<string>();
  private batch?: { id: string; calls: ToolBatch };
  private anchor?: SessionEntry;
  private length = 0;
  private last?: { args: object; text: string };

  refresh(branch: readonly SessionEntry[]) {
    if (this.length && branch[this.length - 1] !== this.anchor) {
      this.inputs.clear();
      this.edited.clear();
      this.batch = undefined;
      this.last = undefined;
      this.length = 0;
    }
    for (let i = this.length; i < branch.length; i++) {
      const entry = branch[i]!;
      if (entry.type === 'context_edit') this.edited.add(entry.targetId);
      if (
        entry.type === 'context_edit' ||
        entry.type === 'branch_summary' ||
        entry.type === 'compaction'
      )
        this.batch = undefined;
      if (entry.type !== 'message') continue;
      const message = entry.message;
      if (message.role === 'assistant') {
        this.batch = { id: entry.id, calls: new ToolBatch(message) };
      } else if (message.role === 'toolResult' && this.batch) {
        const call = this.batch.calls.pending.get(message.toolCallId);
        if (
          !call ||
          !this.batch.calls.accept(message) ||
          isMissingToolResult(message) ||
          !hasInputHistory(call.name)
        )
          continue;
        this.inputs.set(message, {
          assistantId: this.batch.id,
          resultId: entry.id,
          args: call.arguments,
        });
      } else if (message.role !== 'system') this.batch = undefined;
    }
    this.length = branch.length;
    this.anchor = branch.at(-1);
  }

  read(result: Result, callOffset?: number) {
    const input = this.inputs.get(result);
    if (!input || this.edited.has(input.assistantId) || this.edited.has(input.resultId)) return;
    const child =
      callOffset !== undefined && result.toolName === 'run_code'
        ? result.nestedCalls?.calls[callOffset]
        : undefined;
    if (callOffset !== undefined && (!child || !hasInputHistory(child.name) || !child.arguments))
      return;
    const args = child?.arguments ?? input.args;
    if (this.last?.args !== args) this.last = { args, text: JSON.stringify(args) };
    return { text: this.last.text, tool: child?.name ?? result.toolName };
  }
}
