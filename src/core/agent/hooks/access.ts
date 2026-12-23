import { hostPorts } from '../../ports';
import type { HookAccess, HookAccessQuery, HookRevokeRequest } from '../../protocol/hook-access';
import { live } from '../session/live';
import { storageSchema, type HookPermissionStore } from './permission-updates';
import { writeHookSetting } from './settings';
import { digest } from './config-file';

interface PolicyRecord {
  entry: HookAccess['entries'][number];
  remove: () => void;
}

function persisted(ruleId: string) {
  const database = hostPorts().database();
  const stored = database
    .prepare("SELECT key,value FROM workspace_settings WHERE key GLOB 'hook-policy:*' ORDER BY key")
    .all() as { key: string; value: string }[];
  const records: PolicyRecord[] = [];
  for (const { key, value } of stored) {
    const policies = storageSchema.parse(JSON.parse(value));
    for (const { author, owner, policy } of policies) {
      if (author.id !== ruleId) continue;
      const record = digest(JSON.stringify([key, owner]));
      records.push({
        entry: { record, author, policy },
        remove() {
          const kept = policies.filter((item) => item.owner !== owner);
          if (kept.length) writeHookSetting(key, kept);
          else database.prepare('DELETE FROM workspace_settings WHERE key=?').run(key);
        },
      });
    }
  }
  return records;
}

function temporary(ruleId: string, store: HookPermissionStore) {
  const records: PolicyRecord[] = [];
  for (const { owner, author, policy } of store.currentPolicies()) {
    if (author.id !== ruleId) continue;
    const record = digest(JSON.stringify([author.sessionId, owner]));
    records.push({ entry: { record, author, policy }, remove: () => store.revoke(owner) });
  }
  return records;
}

function inspect(ruleId: string) {
  const records = persisted(ruleId);
  for (const entry of live.values()) {
    if (entry.hooks) records.push(...temporary(ruleId, entry.hooks.permissions));
  }
  const entries = records
    .map((item) => item.entry)
    .sort((a, b) => b.author.updatedAt - a.author.updatedAt || a.record.localeCompare(b.record));
  const revision = digest(JSON.stringify(entries));
  return { records, result: { revision, entries } };
}

export function hookAccess({ ruleId }: HookAccessQuery): HookAccess {
  return inspect(ruleId).result;
}

export function revokeHookAccess({ ruleId, revision, record }: HookRevokeRequest): HookAccess {
  const database = hostPorts().database();
  return database.transaction(() => {
    const { records, result } = inspect(ruleId);
    const target = records.find((item) => item.entry.record === record);
    if (result.revision !== revision || !target) throw new Error('HOOK_POLICY_CHANGED');
    target.remove();
    return inspect(ruleId).result;
  })();
}
