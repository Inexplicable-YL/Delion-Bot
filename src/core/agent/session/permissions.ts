import { t as i18nT } from '../../protocol/i18n';
import type { WorkspaceChat, PermissionMode } from '../../protocol/agent';
import { requestApproval } from '../../ports';
import { cancelPermissionOperations } from '../permissions/live-permissions';
import { stopSessionCommands } from '../tasks/tasks';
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
  if (meta.parent_id) throw new Error(i18nT('core.please_switch_permissions_in'));
  if (meta.archived) throw new Error(i18nT('core.archive_session_cannot_switch'));
  const previous = readPermissionMode(id);
  if (mode === 'full' && previous !== 'full') {
    if (fullAccessRequests.has(id)) throw new Error(i18nT('core.the_current_session_cannot'));
    const request = new AbortController();
    fullAccessRequests.set(id, request);
    try {
      const approval = await requestApproval({
        kind: 'full',
        session: id,
        signal: request.signal,
      });
      if (!approval.approved || request.signal.aborted) return snapshot(id);
    } finally {
      fullAccessRequests.delete(id);
    }
  } else cancelFullAccessRequest(id);
  if (previous !== mode) {
    writePermissionMode(id, mode);
    cancelPermissionOperations(id);
    stopSessionCommands(id);
    publish(id);
  }
  return snapshot(id);
}
