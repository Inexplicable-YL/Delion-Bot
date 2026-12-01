import { hostPorts } from '../../../core/ports';

const pendingInstallKey = 'pending-install';

export function savedPendingInstall(): boolean {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(pendingInstallKey) as { value: string } | undefined;
  return row?.value === '1';
}

export function setPendingInstall(pending: boolean): boolean {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(pendingInstallKey, pending ? '1' : '0');
  return pending;
}
