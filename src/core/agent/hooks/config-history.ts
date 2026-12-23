import { z } from 'zod';
import type {
  HookVersionList,
  HookVersionRequest,
  HookVersionEntry,
} from '../../protocol/hook-file-settings';
import { hostPorts } from '../../ports';
import { digest, hookLocation, type HookLocation } from './config-file';
import type { FileHook } from './config';
import { readHookSetting, writeHookSetting } from './settings';
import { hookEvents } from '../../protocol/hook-preferences';

const limit = 12;
const maxBytes = 1024 * 1024;
const maxTotal = 16 * 1024 * 1024;
const prefix = 'hook-versions:';
const stored = z
  .array(
    z.strictObject({
      id: z.string(),
      at: z.int(),
      text: z.string(),
      rules: z.int(),
      invalid: z.int(),
      events: z.array(z.enum(hookEvents)),
      approval: z.int(),
      enabled: z.boolean(),
    }),
  )
  .max(limit);
type Version = z.output<typeof stored>[number];

function keyFor(location: HookLocation) {
  return prefix + digest(JSON.stringify([location.projectId, location.path]));
}

function load(key: string) {
  const raw = readHookSetting(key);
  return raw ? stored.parse(JSON.parse(raw)) : [];
}

function describe(version: Version): HookVersionEntry {
  const { text, ...info } = version;
  return { ...info, bytes: Buffer.byteLength(text) };
}

function list(versions: Version[]): HookVersionList {
  const entries = versions.map(describe);
  return { revision: digest(JSON.stringify(entries)), entries };
}

function trimHistory(key: string, versions: Version[]) {
  const connection = hostPorts().database();
  const sizes = connection
    .prepare(
      "SELECT key,length(CAST(value AS BLOB)) AS bytes,json_extract(value,'$[0].at') AS recent FROM workspace_settings WHERE key GLOB 'hook-versions:*' AND key<>? ORDER BY recent ASC",
    )
    .all(key) as { key: string; bytes: number }[];
  const remove = connection.prepare('DELETE FROM workspace_settings WHERE key=?');
  let total = sizes.reduce(
    (sum, item) => sum + item.bytes,
    Buffer.byteLength(JSON.stringify(versions)),
  );
  for (const item of sizes) {
    if (total <= maxTotal) break;
    remove.run(item.key);
    total -= item.bytes;
  }
}

interface PreviousConfig {
  source: string | null;
  allowedByFile: boolean;
  document: { rules: FileHook[]; diagnostics: string[] };
}

export function rememberHookVersion(
  location: HookLocation,
  previous: PreviousConfig,
  next: string,
) {
  const { source, document, allowedByFile } = previous;
  if (source === null || source === next) return;
  const key = keyFor(location);
  const id = digest(source);
  const newest: Version = {
    id,
    at: Date.now(),
    text: source,
    rules: document.rules.length,
    invalid: document.diagnostics.length,
    events: [...new Set(document.rules.map((rule) => rule.event))],
    approval: document.rules.filter((rule) => rule.allowApproval).length,
    enabled: allowedByFile,
  };
  const database = hostPorts().database();
  database.transaction(() => {
    const versions = [newest];
    let bytes = Buffer.byteLength(JSON.stringify(newest)) + 2;
    for (const old of load(key)) {
      if (old.id === id) continue;
      bytes += Buffer.byteLength(JSON.stringify(old)) + 1;
      if (versions.length === limit || bytes > maxBytes) break;
      versions.push(old);
    }
    trimHistory(key, versions);
    writeHookSetting(key, versions);
  })();
}

export function hookVersions(projectId: string | null) {
  return list(load(keyFor(hookLocation(projectId))));
}

function checkedHistory(projectId: string | null, revision: string) {
  const key = keyFor(hookLocation(projectId));
  const versions = load(key);
  if (list(versions).revision !== revision) throw new Error('HOOK_HISTORY_CHANGED');
  return { key, versions };
}

export function hookVersion({ projectId, revision, id }: HookVersionRequest) {
  const { versions } = checkedHistory(projectId, revision);
  const version = versions.find((item) => item.id === id);
  if (!version) throw new Error('HOOK_HISTORY_CHANGED');
  return version.text;
}

export function clearHookVersions({ projectId, revision }: Omit<HookVersionRequest, 'id'>) {
  const { key } = checkedHistory(projectId, revision);
  hostPorts().database().prepare('DELETE FROM workspace_settings WHERE key=?').run(key);
  return list([]);
}
