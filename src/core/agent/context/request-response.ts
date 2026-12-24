import { createHash } from 'node:crypto';
import type { AssistantMessage } from '@earendil-works/pi-ai';

export type ResponseOutcome = 'stop' | 'tool_use' | 'length' | 'error' | 'aborted' | 'unknown';

export interface ResponseToolCallSummary {
  id: string;
  name: string;
  argumentBytes: number;
  argumentDigest: string;
  signed: boolean;
}

export interface ResponseSummary {
  outcome: ResponseOutcome;
  stopReason: string;
  provider: string;
  api: string;
  model: string;
  blocks: {
    text: number;
    thinking: number;
    toolCall: number;
    other: number;
  };
  textBytes: number;
  textDigest: string;
  thinkingBytes: number;
  thinkingDigest: string;
  toolCalls: ResponseToolCallSummary[];
  signed: boolean;
  errorBytes?: number;
  fingerprint: string;
}

export interface ResponseDiff {
  changed: boolean;
  outcomeChanged?: { before: ResponseOutcome; after: ResponseOutcome };
  stopReasonChanged?: { before: string; after: string };
  toolNamesAdded: string[];
  toolNamesRemoved: string[];
  toolCallsChanged: boolean;
  textChanged: boolean;
  thinkingChanged: boolean;
  blocksChanged: boolean;
}

function digest(value: unknown) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return createHash('sha256').update(serialized).digest('base64');
}

function byteLength(value: unknown) {
  if (typeof value === 'string') return Buffer.byteLength(value);
  return Buffer.byteLength(JSON.stringify(value ?? null));
}

export function responseOutcome(stopReason: string | undefined): ResponseOutcome {
  if (stopReason === 'stop') return 'stop';
  if (stopReason === 'toolUse') return 'tool_use';
  if (stopReason === 'length') return 'length';
  if (stopReason === 'error') return 'error';
  if (stopReason === 'aborted') return 'aborted';
  return 'unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function blockTextLengths(block: unknown) {
  if (!isRecord(block)) return { text: 0, thinking: 0 };
  const text =
    typeof block.text === 'string'
      ? block.text
      : typeof block.thinking === 'string'
        ? block.thinking
        : '';
  return {
    text: block.type === 'text' ? byteLength(text) : 0,
    thinking: block.type === 'thinking' ? byteLength(text) : 0,
  };
}

export function summarizeResponse(message: AssistantMessage): ResponseSummary {
  const content: unknown = message.content;
  const items = Array.isArray(content) ? content : [];
  const blocks = { text: 0, thinking: 0, toolCall: 0, other: 0 };
  const toolCalls: ResponseToolCallSummary[] = [];
  let textBytes = 0;
  const textParts: string[] = [];
  let thinkingBytes = 0;
  const thinkingParts: string[] = [];
  let signed = false;
  for (const block of items) {
    const record = isRecord(block) ? block : {};
    const type = typeof record.type === 'string' ? record.type : '';
    if (type === 'text') {
      blocks.text++;
      const lengths = blockTextLengths(block);
      textBytes += lengths.text;
      if (typeof record.text === 'string') textParts.push(record.text);
      continue;
    }
    if (type === 'thinking') {
      blocks.thinking++;
      const lengths = blockTextLengths(block);
      thinkingBytes += lengths.thinking;
      if (typeof record.thinking === 'string') thinkingParts.push(record.thinking);
      if (typeof record.thinkingSignature === 'string' && record.thinkingSignature) signed = true;
      continue;
    }
    if (type === 'toolCall' || type === 'function_call') {
      blocks.toolCall++;
      const id =
        typeof record.id === 'string'
          ? record.id
          : typeof record.callId === 'string'
            ? record.callId
            : `call-${toolCalls.length}`;
      const name = typeof record.name === 'string' ? record.name : '';
      const args = record.arguments ?? record.args ?? record.input ?? {};
      const callSigned =
        typeof record.thoughtSignature === 'string' && Boolean(record.thoughtSignature);
      if (callSigned) signed = true;
      toolCalls.push({
        id,
        name,
        argumentBytes: byteLength(args),
        argumentDigest: digest(args),
        signed: callSigned,
      });
      continue;
    }
    blocks.other++;
  }
  const errorBytes =
    typeof message.errorMessage === 'string' && message.errorMessage.length > 0
      ? Buffer.byteLength(message.errorMessage)
      : undefined;
  return {
    outcome: responseOutcome(message.stopReason),
    stopReason: message.stopReason ?? 'unknown',
    provider: message.provider ?? 'unknown',
    api: message.api ?? 'unknown',
    model: message.model ?? 'unknown',
    blocks,
    textBytes,
    textDigest: digest(textParts),
    thinkingBytes,
    thinkingDigest: digest(thinkingParts),
    toolCalls,
    signed,
    ...(errorBytes !== undefined && { errorBytes }),
    fingerprint: digest({
      stopReason: message.stopReason ?? null,
      blocks,
      textBytes,
      textDigest: digest(textParts),
      thinkingBytes,
      thinkingDigest: digest(thinkingParts),
      toolCalls: toolCalls.map((call) => [call.name, call.argumentDigest, call.signed]),
      signed,
      errorBytes: errorBytes ?? null,
    }),
  };
}

export function compareResponses(
  previous: ResponseSummary,
  current: ResponseSummary,
): ResponseDiff {
  const beforeNames = previous.toolCalls.map((call) => call.name);
  const afterNames = current.toolCalls.map((call) => call.name);
  const beforeSet = new Set(beforeNames);
  const afterSet = new Set(afterNames);
  const toolNamesAdded = [...afterSet].filter((name) => !beforeSet.has(name)).slice(0, 12);
  const toolNamesRemoved = [...beforeSet].filter((name) => !afterSet.has(name)).slice(0, 12);
  const toolCallsChanged =
    JSON.stringify(previous.toolCalls.map((call) => [call.id, call.name, call.argumentDigest])) !==
    JSON.stringify(current.toolCalls.map((call) => [call.id, call.name, call.argumentDigest]));
  const blocksChanged =
    previous.blocks.text !== current.blocks.text ||
    previous.blocks.thinking !== current.blocks.thinking ||
    previous.blocks.toolCall !== current.blocks.toolCall ||
    previous.blocks.other !== current.blocks.other;
  const result: ResponseDiff = {
    changed: previous.fingerprint !== current.fingerprint,
    toolNamesAdded,
    toolNamesRemoved,
    toolCallsChanged,
    textChanged:
      previous.textBytes !== current.textBytes || previous.textDigest !== current.textDigest,
    thinkingChanged:
      previous.thinkingBytes !== current.thinkingBytes ||
      previous.thinkingDigest !== current.thinkingDigest,
    blocksChanged,
  };
  if (previous.outcome !== current.outcome)
    result.outcomeChanged = { before: previous.outcome, after: current.outcome };
  if (previous.stopReason !== current.stopReason)
    result.stopReasonChanged = { before: previous.stopReason, after: current.stopReason };
  return result;
}
