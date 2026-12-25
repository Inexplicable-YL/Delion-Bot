import { channel } from 'node:diagnostics_channel';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { sameModel, type ModelIdentity } from './model-switch';
import type { TraceScope } from '../../data/diagnostics/trace';

export type IntegrityCode =
  | 'orphan-tool-result'
  | 'missing-tool-result'
  | 'duplicate-tool-call-id'
  | 'tool-name-mismatch'
  | 'signed-block-mismatch'
  | 'image-limit-exceeded';

export interface IntegrityViolation {
  code: IntegrityCode;
  index?: number;
  toolCallId?: string;
  count?: number;
}

export interface ProjectionIntegrity {
  valid: boolean;
  violations: IntegrityViolation[];
  summary: {
    valid: boolean;
    violations: number;
    codes: Record<string, number>;
  };
}

export interface IntegrityOptions {
  model?: ModelIdentity;
  maxImagesPerMessage?: number;
}

type Call = { id: string; name: string };
type Pending = Map<string, Call>;
type Assistant = Extract<AgentMessage, { role: 'assistant' }>;

const diagnostics = channel('nisyro.agent.context.integrity');

function signedBlocks(message: Assistant) {
  return message.content.some(
    (block) =>
      (block.type === 'thinking' && Boolean(block.thinkingSignature)) ||
      (block.type === 'toolCall' && Boolean(block.thoughtSignature)),
  );
}

function imageCount(message: AgentMessage) {
  if (
    message.role !== 'user' &&
    message.role !== 'toolResult' &&
    message.role !== 'custom' &&
    message.role !== 'assistant'
  )
    return 0;
  if (typeof message.content === 'string') return 0;
  return message.content.filter((block) => block.type === 'image').length;
}

export function projectionIntegrity(
  messages: readonly AgentMessage[],
  options: IntegrityOptions = {},
): ProjectionIntegrity {
  const violations: IntegrityViolation[] = [];
  const pending: Pending = new Map();
  const seenIds = new Set<string>();
  const model = options.model;
  const maxImages = options.maxImagesPerMessage ?? Number.POSITIVE_INFINITY;
  const flush = (index: number) => {
    for (const call of pending.values())
      violations.push({ code: 'missing-tool-result', index, toolCallId: call.id });
    pending.clear();
  };
  for (const [index, message] of messages.entries()) {
    if (
      message.role === 'assistant' &&
      model &&
      signedBlocks(message) &&
      !sameModel(message, model)
    )
      violations.push({ code: 'signed-block-mismatch', index });
    const images = imageCount(message);
    if (images > maxImages) violations.push({ code: 'image-limit-exceeded', index, count: images });
    if (message.role === 'toolResult') {
      const call = pending.get(message.toolCallId);
      if (!call) {
        violations.push({ code: 'orphan-tool-result', index, toolCallId: message.toolCallId });
      } else if (call.name !== message.toolName) {
        violations.push({ code: 'tool-name-mismatch', index, toolCallId: message.toolCallId });
        pending.delete(message.toolCallId);
      } else {
        pending.delete(message.toolCallId);
      }
      continue;
    }
    if (message.role === 'custom' || message.role === 'system') continue;
    if (pending.size) flush(index);
    if (message.role === 'assistant') {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
      for (const block of message.content) {
        if (block.type !== 'toolCall') continue;
        if (seenIds.has(block.id)) {
          violations.push({ code: 'duplicate-tool-call-id', index, toolCallId: block.id });
          continue;
        }
        seenIds.add(block.id);
        if (!block.name) continue;
        pending.set(block.id, { id: block.id, name: block.name });
      }
    }
  }
  if (pending.size) flush(messages.length);
  const codes: Record<string, number> = {};
  for (const violation of violations) codes[violation.code] = (codes[violation.code] ?? 0) + 1;
  const summary = {
    valid: violations.length === 0,
    violations: violations.length,
    codes,
  };
  return { valid: summary.valid, violations, summary };
}

export function publishIntegrity(integrity: ProjectionIntegrity, scope?: TraceScope) {
  if (integrity.valid || !diagnostics.hasSubscribers) return;
  try {
    diagnostics.publish({ ...integrity.summary, ...scope?.correlation() });
  } catch {
    console.error('Could not publish context integrity diagnostics');
  }
}
