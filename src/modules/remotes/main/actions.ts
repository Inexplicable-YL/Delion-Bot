import { t as i18nT } from '../../../core/protocol/i18n';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, dialog, type OpenDialogOptions, type WebContents } from 'electron';
import { hostPorts } from '../../../core/ports';

export async function pickKeyFile(): Promise<string | null> {
  const home = homedir();
  const sshDirectory = join(home, '.ssh');
  const options: OpenDialogOptions = {
    title: i18nT('remotes.select_private_key_file'),
    defaultPath: existsSync(sshDirectory) ? sshDirectory : home,
    properties: ['openFile'],
  };
  const client = hostPorts().workspaceClient();
  const parent = client && BrowserWindow.fromWebContents(client as WebContents);
  const result = await (parent
    ? dialog.showOpenDialog(parent, options)
    : dialog.showOpenDialog(options));
  return result.canceled ? null : (result.filePaths[0] ?? null);
}
