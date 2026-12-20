import { BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { t } from '../../core/protocol/i18n';

export function sendToRenderer(target: WebContents, channel: string, ...args: unknown[]) {
  if (target.isDestroyed() || target.isCrashed()) return;
  const frame = target.mainFrame;
  if (!frame.isDestroyed() && !frame.detached) frame.send(channel, ...args);
}

export function checkWorkspaceSender(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) throw new Error(t('main.unauthorized_caller'));
  if (!isWorkspaceWindow(frame.url)) throw new Error(t('main.unauthorized_caller'));
}

function isWorkspaceWindow(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return url.pathname.endsWith('/renderer/index.html');
    return url.origin === 'http://127.0.0.1:5173' && url.pathname === '/';
  } catch {
    return false;
  }
}

export function workspaceWindow(): BrowserWindow | null {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && isWorkspaceWindow(window.webContents.getURL())) return window;
  }
  return null;
}
