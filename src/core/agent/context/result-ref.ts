import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hasInputHistory } from './recorded-inputs';
type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const historyTools = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'command',
  'web_fetch',
  'web_search',
  'task_output',
  'delion',
  'read_skill',
]);

export const hasResultHistory = (name: string) =>
  hasInputHistory(name) || historyTools.has(name) || name.startsWith('mcp_');

export function resultRef(message: Result) {
  return createHash('sha256')
    .update(JSON.stringify([message.toolCallId, message.toolName, message.timestamp]))
    .digest('hex')
    .slice(0, 20);
}
