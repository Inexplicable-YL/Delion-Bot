import type { SessionManager } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { getToolStateChanges } from '@earendil-works/pi-ai';
import {
  permissionSnapshot,
  scriptCatalogUpdate,
  projectSnapshot,
  type RequestView,
} from '../../context/request-prefix';
import { collaborationUpdate, collaborationType } from './collaboration';
import type { ExecutionMode } from '../../sandbox/mode';
interface Material {
  messages: readonly AgentMessage[];
  changes: ReturnType<typeof getToolStateChanges>;
  available: readonly string[];
  mode: ExecutionMode;
  projectId: string | null;
  permission: string;
  catalog: string;
  includeScripts: boolean;
  paths?: string[];
  window: number;
  project: string;
}
type Journal = Pick<
  SessionManager,
  'getBranch' | 'appendCustomMessageEntry' | 'appendMessage' | 'appendCustomEntry'
>;
export function requestPlan(manager: Journal, view: RequestView, material: Material) {
  const {
    messages,
    changes,
    available,
    mode,
    projectId,
    permission,
    catalog,
    includeScripts,
    paths,
    window,
    project,
  } = material;
  const policy = permissionSnapshot(messages, permission, mode, projectId, catalog);
  const scripts =
    paths && includeScripts ? scriptCatalogUpdate(messages, paths, window) : undefined;
  const collaboration = collaborationUpdate(
    manager.getBranch(),
    mode,
    available.includes('exit_plan_mode'),
  );
  const instructions = projectSnapshot(messages, project);
  const toolsChanged = changes.toolsAdded.length > 0 || changes.toolsRemoved.length > 0;
  const prefix = {
    catalog,
    catalogId: policy.details.catalogId,
    includeScripts,
    collaboration: collaboration.prompt,
  };
  const canReadSession = available.includes('session_read');
  let consumed = false;
  return () => {
    if (consumed) throw new Error('The request plan has already been published');
    consumed = true;
    if (toolsChanged)
      manager.appendMessage({ role: 'system', content: '', timestamp: Date.now(), ...changes });
    if (policy.changed)
      manager.appendCustomMessageEntry(policy.type, policy.content, false, policy.details);
    if (scripts)
      manager.appendCustomMessageEntry(scripts.type, scripts.content, false, scripts.details);
    if (collaboration.changed)
      manager.appendCustomEntry(collaborationType, { prompt: collaboration.prompt });
    if (instructions)
      manager.appendCustomMessageEntry(instructions.type, instructions.content, false);
    view.prefix = prefix;
    view.canReadSession = canReadSession;
    return {
      toolsChanged,
      permissionChanged: policy.changed,
      scriptsChanged: !!scripts,
      collaborationChanged: collaboration.changed,
      projectChanged: !!instructions,
    };
  };
}
