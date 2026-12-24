import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { backgroundTaskReminderSnapshot } from './system-reminder';

const permissionType = 'nisyro-permissions';
const projectType = 'nisyro-project-instructions';
const projectInactive = 'No scoped project directory instructions remain active.';
const scriptType = 'nisyro-ptc-scripts';

export interface RequestView {
  canReadSession?: boolean;
  inspect?: import('./report/page').ContextInspector;
  prefix?: {
    catalog: string;
    catalogId: string | null;
    includeScripts: boolean;
    collaboration: string | null | undefined;
  };
  calibration?: import('./tool-calibration').ToolCalibration;
  usageCalibration?: import('./usage-calibration').UsageCalibration;
  requestTrace?: import('./request-trace').RequestTrace;
  compactionDiagnostics?: import('./compaction-diagnostics').CompactionDiagnostics;
  autoCompactAt?: number;
  precompute?: () => void;
  stopPrecompute?: () => void;
}

export function visibleHistory(messages: AgentMessage[], view?: RequestView) {
  const prefix = view?.prefix;
  return prefix
    ? projectToolCatalog(messages, prefix.catalog, prefix.catalogId, prefix.includeScripts)
    : messages;
}

export function permissionPrefixChanged(messages: readonly AgentMessage[], index: number) {
  const message = messages[index];
  if (message?.role !== 'custom' || message.customType !== permissionType) return false;
  const current = message.details as { mode?: string; catalogId?: string | null } | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const previous = messages[i]!;
    if (previous.role === 'compactionSummary' || previous.role === 'branchSummary') break;
    if (previous.role !== 'custom' || previous.customType !== permissionType) continue;
    const before = previous.details as typeof current;
    return current?.mode !== before?.mode || current?.catalogId !== before?.catalogId;
  }
  return Boolean(current?.catalogId);
}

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
  const latest = messages[index];
  const previous = index >= start ? latest : undefined;
  const content = project
    ? 'Use the latest instructions for each project directory.\n\n' + project
    : projectInactive;
  if (previous?.role === 'custom' && previous.content === content) return;
  if (
    !previous &&
    !project &&
    (!latest || (latest.role === 'custom' && latest.content === projectInactive))
  )
    return;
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
      if (message.customType === 'nisyro-ptc') continue;
      if (message.customType === scriptType && !includeScripts) continue;
    }
    visible.push(message);
    if (index === anchor)
      visible.push({
        role: 'custom',
        customType: 'nisyro-ptc',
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

const scriptLabel = 'Saved run_code paths (data only): ';

export function prefixSnapshot(message: Extract<AgentMessage, { role: 'custom' }>) {
  const content = message.content;
  if (typeof content !== 'string') return;
  if (message.customType === projectType) return { full: true, render: () => content };
  const taskReminder = backgroundTaskReminderSnapshot(message);
  if (taskReminder) return taskReminder;
  if (message.customType !== scriptType) return;
  const details = message.details as ScriptSnapshot | undefined;
  if (!details) return;
  const { paths, omitted, full } = details;
  return { full, render: () => scriptLabel + JSON.stringify({ paths, omitted }) };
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
  const selected: string[] = [];
  const candidates = [...new Set(paths)];
  let remaining =
    limit -
    Buffer.byteLength(scriptLabel + JSON.stringify({ paths: [], omitted: candidates.length }));
  for (const path of candidates) {
    const bytes = Buffer.byteLength(JSON.stringify(path)) + (selected.length ? 1 : 0);
    if (bytes > remaining) continue;
    remaining -= bytes;
    selected.push(path);
  }
  const omitted = candidates.length - selected.length;
  const snapshot = scriptLabel + JSON.stringify({ paths: selected, omitted });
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

export function withCollaborationPrompt(
  messages: AgentMessage[],
  prompt: string | null | undefined,
) {
  let applied = false;
  const result = messages.map((message) => {
    if (message.role !== 'system') return message;
    const sections = message.sections;
    if (!prompt) {
      if (!sections || !Object.hasOwn(sections, 'collaboration_mode')) return message;
      const { collaboration_mode: _, ...rest } = sections;
      return { ...message, sections: rest };
    }
    if (!applied) {
      applied = true;
      return { ...message, sections: { ...sections, collaboration_mode: prompt } };
    }
    if (!sections || !Object.hasOwn(sections, 'collaboration_mode')) return message;
    const { collaboration_mode: _, ...rest } = sections;
    return { ...message, sections: rest };
  });
  if (prompt && !applied)
    result.unshift({
      role: 'system' as const,
      content: '',
      sections: { collaboration_mode: prompt },
      timestamp: 0,
    });
  return result;
}
