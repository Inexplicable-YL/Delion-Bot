import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { splitMeta } from '../session/message-input';

export const fileLists = z.object({
  modifiedFiles: z.array(z.string()),
  readFiles: z.array(z.string()),
});

const fileTools = new Set(['read', 'write', 'edit', 'delete']);
const taskTools = new Set(['task', 'task_output', 'task_list']);

export function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const head = Math.floor((limit - 3) / 2);
  const tail = limit - 3 - head;
  return (
    text.slice(0, head).replace(/[\ud800-\udbff]$/, '') +
    '...' +
    text.slice(-tail).replace(/^[\udc00-\udfff]/, '')
  );
}

export function activityCheckpoint(messages: readonly AgentMessage[]) {
  const pending = new Map<string, { name: string; path: string }>();
  const changes = new Map<string, string>();
  const turns: Set<string>[] = [];
  for (const message of messages) {
    if (message.role === 'user' || turns.length === 0) {
      pending.clear();
      turns.push(new Set());
      if (turns.length > 6) turns.shift();
    }
    const turn = turns.at(-1)!;
    const record = (event: string) => {
      turn.delete(event);
      turn.add(event);
      if (turn.size > 8) turn.delete(turn.values().next().value!);
    };
    const file = (name: string, path: string) => {
      record(name + ' ' + JSON.stringify(excerpt(path, 256)));
      if (name === 'read' && changes.has(path)) return;
      changes.delete(path);
      changes.set(path, name);
    };
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content.find((block) => block.type === 'text')?.text;
      if (text)
        for (const image of splitMeta(text).meta.images ?? [])
          record('image ' + JSON.stringify(excerpt(image.name, 256)));
    }
    if (message.role === 'assistant') {
      for (const call of message.content) {
        if (call.type !== 'toolCall' || !fileTools.has(call.name)) continue;
        const { path } = call.arguments;
        if (typeof path === 'string') pending.set(call.id, { name: call.name, path });
      }
    }
    if (message.role === 'toolResult') {
      const direct = pending.get(message.toolCallId);
      pending.delete(message.toolCallId);
      if (direct && direct.name === message.toolName) {
        if (message.isError)
          record('failed ' + direct.name + ' ' + JSON.stringify(excerpt(direct.path, 256)));
        else file(direct.name, direct.path);
      }
      for (const call of message.nestedCalls?.calls ?? []) {
        const path = call.arguments?.path;
        if (call.status === 'ok' && fileTools.has(call.name) && typeof path === 'string')
          file(call.name, path);
      }
      if (taskTools.has(message.toolName)) {
        const text = message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join(' ');
        record(
          (message.isError ? 'failed ' : '') +
            message.toolName +
            ' ' +
            JSON.stringify(excerpt(text, 400)),
        );
      }
    }
    if (
      (message.role === 'toolResult' || message.role === 'user') &&
      Array.isArray(message.content)
    ) {
      const images = message.content.filter((block) => block.type === 'image');
      if (images.length)
        record(
          message.role +
            ' images: ' +
            images.length +
            ' ' +
            [...new Set(images.map((image) => image.mimeType))].join(', '),
        );
    }
  }
  const lines: string[] = [];
  let available = 3000;
  for (const turn of turns.reverse()) {
    const entries: string[] = [];
    for (const entry of [...turn].reverse()) {
      const size = entry.length + (entries.length ? 3 : lines.length ? 1 : 0);
      if (size > available) continue;
      entries.unshift(entry);
      available -= size;
    }
    if (entries.length) lines.unshift(entries.join(' | '));
  }
  return { text: lines.join('\n'), changes };
}

export function includeCheckpointFiles(
  files: { read: Set<string>; written: Set<string>; edited: Set<string> },
  changes: ReadonlyMap<string, string>,
  previousDetails: unknown,
) {
  const previous = fileLists.safeParse(previousDetails);
  files.read.clear();
  files.written.clear();
  files.edited.clear();
  if (previous.success) {
    for (const path of previous.data.modifiedFiles) files.edited.add(path);
    for (const path of previous.data.readFiles) files.read.add(path);
  }
  for (const [path, name] of changes) {
    if (name === 'read' && (files.written.has(path) || files.edited.has(path))) continue;
    files.read.delete(path);
    files.written.delete(path);
    files.edited.delete(path);
    if (name === 'read') files.read.add(path);
    if (name === 'write') files.written.add(path);
    if (name === 'edit') files.edited.add(path);
  }
}
