import { contextBridge, webUtils } from 'electron';
import { version } from '../../../package.json';
import type { NisyroApi } from './api';
import { bridge } from './bridge';
import { trayMenuApi } from './tray-menu';
import { windowApi } from './window';

contextBridge.exposeInMainWorld('nisyro', {
  platform: process.platform,
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  bridge,
  version,
  updatedOnLaunch: process.argv.includes('--nisyro-updated'),
  window: windowApi,
  trayMenu: trayMenuApi,
} satisfies NisyroApi);
