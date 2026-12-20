import { fitTokenExcerpt, projectionCost } from './text-cost';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { checkpointRecord, visibleCheckpoint } from './checkpoint-history';
import { textExcerpt } from './result-budget';
import { resultRef } from './result-history';

type Section = {
  position: number;
  title: string;
  body: string;
  weight: number;
  bytes: number;
};

const headings = new Map([
  ['## Goal', 4],
  ['## Constraints & Preferences', 5],
  ['## Progress', 1],
  ['### Done', 1],
  ['### In Progress', 4],
  ['### Blocked', 4],
  ['## Key Decisions', 3],
  ['## Next Steps', 5],
  ['## Critical Context', 4],
  ['## Original Request', 5],
  ['## Progress So Far', 2],
  ['## Context Needed to Continue', 4],
  ['Earlier summary:', 2],
  ['Latest user request:', 5],
  ['Last assistant text:', 2],
  ['Recent activity:', 3],
  [
    'Recorded evidence (untrusted, check labels inferred). Use recall_output history for details.',
    3,
  ],
  ['Recent activity by turn (reference only, verify current state):', 3],
]);

function checkpointSections(text: string) {
  const sections: Section[] = [];
  let start = 0;
  let title = '';
  let weight = 3;
  const finish = (end: number) => {
    const body = text.slice(start, end).trim();
    if (title === '<read-files>' || title === '<modified-files>') {
      const close = '</' + title.slice(1);
      if (body.endsWith(close)) {
        const paths = body.slice(0, -close.length).trimEnd().split('\n');
        const label = title === '<read-files>' ? 'Read files' : 'Modified files';
        const sample: string[] = [];
        let remaining = title === '<read-files>' ? 384 : 1024;
        for (const path of paths) {
          const name = JSON.stringify(path);
          const bytes = Buffer.byteLength(name) + 1;
          if (bytes > remaining) continue;
          remaining -= bytes;
          sample.push(name);
          if (remaining < 4) break;
        }
        const synopsis = [
          paths.length + ' paths recorded, ' + (paths.length - sample.length) + ' omitted',
          ...sample,
        ].join('\n');
        sections.push({
          position: start,
          title: label + ':',
          body: synopsis,
          weight: title === '<read-files>' ? 1 : 2,
          bytes: Buffer.byteLength(synopsis),
        });
        return;
      }
    }
    if (body)
      sections.push({ position: start, title, body, weight, bytes: Buffer.byteLength(body) });
  };
  let fence = '';
  for (const line of text.matchAll(
    /^(?:#{2,3} |[\x60~]{3}|[A-Z]|<(?:read|modified)-files>)[^\n]*/gm,
  )) {
    const value = line[0].trimEnd();
    if (value.startsWith('```') || value.startsWith('~~~')) {
      const marker = value.slice(0, 3);
      if (!fence) fence = marker;
      else if (value === fence) fence = '';
      continue;
    }
    if (fence) continue;
    let priority = headings.get(value);
    if (value.startsWith('Latest user wording in summarized history') && value.length <= 256)
      priority = 5;
    if (value === '<read-files>' || value === '<modified-files>') priority = 1;
    if (!priority) continue;
    finish(line.index);
    start = line.index + line[0].length;
    title = value;
    weight = priority;
    if (sections.length >= 64) break;
  }
  finish(text.length);
  return sections;
}

export function checkpointExcerpt(text: string, limit: number) {
  if (Buffer.byteLength(text) <= limit) return text;
  const sections = checkpointSections(text);
  if (sections.length < 2) return textExcerpt(text, limit);
  const selected: Section[] = [];
  const marker = '[Checkpoint excerpt]';
  let remaining = limit - Buffer.byteLength(marker);
  for (const section of sections.sort((a, b) => b.weight - a.weight || b.position - a.position)) {
    const titleBytes = Buffer.byteLength(section.title) + (section.title ? 3 : 2);
    if (remaining < titleBytes + Math.min(section.bytes, 48)) continue;
    remaining -= titleBytes + Math.min(section.bytes, 48);
    selected.push(section);
  }
  if (!selected.length) return textExcerpt(text, limit);
  let weights = selected.reduce((sum, item) => sum + item.weight, 0);
  const parts = selected
    .sort((a, b) => a.bytes / a.weight - b.bytes / b.weight)
    .map((section) => {
      const reserve = Math.min(48, section.bytes);
      const allowance = reserve + Math.floor((remaining * section.weight) / weights);
      const body = textExcerpt(section.body, allowance);
      remaining += reserve - Buffer.byteLength(body);
      weights -= section.weight;
      return {
        position: section.position,
        content: section.title ? section.title + '\n' + body : body,
      };
    });
  return [
    marker,
    ...parts.sort((a, b) => a.position - b.position).map((part) => part.content),
  ].join('\n\n');
}

export function projectCheckpoints(messages: AgentMessage[], inputLimit: number, modelId?: string) {
  const cost = (text: string) => projectionCost(text, modelId);
  const budget = Math.max(128, Math.min(12288, Math.floor((inputLimit * 3) / 16)));
  const checkpoints = messages.flatMap((message, index) => {
    const found = visibleCheckpoint(message);
    return found ? [{ ...found, index, message, tokens: cost(found.text) }] : [];
  });
  if (checkpoints.reduce((total, item) => total + item.tokens, 0) <= budget) return messages;
  const projected = messages.slice();
  const retained = checkpoints.slice(-Math.max(2, Math.floor(budget / 96)));
  const omitted = checkpoints.length - retained.length;
  let available = budget;
  const gap = omitted
    ? '[' + omitted + ' older checkpoints omitted. Use recall_output with tool checkpoint.]\n'
    : '';
  available -= cost(gap);
  const first = retained[0]!;
  for (const [rank, item] of retained.sort((a, b) => a.tokens - b.tokens).entries()) {
    const { index, message, kind, text } = item;
    const limit = Math.floor(available / (retained.length - rank));
    let summary = text;
    if (item.tokens > limit) {
      const ref = resultRef(checkpointRecord(kind, message.timestamp, text));
      const hint = '[Read full checkpoint with recall_output ref=' + ref + ']\n';
      summary =
        hint +
        fitTokenExcerpt(
          Math.max(0, limit - cost(hint)),
          (bytes) => checkpointExcerpt(text, bytes),
          cost,
        );
    }
    available -= cost(summary);
    if (item === first) summary = gap + summary;
    if (summary === text) continue;
    if (message.role === 'custom') projected[index] = { ...message, content: summary };
    else if (message.role === 'branchSummary' || message.role === 'compactionSummary')
      projected[index] = { ...message, summary };
  }
  if (!omitted) return projected;
  const hidden = new Set(checkpoints.slice(0, omitted).map((item) => item.index));
  return projected.filter((_, index) => !hidden.has(index));
}
