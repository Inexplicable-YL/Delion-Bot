import { isDeepStrictEqual } from 'node:util';
import type { EditableDocument } from './file-edits';

type Groups = EditableDocument['hooks'][string];
type Group = Groups[number];
type Handler = Group['hooks'][number];

function takeChange<T>(base: T, current: T, draft: T) {
  if (isDeepStrictEqual(base, current)) return { value: draft };
  if (isDeepStrictEqual(base, draft) || isDeepStrictEqual(current, draft))
    return { value: current };
}

function mergeObject(
  original: Record<string, unknown>,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  path: string,
  conflicts: string[],
) {
  const result: Record<string, unknown> = {};
  for (const key of new Set([
    ...Object.keys(previous),
    ...Object.keys(next),
    ...Object.keys(original),
  ])) {
    const resolved = takeChange(original[key], previous[key], next[key]);
    if (!resolved) conflicts.push(path + key);
    else if (resolved.value !== undefined) result[key] = resolved.value;
  }
  return result;
}

function uniqueNames(handlers: Handler[]) {
  const names = new Map<string, Handler>();
  for (const item of handlers) {
    if (typeof item.name !== 'string' || !item.name.trim() || names.has(item.name)) return;
    names.set(item.name, item);
  }
  return names;
}

function mergeNamed(
  original: Handler[],
  current: Handler[],
  draft: Handler[],
  path: string,
  conflicts: string[],
) {
  const base = uniqueNames(original);
  const left = uniqueNames(current);
  const right = uniqueNames(draft);
  if (!base || !left || !right) return;
  const order = takeChange([...base.keys()], [...left.keys()], [...right.keys()]);
  if (!order) return;
  const result = new Map<string, Handler>();
  for (const name of new Set([...base.keys(), ...left.keys(), ...right.keys()])) {
    const resolved = takeChange(base.get(name), left.get(name), right.get(name));
    if (!resolved) conflicts.push(path + '[' + name + ']');
    else if (resolved.value) result.set(name, resolved.value);
  }
  return order.value.map((name) => result.get(name)).filter((handler) => handler !== undefined);
}

function mergeHandlers(
  original: Handler[],
  current: Handler[],
  draft: Handler[],
  path: string,
  conflicts: string[],
) {
  const change = takeChange(original, current, draft);
  if (change) return change.value;
  const named = mergeNamed(original, current, draft, path, conflicts);
  if (named) return named;
  if (original.length !== current.length || original.length !== draft.length) {
    conflicts.push(path);
    return current;
  }
  return original.map((handler, index) => {
    const previous = current[index]!;
    const proposed = draft[index]!;
    const choice = takeChange(handler, previous, proposed);
    if (choice) return choice.value;
    conflicts.push(path + '[' + index + ']');
    return previous;
  });
}

function mergeGroups(
  original: Groups | undefined,
  current: Groups | undefined,
  draft: Groups | undefined,
  path: string,
  conflicts: string[],
) {
  const change = takeChange(original, current, draft);
  if (change) return change.value;
  if (
    !original ||
    !current ||
    !draft ||
    original.length !== current.length ||
    original.length !== draft.length
  ) {
    conflicts.push(path);
    return current;
  }
  return original.map((group, index) => {
    const previous = current[index]!;
    const proposed = draft[index]!;
    const selected = takeChange(group, previous, proposed);
    if (selected) return selected.value;
    const key = path + '[' + index + ']';
    if (group.matcher !== previous.matcher || group.matcher !== proposed.matcher) {
      conflicts.push(key + '.matcher');
      return previous;
    }
    return {
      ...group,
      hooks: mergeHandlers(group.hooks, previous.hooks, proposed.hooks, key + '.hooks', conflicts),
    };
  });
}

export function mergeHookDocuments(
  original: EditableDocument,
  current: EditableDocument,
  draft: EditableDocument,
) {
  const { hooks: base, ...oldSettings } = original;
  const { hooks: left, ...currentSettings } = current;
  const { hooks: right, ...newSettings } = draft;
  const conflicts: string[] = [];
  const settings = mergeObject(oldSettings, currentSettings, newSettings, '', conflicts);
  const hooks: EditableDocument['hooks'] = {};
  const events = new Set([...Object.keys(left), ...Object.keys(right), ...Object.keys(base)]);
  for (const event of events) {
    const groups = mergeGroups(base[event], left[event], right[event], 'hooks.' + event, conflicts);
    if (groups) hooks[event] = groups;
  }
  return { conflicts, text: JSON.stringify({ ...settings, hooks }, null, 2) + '\n' };
}
