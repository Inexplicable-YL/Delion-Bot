import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const permissionType = 'delion-permissions';
const projectType = 'delion-project-instructions';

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
      if (message.customType === 'delion-ptc-scripts' && !includeScripts) continue;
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
