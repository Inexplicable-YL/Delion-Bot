import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { rankDocuments, type SearchDocument } from './ranking';
import { passage } from './passages';
import { priorityExcerpt } from '../highlights/excerpt';
import type { Voice } from '../highlights/signals';
import { textExcerpt } from '../result-budget';

interface Group {
  messages: AgentMessage[];
  tokens: number;
}

function searchableText(message: AgentMessage) {
  switch (message.role) {
    case 'user':
    case 'toolResult':
      if (typeof message.content === 'string') return message.content;
      return message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n');
    case 'assistant':
      return message.content
        .flatMap((block) => {
          if (block.type === 'text') return [block.text];
          if (block.type === 'toolCall') return [block.name];
          return [];
        })
        .join('\n');
    default:
      return '';
  }
}

function* groupText<T extends Group>(groups: readonly T[]): Generator<SearchDocument<T>> {
  for (const group of groups) {
    const text = group.messages.map(searchableText).filter(Boolean).join('\n');
    if (!text) continue;
    yield { value: group, text, weight: group.messages[0]?.role === 'user' ? 1.15 : 1 };
  }
}

export function focusedGroups<T extends Group>(
  groups: readonly T[],
  focus: string,
  budget: number,
) {
  const ranked = rankDocuments(groupText(groups), focus);
  const selected: T[] = [];
  let remaining = Math.floor(budget * 0.45);
  for (const match of ranked) {
    if (remaining < 48 || selected.length >= 6) break;
    const group = match.value;
    if (group.tokens > remaining) continue;
    selected.push(group);
    remaining -= group.tokens + 2;
  }
  return selected;
}

export function focusedExcerpt(
  text: string,
  focus: string | undefined,
  budget: number,
  voice: Voice = 'user',
) {
  if (!focus?.trim() || budget < 512)
    return priorityExcerpt(text, voice, budget) ?? textExcerpt(text, budget);
  if (Buffer.byteLength(text) <= budget) return text;
  const match = rankDocuments([{ value: 0, text }], focus)[0];
  if (!match || match.start < budget / 6 || text.length - match.end < budget / 6)
    return textExcerpt(text, budget);
  const preview = passage(match, Math.floor(budget / 2));
  const marker = '\n[Relevant passage at offset ' + preview.excerptOffset + ']\n';
  const after = '\n[End of excerpt]\n';
  const remaining = budget - Buffer.byteLength(marker + after + preview.excerpt);
  const head = textExcerpt(text.slice(0, preview.excerptOffset), Math.floor(remaining / 2));
  const tail = textExcerpt(
    text.slice(preview.excerptOffset + preview.excerpt.length),
    remaining - Buffer.byteLength(head),
  );
  return head + marker + preview.excerpt + after + tail;
}
