import { fitTokenExcerpt, projectionCost, textTokens } from './text-cost';
import { hostPorts } from '../../ports';
import { focusedGroups, focusedExcerpt } from './retrieval/focus';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { batchExcerpt, summaryToolBatch } from './summary-tool-batch';
import { checkpointExcerpt } from './checkpoint-window';
import { replayToolHistory } from '../session/repair';
import { modelInputMessages } from '../session/message-input';
import { requirePiSync } from '../session/store';
import { prepareSummaryResults } from './result-budget';

type Count = (text: string) => number;

const omitted = '[Earlier exchanges omitted to fit the summary request.]';

type Exchange = {
  messages: AgentMessage[];
  tokens: number;
  observations?: NonNullable<ReturnType<typeof summaryToolBatch>>['observations'];
};

function transcript(messages: AgentMessage[]) {
  const { convertToLlm, serializeConversation } = requirePiSync();
  return serializeConversation(convertToLlm(messages));
}

function exchanges(messages: AgentMessage[], count: Count) {
  const groups: Exchange[] = [];
  for (const message of replayToolHistory(messages, 'summary')) {
    const previous = groups.at(-1);
    if (message.role === 'toolResult' && previous?.messages[0]?.role === 'assistant') {
      previous.messages.push(message);
    } else groups.push({ messages: [message], tokens: 0 });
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
    group.tokens = count(transcript(group.messages));
  }
  return groups.filter(({ tokens }) => tokens > 0);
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

function fitHistory(groups: Exchange[], budget: number, count: Count, focus?: string) {
  const prepared = groups.flatMap((group) => group.messages);
  if (count(transcript(prepared)) <= budget) return prepared;
  const request = groups.findLast((group) => group.messages[0]?.role === 'user');
  const latest = request?.messages[0];
  const marker: AgentMessage = { role: 'user', content: omitted, timestamp: 0 };
  let remaining = budget - count(transcript([marker])) - 2;
  const retained = new Set<Exchange>();
  if (request && latest?.role === 'user') {
    const share = Math.floor(remaining * 0.55);
    if (request.tokens > share) {
      request.messages = [
        fitTokenExcerpt(
          Math.max(0, share),
          (bytes) => userExcerpt(latest, bytes, focus),
          (message) => count(transcript([message])),
        ),
      ];
      request.tokens = count(transcript(request.messages));
    }
    retained.add(request);
    remaining -= request.tokens + 2;
  }
  const candidates = groups.slice().reverse();
  if (focus?.trim() && remaining >= 160) {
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
    if (remaining <= 6) break;
    if (retained.has(group)) continue;
    const first = group.messages[0]!;
    if (group.tokens + 2 > remaining) {
      if (first.role === 'assistant' && group.observations) {
        const excerpt = batchExcerpt(first, group.observations, Math.min(2048, remaining * 3 - 16));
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
        if (!text || remaining < 48) continue;
        group.messages = [
          {
            ...first,
            content: [
              { type: 'text', text: focusedExcerpt(text, focus, remaining * 3 - 16, 'reply') },
            ],
          },
        ];
      } else if (first.role === 'user' && remaining > 48) {
        group.messages = [userExcerpt(first, remaining * 3 - 2, focus)];
      } else continue;
      group.tokens = count(transcript(group.messages));
    }
    if (group.tokens + 2 > remaining) continue;
    remaining -= group.tokens + 2;
    retained.add(group);
  }
  if (!retained.size) return undefined;
  return [
    marker,
    ...groups.filter((group) => retained.has(group)).flatMap((group) => group.messages),
  ];
}

function budgetedHistory(groups: Exchange[], budget: number, count: Count, focus?: string) {
  let allowance = budget;
  for (let pass = 0; pass < 3; pass++) {
    const result = fitHistory(
      groups.map((group) => ({ ...group })),
      allowance,
      count,
      focus,
    );
    if (!result) return;
    const cost = count(transcript(result));
    if (cost <= budget) return result;
    allowance = Math.floor((allowance * budget) / cost);
  }
}

export function summaryRequests(
  input: {
    messagesToSummarize: AgentMessage[];
    turnPrefixMessages: AgentMessage[];
    previousSummary?: string;
  },
  window: number,
  focus?: string,
  modelId?: string,
) {
  const counter = hostPorts().tokenizer.counter(modelId);
  const count = (value: string) =>
    counter
      ? projectionCost(value, modelId)
      : Math.max(Math.ceil(Buffer.byteLength(value) / 3), textTokens(value, modelId));
  const available = window - 1024 - count(focus ?? '');
  if (available < 160) return;
  const prepare = (source: AgentMessage[]) => {
    const messages = modelInputMessages(source);
    if (counter && count(transcript(messages)) <= available) return exchanges(messages, count);
    return exchanges(prepareSummaryResults(messages, window), count);
  };
  const prepared = prepare(input.messagesToSummarize);
  let previousSummary = input.previousSummary;
  if (previousSummary) {
    const limit = Math.max(
      Math.floor(available / 3),
      available - count(transcript(prepared.flatMap((group) => group.messages))),
    );
    const source = previousSummary;
    if (count(source) > limit)
      previousSummary = fitTokenExcerpt(limit, (bytes) => checkpointExcerpt(source, bytes), count);
    if (count(previousSummary) > limit) return;
  }
  const history = budgetedHistory(prepared, available - count(previousSummary ?? ''), count, focus);
  if (!history) return;
  const prefix = budgetedHistory(prepare(input.turnPrefixMessages), available, count, focus);
  if (!prefix) return;
  return { messagesToSummarize: history, turnPrefixMessages: prefix, previousSummary };
}
