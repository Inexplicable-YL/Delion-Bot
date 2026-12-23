import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { hostPorts } from '../../ports';
import { permissionRuleMatches as covers } from './permission-pattern';
import { digest, type HookLocation } from './config-file';
import { type Handler, type HookPayload } from './events';
import { readHookSetting, writeHookSetting } from './settings';
import { hookPath } from './tool-input';

import {
  policyDestination as destination,
  policyDirectory as directory,
  policyMode as mode,
  policyRule as rule,
  policyAuthor,
  policySchema,
  type PolicyAuthor,
  type HookPolicy as Policy,
} from '../../protocol/hook-access';

type Destination = z.output<typeof destination>;
const behavior = z.enum(['deny', 'ask', 'allow']);
const ruleUpdate = z.strictObject({
  type: z.enum(['addRules', 'replaceRules', 'removeRules']),
  behavior,
  rules: z.array(rule).max(128),
  destination,
});
const directoryUpdate = z.strictObject({
  type: z.enum(['addDirectories', 'removeDirectories']),
  directories: z.array(directory).max(128),
  destination,
});
const modeUpdate = z.strictObject({ type: z.literal('setMode'), mode, destination });

export const updatesSchema = z.array(z.union([ruleUpdate, directoryUpdate, modeUpdate])).max(128);

type Rule = z.output<typeof rule>;
type Update = z.output<typeof updatesSchema>[number];
type Behavior = z.output<typeof behavior>;

export interface PermissionChanges {
  owner: string;
  generation?: number;
  changes: Update[];
}

export const storageSchema = z
  .array(z.strictObject({ owner: z.string(), author: policyAuthor, policy: policySchema }))
  .max(256);
type StoredPolicy = z.output<typeof storageSchema>[number];

export function policyOwner(rule: Handler) {
  return digest(
    JSON.stringify([
      rule.id,
      rule.action,
      rule.allowApproval,
      rule.scope,
      rule.directory,
      rule.projectId,
      rule.event,
      rule.matcher,
      rule.condition,
      rule.shell,
      rule.value,
      rule.args,
      rule.format,
      rule.onError,
      rule.timeout,
    ]),
  );
}

function emptyPolicy(): Policy {
  return { allow: [], deny: [], ask: [], directories: [] };
}

function identity(item: Rule) {
  return JSON.stringify([item.toolName, item.ruleContent]);
}

function applyRules(current: Policy, update: z.output<typeof ruleUpdate>) {
  const previous = update.type === 'replaceRules' ? [] : current[update.behavior];
  const rules = new Map(previous.map((item) => [identity(item), item]));
  for (const item of update.rules) {
    const key = identity(item);
    if (update.type === 'removeRules') rules.delete(key);
    else rules.set(key, item);
  }
  current[update.behavior] = [...rules.values()];
}

function applyDirectories(current: Policy, update: z.output<typeof directoryUpdate>, cwd: string) {
  const dirs = new Set(current.directories);
  for (const path of update.directories) {
    const absolute = hookPath(path, cwd);
    if (update.type === 'addDirectories') dirs.add(absolute);
    else dirs.delete(absolute);
  }
  current.directories = [...dirs];
}

function apply(current: Policy, update: Update, cwd: string) {
  if ('rules' in update) applyRules(current, update);
  else if ('directories' in update) applyDirectories(current, update, cwd);
  else current.mode = update.mode;
}

function load(key: string) {
  const raw = readHookSetting(key);
  const entries = raw ? storageSchema.parse(JSON.parse(raw)) : [];
  return new Map(entries.map((entry) => [entry.owner, entry]));
}

