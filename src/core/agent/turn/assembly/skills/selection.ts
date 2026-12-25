import type { SkillOrigin } from '../../../../protocol/capabilities';
import type { ChatTokenPosition } from '../../../../protocol/chat-input';
import { channel } from 'node:diagnostics_channel';
const signals = channel('nisyro.agent.skills.selections');
interface Grant {
  origin: SkillOrigin;
  revision: number;
  controller: AbortController;
}
interface Window {
  sequence: number;
  grants: Map<string, Grant>;
  conflicts: Set<string>;
  pending: Map<string, AbortController>;
}
const windows = new WeakMap<ReadonlyMap<string, SkillOrigin>, Window>();
function context(selected: ReadonlyMap<string, SkillOrigin>) {
  let state = windows.get(selected);
  if (!state) {
    state = { sequence: 0, grants: new Map(), conflicts: new Set(), pending: new Map() };
    windows.set(selected, state);
  }
  return state;
}
function revoke(state: Window, name: string) {
  const grant = state.grants.get(name);
  state.grants.delete(name);
  const pending = state.pending.get(name);
  state.pending.delete(name);
  grant?.controller.abort();
  pending?.abort();
}
export function clearSelections(selected: Map<string, SkillOrigin>) {
  const state = windows.get(selected);
  selected.clear();
  if (!state) return;
  windows.delete(selected);
  for (const grant of state.grants.values()) grant.controller.abort();
  for (const pending of state.pending.values()) pending.abort();
  if (signals.hasSubscribers)
    signals.publish({
      event: 'settled',
      grants: state.grants.size,
      conflicts: state.conflicts.size,
      updates: state.sequence,
    });
}
export function selectSkills(
  selected: Map<string, SkillOrigin>,
  tokens: readonly ChatTokenPosition[],
) {
  const requested = new Map<string, Set<SkillOrigin>>();
  for (const { token } of tokens) {
    if (token.kind !== 'skill') continue;
    const origins = requested.get(token.name) ?? new Set<SkillOrigin>();
    origins.add(token.origin);
    requested.set(token.name, origins);
  }
  if (!requested.size) return;
  const state = context(selected);
  state.sequence++;
  let conflicts = 0;
  let replaced = 0;
  for (const [name, origins] of requested) {
    if (state.grants.has(name)) replaced++;
    revoke(state, name);
    selected.delete(name);
    const origin = origins.values().next().value;
    if (!origin || origins.size !== 1) {
      state.conflicts.add(name);
      conflicts++;
      continue;
    }
    state.conflicts.delete(name);
    if (selected.size >= 1024) {
      state.conflicts.add(name);
      conflicts++;
      continue;
    }
    const grant = { origin, revision: state.sequence, controller: new AbortController() };
    state.grants.set(name, grant);
    selected.set(name, origin);
  }
  if (signals.hasSubscribers)
    signals.publish({
      event: 'selection',
      count: requested.size,
      replaced,
      conflicts,
      grants: selected.size,
    });
}
export function skillSelection(
  selected: ReadonlyMap<string, SkillOrigin>,
  name: string,
  signal?: AbortSignal,
) {
  const state = context(selected);
  if (state.conflicts.has(name)) return;
  const origin = selected.get(name);
  const grant = state.grants.get(name);
  if (grant && grant.origin !== origin) return;
  let owner = grant?.controller ?? state.pending.get(name);
  if (!owner) {
    if (state.pending.size >= 2048) {
      const oldest = state.pending.keys().next().value;
      if (oldest !== undefined) revoke(state, oldest);
    }
    owner = new AbortController();
    state.pending.set(name, owner);
  }
  const cancellation = signal ? AbortSignal.any([owner.signal, signal]) : owner.signal;
  return {
    origin,
    revision: grant?.revision ?? 0,
    signal: cancellation,
    current: () =>
      !cancellation.aborted &&
      windows.get(selected) === state &&
      !state.conflicts.has(name) &&
      state.grants.get(name) === grant &&
      selected.get(name) === origin,
  };
}
