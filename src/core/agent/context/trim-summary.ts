import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { priorityExcerpt } from './highlights/excerpt';
import { textExcerpt } from './result-budget';
import { checkpointExcerpt } from './checkpoint-window';
import { latestRequest, requestExcerpt, type compactedRequest } from './request-evidence';
import { resolveCompactionBudgets } from './provider-budget';
import { formatFileLists, stripFileLists } from './summary-fidelity';

const previousTrim = z.object({
  trim: z.object({
    summary: z.string(),
    request: z.string(),
    requestTurn: z.string().optional(),
    reply: z.string(),
    activity: z.string(),
  }),
});

export function trimSummary(input: {
  messages: readonly AgentMessage[];
  previousSummary?: string;
  original?: ReturnType<typeof compactedRequest>;
  previousDetails: unknown;
  activity: string;
  rebuiltActivity?: boolean;
  notes?: string;
  overflow: boolean;
  window: number;
  files?: { readFiles: readonly string[]; modifiedFiles: readonly string[] };
}) {
  const stored = previousTrim.safeParse(input.previousDetails);
  const previous = stored.success && !input.original?.reset ? stored.data.trim : undefined;
  const latest = latestRequest(input.messages, previous);
  const { latestUser, continuing } = latest;
  const { requestTurn, parts } = input.original ?? latest;
  let reply = '';
  for (let i = input.messages.length - 1; i > latestUser; i--) {
    const message = input.messages[i]!;
    if (
      message.role !== 'assistant' ||
      message.stopReason === 'aborted' ||
      message.stopReason === 'error'
    )
      continue;
    reply = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim();
    if (reply) break;
  }
  const limit = resolveCompactionBudgets(input.window).trimBudget;
  const activity = new Set<string>();
  let remaining = Math.floor(limit * 0.25);
  for (const source of [
    input.activity,
    continuing && !input.rebuiltActivity ? previous?.activity : undefined,
  ]) {
    if (!source) continue;
    for (const entry of source.split('\n').reverse()) {
      if (!entry || activity.has(entry)) continue;
      const cost = Buffer.byteLength(entry) + (activity.size ? 1 : 0);
      if (cost > remaining) continue;
      activity.add(entry);
      remaining -= cost;
    }
  }
  const earlier = input.original?.reset
    ? ''
    : input.files
      ? stripFileLists(previous?.summary ?? input.previousSummary ?? '')
      : (previous?.summary ?? input.previousSummary ?? '');
  const lastReply = reply || (continuing && latestUser < 0 ? previous?.reply : '') || '';
  const activityText = [...activity].reverse().join('\n');
  const header = [
    input.overflow ? 'Context trimmed after overflow.' : 'Context trimmed.',
    'Historical excerpts only. Verify current state. Use session_read for original turns.',
  ].join(' ');
  const labels = {
    summary: earlier ? '\n\nEarlier summary:\n' : '',
    request: parts.length ? '\n\nLatest user request:\n' : '',
    reply: lastReply ? '\n\nLast assistant text:\n' : '',
    activity: activityText ? '\n\nRecent activity:\n' : '',
  };
  const notes =
    input.notes && Buffer.byteLength(input.notes) + 2 <= limit / 6 ? '\n\n' + input.notes : '';
  const files = input.files
    ? formatFileLists(input.files.readFiles, input.files.modifiedFiles)
    : '';
  const filesBytes = files ? Math.min(Buffer.byteLength(files), Math.floor(limit / 3)) : 0;
  const available = Math.max(
    0,
    limit -
      Buffer.byteLength(header + Object.values(labels).join('') + activityText + notes) -
      filesBytes -
      (files ? 2 : 0),
  );
  const requestBytes = parts.reduce(
    (sum, part, index) => sum + Buffer.byteLength(part) + (index ? 2 : 0),
    0,
  );
  const replyBytes = Buffer.byteLength(lastReply);
  const summaryBytes = Buffer.byteLength(earlier);
  const replyReserve = Math.min(replyBytes, Math.floor(available / 5));
  const summaryReserve = Math.min(summaryBytes, Math.floor(available * 0.3));
  const requestBudget = Math.min(requestBytes, available - replyReserve - summaryReserve);
  const request = requestExcerpt(parts, requestBudget);
  const afterRequest = available - Buffer.byteLength(request);
  const summaryText = checkpointExcerpt(earlier, afterRequest - replyReserve);
  const replyBudget = afterRequest - Buffer.byteLength(summaryText);
  const trim = {
    ...(requestTurn && { requestTurn }),
    request,
    reply: priorityExcerpt(lastReply, 'reply', replyBudget) ?? textExcerpt(lastReply, replyBudget),
    activity: activityText,
    summary: summaryText,
  };
  const body =
    header +
    labels.summary +
    trim.summary +
    labels.request +
    trim.request +
    labels.reply +
    trim.reply +
    notes +
    labels.activity +
    trim.activity;
  const combined = files ? body + '\n\n' + files : body;
  const summary =
    files && Buffer.byteLength(combined) > limit ? checkpointExcerpt(combined, limit) : combined;
  return { summary, trim };
}