function inside(directory: string, path: string) {
  const rest = relative(directory, path);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

function decision(policy: Policy, input: HookPayload, cwd: string): Behavior | undefined {
  const name = input.tool_name;
  if (!name) return;
  if (policy.deny.some((rule) => covers(rule, input, cwd))) return 'deny';
  if (policy.ask.some((rule) => covers(rule, input, cwd))) return 'ask';
  if (policy.mode === 'plan' && !['ls', 'find', 'read', 'grep'].includes(name)) return 'deny';
  if (policy.allow.some((rule) => covers(rule, input, cwd, true))) return 'allow';
  if (policy.mode === 'dontAsk') return 'deny';
  if (policy.mode === 'bypassPermissions') return 'allow';
  const request = input.permission_request;
  const path = request && 'path' in request ? request.path : input.tool_input?.path;
  if (typeof path === 'string' && ['read', 'edit', 'write', 'mkdir'].includes(name)) {
    if (policy.mode === 'acceptEdits' && (name === 'write' || name === 'edit')) return 'allow';
    if (policy.directories.some((root) => inside(root, resolve(cwd, path)))) return 'allow';
  }
}

function stronger(current: Behavior | undefined, next: Behavior | undefined) {
  if (current === 'deny' || next === 'deny') return 'deny';
  if (current === 'ask' || next === 'ask') return 'ask';
  return next ?? current;
}

const generations = new Map<string, number>();

export function authorizationGeneration(owner: string) {
  return generations.get(owner) ?? 0;
}

export function retirePolicies(previous: Handler[], current: Handler[]) {
  const retained = new Set(
    current.filter((rule) => rule.enabled && rule.allowApproval).map(policyOwner),
  );
  const retired = new Set(
    previous
      .filter((rule) => rule.allowApproval)
      .map(policyOwner)
      .filter((id) => !retained.has(id)),
  );
  if (!retired.size) return;
  removePolicies((item) => retired.has(item.owner));
  for (const owner of retired) generations.set(owner, authorizationGeneration(owner) + 1);
}

export function reconcileFilePolicies(location: HookLocation, rules: Handler[]) {
  const sourceId = digest(location.directory);
  const active = new Set(rules.filter((rule) => rule.allowApproval).map(policyOwner));
  removePolicies((item) => item.author.sourceId === sourceId && !active.has(item.owner));
}

function removePolicies(matches: (item: StoredPolicy) => boolean) {
  const database = hostPorts().database();
  const records = database
    .prepare("SELECT key,value FROM workspace_settings WHERE key GLOB 'hook-policy:*'")
    .all() as { key: string; value: string }[];
  const remove = database.prepare('DELETE FROM workspace_settings WHERE key=?');
  for (const { key, value } of records) {
    const original = storageSchema.parse(JSON.parse(value));
    const remaining = original.filter((item) => !matches(item));
    if (original.length === remaining.length) continue;
    if (remaining.length) writeHookSetting(key, remaining);
    else remove.run(key);
  }
}

export class HookPermissionStore {
  private session = new Map<string, StoredPolicy>();
  private readonly revisions = new Map<string, number>();
  private readonly keys: Record<Exclude<Destination, 'session'>, string | undefined>;

  constructor(
    private readonly cwd: string,
    private readonly projectId: string | null,
    private readonly sessionId: string,
  ) {
    this.keys = {
      userSettings: 'hook-policy:user',
      projectSettings: projectId ? 'hook-policy:project:' + digest(projectId) : undefined,
      localSettings: 'hook-policy:local:' + digest(JSON.stringify([cwd, projectId])),
    };
  }

  clear() {
    this.session.clear();
    this.revisions.clear();
  }

  currentPolicies() {
    const result: StoredPolicy[] = [];
    for (const [owner, record] of this.session) {
      if (this.revisions.get(owner) === authorizationGeneration(owner)) result.push(record);
    }
    return result;
  }

  revoke(owner: string) {
    this.session.delete(owner);
    this.revisions.delete(owner);
  }

  private author(rule: Handler, destination: Destination): PolicyAuthor {
    const scoped = destination !== 'userSettings';
    return {
      id: rule.id,
      name: rule.name,
      source: 'origin' in rule ? rule.origin : 'settings',
      ...('origin' in rule && { sourceId: digest(rule.directoryPath) }),
      projectId: scoped ? this.projectId : null,
      destination,
      updatedAt: Date.now(),
      ...(destination === 'localSettings' && { directory: this.cwd }),
      ...(destination === 'session' && { sessionId: this.sessionId }),
    };
  }

  private key(destination: Destination) {
    if (destination === 'session') return 'session';
    const key = this.keys[destination];
    if (!key) throw new Error('HOOK_PERMISSION_SCOPE_UNAVAILABLE');
    return key;
  }

  update(changes: PermissionChanges[], handlers: Handler[]) {
    const active = new Map(
      handlers
        .filter((rule) => rule.allowApproval)
        .map((handler) => [policyOwner(handler), handler]),
    );
    const staged = new Map<string, Map<string, StoredPolicy>>();
    for (const { owner, generation, changes: updates } of changes) {
      if (generation !== undefined && generation !== authorizationGeneration(owner))
        throw new Error('HOOK_PERMISSION_OWNER_REVOKED');
      const handler = active.get(owner);
      if (!handler) throw new Error('HOOK_PERMISSION_OWNER_REVOKED');
      for (const update of updates) {
        if (update.destination === 'userSettings' && handler.scope !== 'global')
          throw new Error('HOOK_PERMISSION_SCOPE_UNAVAILABLE');
        const key = this.key(update.destination);
        let policies = staged.get(key);
        if (!policies) {
          policies = key === 'session' ? structuredClone(this.session) : load(key);
          staged.set(key, policies);
        }
        const policy = policies.get(owner)?.policy ?? emptyPolicy();
        apply(policy, update, this.cwd);
        if (
          !policy.allow.length &&
          !policy.ask.length &&
          !policy.deny.length &&
          !policy.directories.length &&
          (!policy.mode || policy.mode === 'default')
        )
          policies.delete(owner);
        else
          policies.set(owner, { owner, policy, author: this.author(handler, update.destination) });
      }
    }
    const writes = new Map<string, z.output<typeof storageSchema>>();
    for (const [key, policies] of staged) {
      const entries = storageSchema.parse([...policies.values()]);
      if (key !== 'session') writes.set(key, entries);
    }
    if (writes.size) {
      const store = hostPorts().database();
      store.transaction(() => {
        for (const [key, data] of writes) writeHookSetting(key, data);
      })();
    }
    const temporary = staged.get('session');
    if (temporary) {
      this.session = temporary;
      for (const { owner, changes: updates } of changes) {
        if (updates.some((u) => u.destination === 'session'))
          this.revisions.set(owner, authorizationGeneration(owner));
      }
    }
  }

  resolve(input: HookPayload, rules: Handler[]) {
    const owners = new Set(rules.filter((rule) => rule.allowApproval).map(policyOwner));
    for (const [owner, revision] of this.revisions) {
      if (owners.has(owner) && authorizationGeneration(owner) === revision) continue;
      this.revisions.delete(owner);
      this.session.delete(owner);
    }
    if (!owners.size) return;
    let result: Behavior | undefined;
    for (const store of [
      this.session,
      ...Object.values(this.keys).flatMap((key) => (key ? [load(key)] : [])),
    ]) {
      for (const [owner, { policy }] of store) {
        if (!owners.has(owner)) continue;
        result = stronger(result, decision(policy, input, this.cwd));
        if (result === 'deny') return result;
      }
    }
    return result;
  }
}
