import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { SystemMessage } from '@earendil-works/pi-ai';
import { createHash } from 'node:crypto';
import { wireStamp } from '../../../provider/transcript/transaction';
export interface RecoveryScope {
  branch: readonly SessionEntry[];
  budget: number;
  mode?: string;
  route: string;
  system?: SystemMessage;
}
function instructions(system?: SystemMessage) {
  if (!system) return '';
  const hash = createHash('sha256');
  const put = (value: string) => {
    hash.update(String(value.length) + ':');
    hash.update(value);
  };
  if (typeof system.content === 'string') put(system.content);
  else for (const block of system.content) put(block.text);
  for (const [key, value] of Object.entries(system.sections ?? {})) {
    if (typeof value !== 'string') continue;
    put(key);
    put(value);
  }
  return hash.digest('hex');
}
function latest(branch: readonly SessionEntry[]) {
  for (let index = branch.length - 1; index >= 0; index--) {
    const item = branch[index]!;
    if (item.type === 'branch_summary' || item.type === 'context_edit') return;
    if (item.type === 'compaction') return { item, index };
  }
}
function changesWorkspace(entry: SessionEntry) {
  if (entry.type === 'message') {
    const { message } = entry;
    if (message.role === 'user') return true;
    if (message.role !== 'toolResult') return false;
    switch (message.toolName) {
      case 'ls':
      case 'read':
      case 'find':
      case 'grep':
      case 'read_skill':
      case 'tool_search':
      case 'session_read':
      case 'recall_output':
        return false;
      default:
        return true;
    }
  }
  return entry.type === 'custom_message' && entry.customType === 'nisyro-task';
}
export function recoveryAnchor(scope: RecoveryScope) {
  const { branch } = scope;
  const anchor = latest(branch);
  if (!anchor) return;
  const { item, index } = anchor;
  const revision = wireStamp(item.details);
  const limit = Math.max(0, index - 512);
  let changed: string | undefined;
  for (let i = branch.length - 1; i > index; i--) {
    const entry = branch[i]!;
    if (changesWorkspace(entry)) {
      changed = entry.id;
      break;
    }
  }
  const signature = createHash('sha256');
  for (let i = limit; i <= index; i++) {
    const entry = branch[i]!;
    signature.update(JSON.stringify([entry.id, entry.parentId, entry.type]));
  }
  signature.update(item.summary);
  const key = JSON.stringify([
    item.id,
    index,
    item.firstKeptEntryId,
    signature.digest('hex'),
    revision,
    changed,
    scope.budget,
    scope.mode,
    scope.route,
    instructions(scope.system),
  ]);
  return { key, item, index, cacheable: revision !== undefined, changed };
}
export type RecoveryAnchor = NonNullable<ReturnType<typeof recoveryAnchor>>;
