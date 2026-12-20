import { ipcMain } from 'electron';
import { hostPorts } from '../../core/ports';
import { checkWorkspaceSender, workspaceWindow } from './window';
import type { ModuleDefinition } from '../module';
import { t } from '../../core/protocol/i18n';

export function registerModuleIpc(modules: ModuleDefinition[]): void {
  ipcMain.handle('contract:subscribe', (event) => {
    checkWorkspaceSender(event);
    hostPorts().broadcaster.subscribe(event.sender);
  });
  for (const { ipc } of modules) {
    if (!ipc) continue;
    for (const name of Object.keys(ipc.contract.procedures)) {
      ipcMain.handle(`${ipc.contract.namespace}:${name}`, (event, input: unknown) => {
        checkWorkspaceSender(event);
        if (
          ipc.contract.namespace === 'chat' &&
          [
            'permissionRequests',
            'permissionGrants',
            'decidePermissionRequest',
            'revokePermissionGrant',
          ].includes(name) &&
          workspaceWindow()?.webContents !== event.sender
        )
          throw new Error(t('main.approve_permissions_from_the'));
        return ipc.call(name, input);
      });
    }
  }
}
