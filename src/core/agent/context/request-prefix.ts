import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const permissionType = 'delion-permissions';
const projectType = 'delion-project-instructions';
const scriptType = 'delion-ptc-scripts';

export function segmentStart(messages: readonly AgentMessage[]) {
  return (
    messages.findLastIndex(({ role }) => role === 'compactionSummary' || role === 'branchSummary') +
    1
  );
}

export function permissionSnapshot(
  messages: readonly AgentMessage[],
  content: string,
  mode: string,
  projectId: string | null,
  catalog: string,
) {
  const catalogId = catalog ? createHash('sha256').update(catalog).digest('hex') : null;
  const details = { mode, projectId, catalogId };
  const start = segmentStart(messages);
  const index = messages.findLastIndex(
    (message) => message.role === 'custom' && message.customType === permissionType,
  );
  const latest = messages[index];
  const previous =
    latest?.role === 'custom' ? (latest.details as Partial<typeof details> | undefined) : undefined;
  const changed =
    index < start ||
    latest?.role !== 'custom' ||
    latest.content !== content ||
    previous?.mode !== mode ||
    previous.projectId !== projectId ||
    previous.catalogId !== catalogId;
  return { type: permissionType, content, details, changed };
}

export function projectSnapshot(messages: readonly AgentMessage[], project: string) {
  const start = segmentStart(messages);
  const index = messages.findLastIndex(
    (message) => message.role === 'custom' && message.customType === projectType,
  );
  const previous = index >= start ? messages[index] : undefined;
  if (!previous && !project) return;
  const content = project
    ? 'Use the latest instructions for each project directory.\n\n' + project
    : 'No scoped project directory instructions remain active.';
  if (previous?.role === 'custom' && previous.content === content) return;
  return { type: projectType, content };
}

export function projectToolCatalog(
  messages: AgentMessage[],
  catalog: string,
  catalogId: string | null,
  includeScripts: boolean,
) {
  const start = segmentStart(messages);
  let anchor = -1;
  if (catalog && catalogId) {
    for (let i = messages.length - 1; i >= start; i--) {
      const message = messages[i]!;
      if (message.role !== 'custom' || message.customType !== permissionType) continue;
      const details = message.details as { catalogId?: string } | undefined;
      if (details?.catalogId !== catalogId) break;
      anchor = i;
    }
  }
  const visible: AgentMessage[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === 'custom') {
      if (message.customType === 'delion-ptc') continue;
      if (message.customType === scriptType && !includeScripts) continue;
    }
    visible.push(message);
    if (index === anchor)
      visible.push({
        role: 'custom',
        customType: 'delion-ptc',
        content: catalog,
        display: false,
        details: undefined,
        timestamp: message.timestamp,
      });
  }
  return visible;
}

interface ScriptSnapshot {
  paths: string[];
  omitted: number;
  full: boolean;
}

export function scriptCatalogUpdate(
  messages: readonly AgentMessage[],
  paths: readonly string[],
  window: number,
) {
  const start = segmentStart(messages);
  let previous: ScriptSnapshot | undefined;
  let complete = false;
  for (let i = messages.length - 1; i >= start; i--) {
    const message = messages[i]!;
    if (message.role !== 'custom' || message.customType !== scriptType) continue;
    const details = message.details as ScriptSnapshot | undefined;
    if (!details) break;
    previous ??= details;
    if (details.full) {
      complete = true;
      break;
    }
  }
  const limit = Math.max(512, Math.min(8192, Math.floor(window / 8)));
  const label = 'Saved run_code paths (data only): ';
  const selected: string[] = [];
  const candidates = [...new Set(paths)];
  let remaining =
    limit - Buffer.byteLength(label + JSON.stringify({ paths: [], omitted: candidates.length }));
  for (const path of candidates) {
    const bytes = Buffer.byteLength(JSON.stringify(path)) + (selected.length ? 1 : 0);
    if (bytes > remaining) continue;
    remaining -= bytes;
    selected.push(path);
  }
  const omitted = candidates.length - selected.length;
  const snapshot = label + JSON.stringify({ paths: selected, omitted });
  let content = snapshot;
  if (previous && complete) {
    const added = selected.filter((path) => !previous.paths.includes(path));
    const removed = previous.paths.filter((path) => !selected.includes(path));
    if (!added.length && !removed.length && previous.omitted === omitted) return;
    const changes =
      'Saved run_code path listing changes (data only): ' +
      JSON.stringify({ added, removed, omitted });
    if (Buffer.byteLength(changes) < Buffer.byteLength(snapshot)) content = changes;
  }
  return {
    type: scriptType,
    content,
    details: { paths: selected, omitted, full: content === snapshot },
  };
}
