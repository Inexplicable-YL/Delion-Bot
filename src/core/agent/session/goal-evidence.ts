import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { excerpt } from './checkpoint';

export const GOAL = 'delion-goal';

const fileTools = new Set(['edit', 'write', 'read', 'delete', 'mkdir']);
const controls = new Set(['get_goal', 'update_goal']);

type Operation = {
  name: string;
  outcome: 'ok' | 'error' | 'unfinished';
  path?: string;
  nested?: true;
};

export function goalEvidence(branch: readonly SessionEntry[], goal: SessionGoal) {
  let start = branch.length;
  let messages = 0;
  let partial = false;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === 'custom' && entry.customType === GOAL) {
      const previous = sessionGoalSchema.safeParse(entry.data);
      if (!previous.success || previous.data.objective !== goal.objective) break;
      if (previous.data.status !== 'active') {
        partial = true;
        break;
      }
      start = i;
      if (previous.data.rounds === 1) break;
    }
    if (entry.type === 'message' && ++messages > 200) {
      partial = true;
      start = i + 1;
      break;
    }
  }
  const pending = new Map<string, Operation>();
  const operations: Operation[] = [];
  for (let index = start; index < branch.length; index++) {
    const entry = branch[index]!;
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant') {
      for (const call of message.content) {
        if (call.type !== 'toolCall' || controls.has(call.name)) continue;
        const path = call.arguments.path;
        const operation: Operation = {
          name: call.name,
          outcome: 'unfinished',
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        };
        operations.push(operation);
        pending.set(call.id, operation);
      }
    } else if (message.role === 'toolResult' && !controls.has(message.toolName)) {
      const operation = pending.get(message.toolCallId);
      const outcome = message.isError ? 'error' : 'ok';
      if (operation?.name === message.toolName) {
        operation.outcome = outcome;
        pending.delete(message.toolCallId);
      } else operations.push({ name: message.toolName, outcome });
      for (const call of message.nestedCalls?.calls ?? []) {
        const path = call.arguments?.path;
        operations.push({
          name: call.name,
          outcome: call.status,
          nested: true,
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        });
      }
    }
  }
  const counts = { ok: 0, error: 0, unfinished: 0 };
  for (const operation of operations) counts[operation.outcome]++;
  return { partial: partial || operations.length > 24, counts, recent: operations.slice(-24) };
}
