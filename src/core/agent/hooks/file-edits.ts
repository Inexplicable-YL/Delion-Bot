import { HookSource } from '../../protocol/hook-diagnostics';
import { z } from 'zod';
import type { FileEntryIndex } from '../../protocol/hook-document';
import type { HookEvent } from '../../protocol/hook-preferences';
import type { HookEdit, HookFileDefinition } from '../../protocol/hook-file-settings';

interface Group {
  matcher?: string;
  hooks: Record<string, unknown>[];
}

export interface EditableDocument {
  hooks: Record<string, Group[]>;
  enabled?: boolean;
}

interface Located {
  position: FileEntryIndex;
  id: string;
  event: HookEvent;
}

const command = z.record(z.string(), z.unknown());

function lookup(document: EditableDocument, location: FileEntryIndex) {
  const groups = document.hooks[location.event];
  const group = groups?.[location.group];
  const entry = group?.hooks[location.handler];
  if (!groups || !group || !entry) throw new Error('HOOK_CONFIG_CHANGED');
  return { groups, group, entry };
}

export function definitionOf(document: EditableDocument, rule: Located): HookFileDefinition {
  const { group, entry } = lookup(document, rule.position);
  return {
    event: rule.event,
    matcher: group.matcher ?? '',
    handler: JSON.stringify(entry, null, 2),
  };
}

function insert(document: EditableDocument, definition: HookFileDefinition) {
  const groups = (document.hooks[definition.event] ??= []);
  const entry = command.parse(new HookSource(definition.handler).value);
  groups.push({
    ...(definition.matcher && { matcher: definition.matcher }),
    hooks: [entry],
  });
}

function remove(document: EditableDocument, location: FileEntryIndex) {
  const { groups, group } = lookup(document, location);
  group.hooks.splice(location.handler, 1);
  if (!group.hooks.length) groups.splice(location.group, 1);
  if (!groups.length) delete document.hooks[location.event];
}

function replace(
  document: EditableDocument,
  location: FileEntryIndex,
  definition: HookFileDefinition,
) {
  if (location.event !== definition.event) {
    remove(document, location);
    insert(document, definition);
    return;
  }
  const { group, groups } = lookup(document, location);
  const entry = command.parse(new HookSource(definition.handler).value);
  if (definition.matcher === (group.matcher ?? '')) {
    group.hooks[location.handler] = entry;
    return;
  }
  const before = group.hooks.slice(0, location.handler);
  const after = group.hooks.slice(location.handler + 1);
  const replacement: Group = {
    ...(definition.matcher && { matcher: definition.matcher }),
    hooks: [entry],
  };
  const parts: Group[] = [];
  if (before.length) parts.push({ ...group, hooks: before });
  parts.push(replacement);
  if (after.length) parts.push({ ...group, hooks: after });
  groups.splice(location.group, 1, ...parts);
}

function move(document: EditableDocument, location: FileEntryIndex, direction: -1 | 1) {
  const { group, groups, entry } = lookup(document, location);
  const index = location.handler + direction;
  const other = group.hooks[index];
  if (other) {
    group.hooks[index] = entry;
    group.hooks[location.handler] = other;
    return;
  }
  const neighbor = groups[location.group + direction];
  if (!neighbor?.hooks.length) throw new Error('HOOK_MOVE_UNAVAILABLE');
  const last = direction === 1 ? 0 : neighbor.hooks.length - 1;
  const sibling = neighbor.hooks[last]!;
  const remaining = neighbor.hooks.filter((_, i) => i !== last);
  const tail = group.hooks.filter((_, i) => i !== location.handler);
  const parts: Group[] = [];
  if (direction === 1) {
    if (tail.length) parts.push({ ...group, hooks: tail });
    parts.push({ ...neighbor, hooks: [sibling] }, { ...group, hooks: [entry] });
    if (remaining.length) parts.push({ ...neighbor, hooks: remaining });
  } else {
    if (remaining.length) parts.push({ ...neighbor, hooks: remaining });
    parts.push({ ...group, hooks: [entry] }, { ...neighbor, hooks: [sibling] });
    if (tail.length) parts.push({ ...group, hooks: tail });
  }
  groups.splice(direction === 1 ? location.group : location.group - 1, 2, ...parts);
}

export function repairHandler(
  source: EditableDocument,
  position: FileEntryIndex,
  handler: string | null,
) {
  const document = structuredClone(source);
  const groups = document.hooks[position.event]!;
  const group = groups[position.group]!;
  if (handler === null) {
    group.hooks.splice(position.handler, 1);
    if (!group.hooks.length) groups.splice(position.group, 1);
    if (!groups.length) delete document.hooks[position.event];
  } else {
    group.hooks[position.handler] = command.parse(new HookSource(handler).value);
  }
  return JSON.stringify(document, null, 2) + '\n';
}

export function editDocument(
  source: EditableDocument,
  rules: Located[],
  edit: Exclude<HookEdit, { type: 'repair' }>,
) {
  const document = structuredClone(source);
  const order = new Map(rules.map((rule) => [lookup(document, rule.position).entry, rule.id]));
  if (edit.type === 'setScopeEnabled') {
    document.enabled = edit.enabled;
  } else if (edit.type === 'create') {
    insert(document, edit.definition);
  } else {
    const index = rules.findIndex((rule) => rule.id === edit.id);
    const current = rules[index];
    if (!current) throw new Error('HOOK_CONFIG_CHANGED');
    const position = current.position;
    switch (edit.type) {
      case 'update':
        replace(document, position, edit.definition);
        if (
          position.event === edit.definition.event &&
          definitionOf(source, current).matcher === edit.definition.matcher
        )
          order.set(lookup(document, position).entry, current.id);
        break;
      case 'delete':
        remove(document, position);
        break;
      case 'move': {
        const target = index + edit.direction;
        if (rules[target]?.event !== current.event) throw new Error('HOOK_MOVE_UNAVAILABLE');
        move(document, position, edit.direction);
        break;
      }
      case 'setEnabled':
        if (edit.enabled && document.enabled === false) {
          document.enabled = true;
          for (const item of rules)
            lookup(document, item.position).entry.enabled = item.id === current.id;
        } else lookup(document, position).entry.enabled = edit.enabled;
        break;
    }
  }
  const previous = (position: FileEntryIndex) => order.get(lookup(document, position).entry);
  return { text: JSON.stringify(document, null, 2) + '\n', previous };
}

export function survivingTrust(
  next: Located[],
  previous: (string | undefined)[],
  trusted: Set<string>,
) {
  const result = new Set<string>();
  for (const [index, rule] of next.entries()) {
    const id = previous[index];
    if (id && id.split('-')[0] === rule.id.split('-')[0] && trusted.has(id)) result.add(rule.id);
  }
  return result;
}
