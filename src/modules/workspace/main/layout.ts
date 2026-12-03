import { hostPorts } from '../../../core/ports';
import {
  workbenchLayoutSchema,
  type WorkbenchLayout,
  type WorkbenchOwner,
} from '../../../core/protocol/workbench';

const layoutKey = (owner: WorkbenchOwner) =>
  owner.kind === 'project' ? `layout:${owner.id}` : `layout:session:${owner.id}`;

export function loadWorkspaceLayout(owner: WorkbenchOwner): WorkbenchLayout | null {
  const stored = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(layoutKey(owner)) as { value: string } | undefined;
  if (!stored) return null;
  try {
    const parsed = workbenchLayoutSchema.safeParse(JSON.parse(stored.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveWorkspaceLayout(owner: WorkbenchOwner, layout: WorkbenchLayout): void {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(layoutKey(owner), JSON.stringify(layout));
}

export function deleteSessionLayout(sessionId: string): void {
  hostPorts()
    .database()
    .prepare('DELETE FROM workspace_settings WHERE key=?')
    .run(layoutKey({ kind: 'session', id: sessionId }));
}
