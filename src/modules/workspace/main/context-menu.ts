import { t as i18nT } from '../../../core/protocol/i18n';
import {
  BrowserWindow,
  clipboard,
  Menu,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';

export function attachContextMenu(webContents: WebContents): void {
  webContents.on('context-menu', (_event, params) => {
    const items: MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      if (params.editFlags.canUndo)
        items.push({ role: 'undo', label: i18nT('workspace.cancel_2') });
      if (params.editFlags.canRedo) items.push({ role: 'redo', label: i18nT('workspace.redo') });
      if (items.length) items.push({ type: 'separator' });
      if (params.editFlags.canCut) items.push({ role: 'cut', label: i18nT('workspace.cut') });
    }
    if (params.editFlags.canCopy) items.push({ role: 'copy', label: i18nT('workspace.copy') });
    if (params.isEditable && params.editFlags.canPaste)
      items.push({ role: 'paste', label: i18nT('workspace.paste') });
    if (params.linkURL) {
      items.push({ type: 'separator' });
      items.push({
        label: i18nT('workspace.copy_link_address'),
        click: () =>
          void clipboard.writeText(params.linkURL).catch((error: unknown) => {
            console.error(i18nT('workspace.failed_to_copy_link'), error);
          }),
      });
    }
    if (params.selectionText || params.isEditable)
      items.push({ role: 'selectAll', label: i18nT('workspace.select_all') });
    if (!items.length) return;
    Menu.buildFromTemplate(items).popup({
      window: BrowserWindow.fromWebContents(webContents) ?? undefined,
    });
  });
}
