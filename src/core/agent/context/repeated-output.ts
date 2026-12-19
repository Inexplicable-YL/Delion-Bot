import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { createHash } from 'node:crypto';
import { ReadWindow } from './reads/overlap';
import { readPage } from './reads/page';
import { sparsePreview } from './comparison/ranges';
import { resultRef } from './result-ref';
import { resultIssues } from './result-issues';
import { ToolBatch } from '../session/repair';
import { segmentStart } from './request-prefix';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
type Sample = {
  ref: string;
  text: string;
};

const eligible = new Set([
  'read',
  'ls',
  'grep',
  'find',
  'command',
  'web_fetch',
  'web_search',
  'task_output',
]);

function sample(message: Result) {
  if (message.content.length !== 1 || message.isError) return;
  const block = message.content[0];
  if (block?.type !== 'text' || block.text.length < 768 || Buffer.byteLength(block.text) < 2048)
    return;
  if (resultIssues(message)) return;
  return { ref: resultRef(message), text: block.text };
}

function commonLines(before: string, after: string) {
  const length = Math.min(before.length, after.length);
  let start = 0;
  while (start < length && before[start] === after[start]) start++;
  if (start && (start < length || after[start - 1] !== '\n'))
    start = after.lastIndexOf('\n', start - 1) + 1;
  let suffix = 0;
  while (
    suffix < length - start &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  if (
    (suffix && before[before.length - suffix - 1] !== '\n') ||
    (suffix && after[after.length - suffix - 1] !== '\n')
  ) {
    const next = after.indexOf('\n', after.length - suffix);
    suffix = next < 0 ? 0 : after.length - next - 1;
  }
  return { start, suffix };
}

function changedPassage(previous: Sample, current: Sample) {
  const before = previous.text;
  const after = current.text;
  const { start, suffix } = commonLines(before, after);
  if (start + suffix < Math.max(1024, after.length * 0.6)) return;
  const from = start < 2 ? 0 : after.lastIndexOf('\n', start - 2) + 1;
  const right = after.indexOf('\n', after.length - suffix);
  const end = right < 0 ? after.length : right + 1;
  const text = after.slice(from, end);
  const notice = [
    '[Only changed lines and adjacent context shown. Compared with recall_output ref=' +
      previous.ref +
      '.',
    'Previous UTF-16 range [' +
      start +
      ',' +
      (before.length - suffix) +
      ') replaced by [' +
      start +
      ',' +
      (after.length - suffix) +
      ').',
    'Excerpt starts at ' + from + '. Full output: recall_output ref=' + current.ref + '.]',
  ].join(' ');
  const delta = notice + '\n' + text;
  if (Buffer.byteLength(delta) < Buffer.byteLength(after) * 0.7) return delta;
}

export function reduceRepeatedOutput(messages: AgentMessage[]) {
  const reads = new ReadWindow();
  const seen = new Map<string, Sample>();
  const sources = new Map<string, Sample>();
  let result: AgentMessage[] | undefined;
  let batch: ToolBatch | undefined;
  for (let index = segmentStart(messages); index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'user') {
      reads.clear();
      seen.clear();
      sources.clear();
      batch = undefined;
      continue;
    }
    if (message.role === 'assistant') {
      batch = new ToolBatch(message);
      continue;
    }
    if (!batch || message.role !== 'toolResult' || !eligible.has(message.toolName)) continue;
    const call = batch.pending.get(message.toolCallId);
    if (!call || !batch.accept(message)) continue;
    const source = JSON.stringify([message.toolName, call.arguments]);
    const current = sample(message);
    if (!current) {
      sources.delete(source);
      continue;
    }
    if (message.toolName === 'read') {
      const page = readPage(message, call.arguments);
      if (page) {
        const text = reads.project(page);
        if (text) {
          result ??= messages.slice();
          result[index] = { ...message, content: [{ type: 'text', text }] };
        }
        continue;
      }
    }
    const digest = createHash('sha256').update(current.text).digest('hex');
    const key = message.toolName + ':' + digest;
    const earlier = seen.get(key);
    const previous = sources.get(source);
    let content: string | undefined;
    if (earlier && earlier.text === current.text && earlier.ref !== current.ref) {
      content =
        '[Returned text identical to recall_output ref=' +
        earlier.ref +
        '. This result: recall_output ref=' +
        current.ref +
        '.]';
    } else if (
      previous &&
      previous.text !== current.text &&
      previous.ref !== current.ref &&
      (message.toolName === 'command' || message.toolName === 'task_output')
    ) {
      content = changedPassage(previous, current);
      if (!content) {
        const label =
          '[Changed line ranges only. UTF-16 offsets exclude the end. For details use recall_output ref=' +
          current.ref +
          ' compareTo=' +
          previous.ref +
          '.]\n';
        const limit =
          Math.min(8192, Math.floor(Buffer.byteLength(current.text) / 2)) -
          Buffer.byteLength(label);
        const changes = sparsePreview(previous.text, current.text, limit);
        if (changes) content = label + changes;
      }
    }
    if (!content) {
      seen.set(key, current);
      sources.set(source, current);
      continue;
    }
    result ??= messages.slice();
    result[index] = { ...message, content: [{ type: 'text', text: content }] };
  }
  return result ?? messages;
}
