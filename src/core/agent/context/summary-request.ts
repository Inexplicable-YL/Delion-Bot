import { extraTokenUnits } from './text-cost';
import { focusedGroups, focusedExcerpt } from './retrieval/focus';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { batchExcerpt, summaryToolBatch } from './summary-tool-batch';
import { checkpointExcerpt } from './checkpoint-window';
import { replayToolHistory } from '../session/repair';
import { modelInputMessages } from '../session/message-input';
import { requirePiSync } from '../session/store';
import { prepareSummaryResults } from './result-budget';

const omitted = '[Earlier exchanges omitted to fit the summary request.]';

type Exchange = {
  messages: AgentMessage[];
  bytes: number;
  observations?: NonNullable<ReturnType<typeof summaryToolBatch>>['observations'];
};

function transcript(messages: AgentMessage[]) {
  const { convertToLlm, serializeConversation } = requirePiSync();
  return serializeConversation(convertToLlm(messages));
}
function summaryCost(value: string) {
  return Math.max(
    Buffer.byteLength(value),
    Math.ceil((value.length + extraTokenUnits(value)) * 0.75),
  );
}
function summaryBytes(messages: AgentMessage[]) {
  return Buffer.byteLength(transcript(messages));
}

function exchanges(messages: AgentMessage[]) {
  const groups: Exchange[] = [];
  for (const message of replayToolHistory(messages, 'summary')) {
    const previous = groups.at(-1);
    if (message.role === 'toolResult' && previous?.messages[0]?.role === 'assistant') {
      previous.messages.push(message);
    } else groups.push({ messages: [message], bytes: 0 });
  }
  for (const group of groups) {
    const first = group.messages[0];
    if (first?.role === 'assistant') {
      const batch = summaryToolBatch(
        first,
        group.messages.filter((message) => message.role === 'toolResult'),
      );
      if (batch) {
        group.messages = batch.messages;
        group.observations = batch.observations;
      }
    }
    group.bytes = summaryBytes(group.messages);
  }
  return groups.filter(({ bytes }) => bytes > 0);
}

function userExcerpt(
  message: Extract<AgentMessage, { role: 'user' }>,
  budget: number,
  focus?: string,
) {
  const text =
    typeof message.content === 'string'
      ? message.content
      : message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
  return { ...message, content: focusedExcerpt(text, focus, Math.max(0, budget - 8)) };
}

function fitHistory(groups: Exchange[], budget: number, focus?: string) {
  const prepared = groups.flatMap((group) => group.messages);
  if (summaryBytes(prepared) <= budget) return prepared;
  const request = groups.findLast((group) => group.messages[0]?.role === 'user');
  const latest = request?.messages[0];
  const marker: AgentMessage = { role: 'user', content: omitted, timestamp: 0 };
  let remaining = budget - summaryBytes([marker]) - 2;
  const retained = new Set<Exchange>();
  if (request && latest?.role === 'user') {
    const share = Math.floor(remaining * 0.55);
    if (request.bytes > share) {
      request.messages = [userExcerpt(latest, share, focus)];
      request.bytes = summaryBytes(request.messages);
    }
    retained.add(request);
    remaining -= request.bytes + 2;
  }
  const candidates = groups.slice().reverse();
  if (focus?.trim() && remaining >= 512) {
    const priority = focusedGroups(
      groups.filter((group) => !retained.has(group)),
      focus,
      remaining,
    );
    for (const group of priority.toReversed()) {
      candidates.splice(candidates.indexOf(group), 1);
      candidates.unshift(group);
    }
  }
  const latestIssue = candidates.find((group) =>
    group.observations?.some((record) => record.outcome !== 'returned'),
  );
  if (latestIssue && (!request || candidates.indexOf(latestIssue) < candidates.indexOf(request))) {
    candidates.splice(candidates.indexOf(latestIssue), 1);
    candidates.unshift(latestIssue);
  }
  for (const group of candidates) {
    if (remaining <= 16) break;
    if (retained.has(group)) continue;
    const first = group.messages[0]!;
    if (group.bytes + 2 > remaining) {
      if (first.role === 'assistant' && group.observations) {
        const excerpt = batchExcerpt(first, group.observations, Math.min(2048, remaining - 16));
        if (!excerpt) continue;
        group.messages = [excerpt];
      } else if (
        first.role === 'assistant' &&
        group.messages.length === 1 &&
        !first.content.some((block) => block.type === 'toolCall')
      ) {
        const text = first.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('\n');
        if (!text || remaining < 128) continue;
        group.messages = [
          {
            ...first,
            content: [{ type: 'text', text: focusedExcerpt(text, focus, remaining - 16, 'reply') }],
          },
        ];
      } else if (first.role === 'user' && remaining > 128) {
        group.messages = [userExcerpt(first, remaining - 2, focus)];
      } else continue;
      group.bytes = summaryBytes(group.messages);
    }
    if (group.bytes + 2 > remaining) continue;
    remaining -= group.bytes + 2;
    retained.add(group);
  }
  if (!retained.size) return undefined;
  return [
    marker,
    ...groups.filter((group) => retained.has(group)).flatMap((group) => group.messages),
  ];
}

function budgetedHistory(groups: Exchange[], budget: number, focus?: string) {
  const first = fitHistory(
    groups.map((group) => ({ ...group })),
    budget,
    focus,
  );
  if (!first) return;
  const cost = summaryCost(transcript(first));
  if (cost <= budget) return first;
  const allowance = Math.floor((budget * budget) / cost);
  const second = fitHistory(groups, allowance, focus);
  if (second && summaryCost(transcript(second)) <= budget) return second;
}

export function summaryRequests(
  input: {
    messagesToSummarize: AgentMessage[];
    turnPrefixMessages: AgentMessage[];
    previousSummary?: string;
  },
  window: number,
  focus?: string,
) {
  const available = Math.floor((window - 1024) * 3) - summaryCost(focus ?? '');
  if (available < 512) return undefined;
  const prepared = exchanges(
    prepareSummaryResults(modelInputMessages(input.messagesToSummarize), window),
  );
  let previousSummary = input.previousSummary;
  if (previousSummary) {
    const limit = Math.max(
      Math.floor(available / 3),
      available - summaryBytes(prepared.flatMap((group) => group.messages)),
    );
    previousSummary = checkpointExcerpt(previousSummary, limit);
    const cost = summaryCost(previousSummary);
    if (cost > limit)
      previousSummary = checkpointExcerpt(
        previousSummary,
        Math.floor((Buffer.byteLength(previousSummary) * limit) / cost),
      );
  }
  const history = budgetedHistory(prepared, available - summaryCost(previousSummary ?? ''), focus);
  if (!history) return undefined;
  const prefix = budgetedHistory(
    exchanges(prepareSummaryResults(modelInputMessages(input.turnPrefixMessages), window)),
    available,
    focus,
  );
  if (!prefix) return undefined;
  return { messagesToSummarize: history, turnPrefixMessages: prefix, previousSummary };
}
