import { isDeepStrictEqual } from 'node:util';
import type {
  HookRuleView,
  HookChangeEntry,
  HookConfigReview,
} from '../../protocol/hook-file-settings';
import type { FileHook } from './config';

function effectiveState(
  rule: FileHook,
  enabled: boolean,
  trusted: Set<string>,
): HookRuleView['state'] {
  if (!rule.enabled) return 'disabled';
  if (!enabled) return 'paused';
  if (rule.origin === 'project' && !trusted.has(rule.id)) return 'untrusted';
  return 'active';
}

export function effectiveRules(entries: FileHook[], enabled: boolean, trusted: Set<string>) {
  const summary: HookConfigReview['before'] = {
    active: 0,
    disabled: 0,
    untrusted: 0,
    paused: 0,
    approval: 0,
  };
  const positions = new Map<string, number>();
  const rules = entries.map((rule): HookRuleView => {
    const state = effectiveState(rule, enabled, trusted);
    const order = positions.get(rule.event) ?? 0;
    positions.set(rule.event, order + 1);
    const approval = rule.allowApproval === true;
    summary[state]++;
    if (state === 'active' && approval) summary.approval++;
    return {
      id: rule.id,
      name: rule.name,
      event: rule.event,
      matcher: rule.matcher,
      condition: rule.condition,
      shell: rule.shell,
      command: rule.value,
      args: rule.args,
      format: rule.format ?? 'native',
      timeout: rule.timeout,
      onError: rule.onError,
      contextLimit: rule.additionalContextLimit,
      approval,
      state,
      order,
    };
  });
  return { rules, summary };
}

const comparable = [
  'matcher',
  'condition',
  'shell',
  'command',
  'args',
  'format',
  'approval',
  'timeout',
  'onError',
  'contextLimit',
] as const;

function changedFields(before: HookRuleView, after: HookRuleView) {
  const fields: string[] = comparable.filter((key) => !isDeepStrictEqual(before[key], after[key]));
  if (before.state !== after.state) fields.push('state');
  if (before.name !== after.name && !(generated(before) && generated(after))) fields.push('name');
  return fields;
}

function generated(rule: HookRuleView) {
  return (
    rule.name.startsWith(rule.event + ' ') && /^\d+$/.test(rule.name.slice(rule.event.length + 1))
  );
}

function matchEdits(before: HookRuleView[], after: HookRuleView[]) {
  const unmatched = new Set(before);
  const pairs = new Map<HookRuleView, HookRuleView>();
  const exact = new Map(before.map((rule) => [rule.id, rule]));
  for (const next of after) {
    const original = exact.get(next.id);
    if (!original) continue;
    pairs.set(next, original);
    unmatched.delete(original);
  }
  for (const next of after) {
    if (pairs.has(next)) continue;
    const siblings = [...unmatched].filter((item) => item.event === next.event);
    const named = siblings.filter((item) => !generated(item) && item.name === next.name);
    const original =
      named.length === 1 ? named[0] : siblings.find((item) => item.order === next.order);
    if (!original) continue;
    pairs.set(next, original);
    unmatched.delete(original);
  }
  return { pairs, unmatched };
}

function movedRules(pairs: Map<HookRuleView, HookRuleView>) {
  const moved = new Set<HookRuleView>();
  const ordered = [...pairs.entries()].sort(([a], [b]) => a.order - b.order);
  for (const [next, previous] of ordered) {
    const reversed = ordered.some(([other, original]) => {
      if (next.event !== other.event) return false;
      return (next.order - other.order) * (previous.order - original.order) < 0;
    });
    if (reversed) moved.add(next);
  }
  return moved;
}

export function reviewChanges(before: HookRuleView[], after: HookRuleView[]) {
  const { pairs, unmatched } = matchEdits(before, after);
  const moved = movedRules(pairs);
  const changes: HookChangeEntry[] = [];
  for (const original of unmatched) changes.push({ kind: 'removed', before: original, fields: [] });
  for (const next of after) {
    const previous = pairs.get(next);
    if (!previous) {
      changes.push({ kind: 'added', after: next, fields: [] });
      continue;
    }
    const fields = changedFields(previous, next);
    if (moved.has(next)) fields.push('order');
    if (!fields.length) continue;
    const kind =
      fields.length === 1 && fields[0] === 'order'
        ? 'moved'
        : fields.length === 1 && fields[0] === 'state'
          ? 'state'
          : 'modified';
    changes.push({ kind, before: previous, after: next, fields });
  }
  return changes;
}
