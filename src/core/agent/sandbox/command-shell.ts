export type CommandShell = 'bash' | 'cmd' | 'powershell';
type SessionShell = 'auto' | 'cmd' | 'powershell' | 'bash' | 'sh';

export function resolveCommandShell(
  preference: SessionShell,
  windows: boolean,
  fullAccess: boolean,
  bashAvailable: boolean,
): CommandShell {
  if (!windows) return 'bash';
  if (preference === 'powershell') return 'powershell';
  if (preference === 'auto' && fullAccess && bashAvailable) return 'bash';
  return 'cmd';
}
