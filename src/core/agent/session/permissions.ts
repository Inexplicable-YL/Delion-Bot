import type { WorkspaceChat, PermissionMode } from '../../protocol/agent';
import { hostPorts } from '../../ports';
import { cancelPermissionOperations } from '../sandbox/live-permissions';
import { stopSessionCommands } from '../tasks';
import { publish, snapshot } from './projection';
import { readPermissionMode, row, writePermissionMode } from './store';

const fullAccessRequests = new Map<string, AbortController>();

export function cancelFullAccessRequest(id: string) {
  fullAccessRequests.get(id)?.abort();
}

export async function setSessionPermissionMode(
  id: string,
  mode: PermissionMode,
): Promise<WorkspaceChat> {
  const meta = row(id);
  if (meta.parent_id) throw new Error('请在主会话切换权限');
  if (meta.archived) throw new Error('归档会话无法切换权限');
  const previous = readPermissionMode(id);
  if (mode === 'full' && previous !== 'full') {
    if (fullAccessRequests.has(id)) throw new Error('当前会话无法申请完全访问');
    const request = new AbortController();
    fullAccessRequests.set(id, request);
    try {
      const approval = await hostPorts().desktop.approve?.({
        kind: 'full',
        session: id,
        signal: request.signal,
      });
      if (!approval?.approved || request.signal.aborted) return snapshot(id);
    } finally {
      fullAccessRequests.delete(id);
    }
  } else cancelFullAccessRequest(id);
  if (previous !== mode) {
    writePermissionMode(id, mode);
    cancelPermissionOperations(id);
    if (previous === 'full') stopSessionCommands(id);
    publish(id);
  }
  return snapshot(id);
}
