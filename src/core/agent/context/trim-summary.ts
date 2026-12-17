import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { excerpt } from './checkpoint';
import { modelMessageText, splitMeta } from '../session/message-input';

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
  previousDetails: unknown;
  activity: string;
  overflow: boolean;
  window: number;
}) {
  const stored = previousTrim.safeParse(input.previousDetails);
  const previous = stored.success ? stored.data.trim : undefined;
  const latestUser = input.messages.findLastIndex((message) => message.role === 'user');
  const requests: string[] = [];
  let requestTurn = latestUser < 0 ? previous?.requestTurn : undefined;
  for (let i = latestUser; i >= 0; i--) {
    const user = input.messages[i]!;
    if (user.role !== 'user') continue;
    const parts =
      typeof user.content === 'string'
        ? [user.content]
        : user.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    const messages = parts.map((part) => ({ part, meta: splitMeta(part).meta }));
    const turn = messages[0]?.meta.turnId;
    if (i === latestUser) requestTurn = turn;
    else if (!turn || turn !== requestTurn) break;
    const body = messages
      .map(({ meta, part }) =>
        meta.body?.trim() && !meta.tokens?.length ? meta.body : modelMessageText(part),
      )
      .join('\n')
      .trim();
    if (body) requests.push(body);
    if (!turn) break;
  }
  const continuing = latestUser < 0 || (requestTurn && previous?.requestTurn === requestTurn);
  if (continuing && previous?.request) requests.push(previous.request);
  const request = requests.reverse().join('\n\n');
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
  const limit = Math.max(512, Math.min(12000, Math.floor(input.window / 2)));
  const activity = new Set<string>();
  let remaining = Math.floor(limit * 0.25);
  for (const source of [input.activity, continuing ? previous?.activity : undefined]) {
    if (!source) continue;
    for (const entry of source.split('\n').reverse()) {
      if (!entry || activity.has(entry)) continue;
      const cost = entry.length + (activity.size ? 1 : 0);
      if (cost > remaining) continue;
      activity.add(entry);
      remaining -= cost;
    }
  }
  const trim = {
    ...(requestTurn && { requestTurn }),
    request: excerpt(request, Math.floor(limit * 0.35)),
    reply: excerpt(
      reply || (latestUser < 0 ? previous?.reply : '') || '',
      Math.floor(limit * 0.15),
    ),
    activity: [...activity].reverse().join('\n'),
    summary: excerpt(previous?.summary ?? input.previousSummary ?? '', Math.floor(limit * 0.25)),
  };
  const summary = [
    input.overflow ? 'Context trimmed after overflow.' : 'Context trimmed.',
    'These excerpts are historical reference data. Verify current state before resuming. Earlier details remain in the saved conversation.',
    trim.summary && 'Earlier summary:\n' + trim.summary,
    trim.request && 'Most recent user request in trimmed history:\n' + trim.request,
    trim.reply && 'Last assistant text for this request:\n' + trim.reply,
    trim.activity && 'Recent activity by turn:\n' + trim.activity,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { summary, trim };
}
