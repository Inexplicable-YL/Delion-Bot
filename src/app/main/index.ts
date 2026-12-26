import { t as i18nT } from '../../core/protocol/i18n';
import {
  app,
  autoUpdater as electronAutoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  screen,
  shell,
  Tray,
} from 'electron';
import { join } from 'node:path';
import { profilePaths } from './profile';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { closeDatabase, getDatabase, openDatabase } from './database';
import { startAppDiagnostics } from './diagnostics';
import { auditWriter } from '../../core/data/diagnostics/audit-writer';
import { startRetention } from '../../core/data/diagnostics/retention';
import { startTraceRecorder } from '../../core/data/diagnostics/trace-recorder';
import { retentionAreas } from '../../core/agent/diagnostics/areas';
import { checkWorkspaceSender, sendToRenderer } from './window';
import type { TrayAction } from '../preload/api';
import {
  attachContextMenu,
  registerPreviewProtocol,
  registerPreviewScheme,
} from '../../modules/workspace';
import { closeAllTerminals, locateBash, prependRuntimePath } from '../../modules/terminal';
import { closeHelper } from '../../core/remote/helper';
import { preloadPi } from '../../core/agent/session/store';
import {
  cleanupRecoveredRemoteTasks,
  recoverInterruptedTasks,
} from '../../core/agent/tasks/task-history';
import { live } from '../../core/agent/session/live';
import { runningTasks } from '../../core/agent/tasks/tasks';
import { hasUpcomingSchedules } from '../../modules/schedule';
import { closeAllPortTunnels, closeRemoteOpens } from '../../modules/remotes';
import { closeRemoteWatch } from '../../core/remote/watch';
import { registerSearchProvider } from '../../modules/search';
import { registerModuleIpc } from './ipc';
import { modules } from '../modules';
import {
  gcChatMedia,
  hasLiveSessions,
  loadPi,
  registerAgentIpc,
  shutdownSessions,
} from './agent-ipc';
import { provideHostPorts } from '../../core/ports';
import { electronPorts, hydrateSecrets } from './host-electron';
import { trayMenuPosition } from './tray-menu-position';
import {
  applyTheme,
  desktopEvents,
  loadApplicationSettings,
  desktopPreferences,
  savedLocale,
  savedTheme,
  savedZoom,
  settingsSearch,
} from '../../modules/settings';
import { applyMainLocale } from './i18n';
import { t, type Locale } from '../../core/protocol/i18n';

import Database from 'better-sqlite3';
import { spawn as spawnPty } from 'node-pty';

app.commandLine.appendSwitch('enable-smooth-scrolling');
registerPreviewScheme();

const devUrl = !app.isPackaged ? process.env.NISYRO_DEV_URL : undefined;

ipcMain.on('window:minimize', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});

ipcMain.on('window:toggle-maximize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return;
  if (window.isMaximized()) {
    window.unmaximize();
  } else {
    window.maximize();
  }
});

ipcMain.on('window:close', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

ipcMain.on('window:quit', (event) => {
  checkWorkspaceSender(event);
  quitApp();
});

ipcMain.handle('window:get-state', (event) => ({
  maximized: BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
}));

ipcMain.on('window:locale', (event) => {
  event.returnValue = event.senderFrame === event.sender.mainFrame ? savedLocale() : 'zh-CN';
});

ipcMain.on('window:content-ready', (event) => {
  if (event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame)
    void preloadPi().catch(console.error);
});

const terminalSmokeTest = process.argv.includes('--terminal-smoke-test');
const smokeTest = process.argv.includes('--smoke-test') || terminalSmokeTest;
let startHidden = process.argv.includes('--hidden');
if (smokeTest && !terminalSmokeTest) {
  const profile = mkdtempSync(join(tmpdir(), 'nisyro-smoke-'));
  app.setPath('userData', profile);
  app.setPath('documents', profile);
  app.setPath('home', profile);
} else if (!terminalSmokeTest) {
  const profile = profilePaths(
    app.getPath('appData'),
    app.getPath('documents'),
    process.env,
  ).userData;
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}
const launchLocale = loadApplicationSettings(app.getPath('userData'));
function bootLocale(): Locale {
  if (launchLocale === 'en-US' || launchLocale === 'zh-CN') return launchLocale;
  try {
    const path = join(app.getPath('userData'), 'nisyro.db');
    if (!existsSync(path)) return 'zh-CN';
    const db = new Database(path, { readonly: true });
    const row = db.prepare("SELECT value FROM workspace_settings WHERE key='locale'").get() as
      { value: string } | undefined;
    db.close();
    return row?.value === 'en-US' ? 'en-US' : 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}
app.commandLine.appendSwitch('lang', bootLocale());
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
const diagnostics = hasSingleInstanceLock && !smokeTest ? startAppDiagnostics() : undefined;
let stopModules: (() => void)[] = [];
let stopStorage: (() => void)[] = [];
let tray: Tray | undefined;
let trayMenu: BrowserWindow | undefined;
let trayMenuInset = 0;
let trayIconWatch: NodeJS.Timeout | undefined;
const trayIconWatchInterval = 200;
let mainWindow: BrowserWindow | undefined;
let quitting = false;

function quitApp() {
  quitting = true;
  app.quit();
}

electronAutoUpdater.on('before-quit-for-update', () => {
  quitting = true;
});

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) showMainWindow(mainWindow);
});
if (smokeTest) {
  setTimeout(
    () => {
      console.error('Smoke check timed out');
      app.exit(1);
    },
    terminalSmokeTest ? 60000 : 15000,
  ).unref();
}

const initialized = app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return false;
  await hydrateSecrets();
  provideHostPorts(electronPorts);
  openDatabase(modules);
  applyMainLocale(savedLocale());
  if (process.platform === 'win32') app.setAppUserModelId('io.nisyro.desktop');
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(buildMacApplicationMenu());
    if (app.isPackaged && !smokeTest) startHidden ||= app.getLoginItemSettings().wasOpenedAtLogin;
  } else Menu.setApplicationMenu(null);
  desktopEvents.on('locale', (locale: Locale) => {
    for (const window of BrowserWindow.getAllWindows())
      sendToRenderer(window.webContents, 'window:locale-changed', locale);
    if (process.platform === 'darwin') Menu.setApplicationMenu(buildMacApplicationMenu());
    if (tray && mainWindow && !mainWindow.isDestroyed())
      tray.setContextMenu(buildTrayContextMenu(mainWindow));
    if (trayMenu && !trayMenu.isDestroyed()) trayMenu.destroy();
  });
  recoverInterruptedTasks();
  void cleanupRecoveredRemoteTasks().catch((error: unknown) =>
    console.error(i18nT('main.failed_to_cancel_disconnected'), error),
  );
  stopStorage = [
    startTraceRecorder(() => getDatabase()),
    () => auditWriter.close(),
    startRetention(() => getDatabase(), retentionAreas),
  ];
  prependRuntimePath();
  registerPreviewProtocol();
  applyTheme(savedTheme());
  if (process.platform === 'darwin') {
    app.dock?.setIcon(nativeImage.createFromPath(join(__dirname, 'icons', 'Nisyro.png')));
  }
  registerAgentIpc();
  registerModuleIpc(modules);
  for (const module of modules) module.register?.();
  registerSearchProvider(settingsSearch);
  gcChatMedia();
  if (!smokeTest) {
    stopModules = modules.flatMap((module) => module.start?.() ?? []);
  }
  return true;
});

function openExternalUrl(url: string): void {
  try {
    const external = new URL(url);
    if (external.protocol === 'https:' || external.protocol === 'http:') {
      void shell.openExternal(external.href);
    }
  } catch {}
}

async function createWindow(): Promise<void> {
  if (!hasSingleInstanceLock) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    showMainWindow(mainWindow);
    return;
  }
  const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#121214' : '#f5f5f7');
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 600,
    minHeight: 600,
    show: !smokeTest && (!startHidden || !desktopPreferences().tray),
    backgroundColor: backgroundColor(),
    icon: nativeImage.createFromPath(join(app.getAppPath(), 'assets', 'Nisyro.png')),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: process.platform === 'darwin',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments:
        app.isPackaged && process.argv.includes('--updated') ? ['--nisyro-updated'] : [],
    },
  });
  mainWindow = window;
  const updateBackground = () => window.setBackgroundColor(backgroundColor());
  nativeTheme.on('updated', updateBackground);
  attachContextMenu(window.webContents);
  window.on('closed', () => {
    nativeTheme.off('updated', updateBackground);
    mainWindow = undefined;
    closeAllTerminals();
  });
  window.on('session-end', () => diagnostics?.crashes.end());
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (tray || smokeTest) window.hide();
    else window.minimize();
  });
  const openLink = (url: string) => {
    if (!modules.some((module) => module.openLink?.(url))) openExternalUrl(url);
  };
  window.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    openLink(url);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('render-process-gone', details.reason, details.exitCode);
    if (quitting || details.reason === 'clean-exit') return;
    window.webContents.reload();
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const wasQuitting = quitting;
    quitting = false;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      buttons: [t('main.discard_and_quit'), t('main.keep_editing')],
      defaultId: 1,
      cancelId: 1,
      title: t('main.unsaved_changes'),
      message: t('main.you_have_unsaved_notes'),
    });
    if (choice === 0) {
      quitting = wasQuitting;
      event.preventDefault();
    }
  });
  const session = window.webContents.session;
  const allowClipboard = (_contents: unknown, permission: string) =>
    permission === 'clipboard-sanitized-write' || permission === 'clipboard-read';
  session.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowClipboard(contents, permission)),
  );
  session.setPermissionCheckHandler(allowClipboard);

  const sendWindowState = () => {
    sendToRenderer(window.webContents, 'window:state', { maximized: window.isMaximized() });
  };
  window.on('maximize', sendWindowState);
  window.on('unmaximize', sendWindowState);

  if (devUrl) {
    if (new URL(devUrl).origin !== 'http://127.0.0.1:5173') {
      throw new Error('Unexpected development server origin');
    }
    await window.loadURL(smokeTest ? `${devUrl}?smoke-test=1` : devUrl);
  } else {
    await window.loadFile(
      join(__dirname, '../renderer/index.html'),
      smokeTest ? { query: { 'smoke-test': '1' } } : undefined,
    );
  }
  window.webContents.setZoomFactor(savedZoom());

  if (!smokeTest) {
    let blocker: number | undefined;
    let timer: NodeJS.Timeout | undefined;
    const updatePower = () => {
      const awake =
        timer &&
        !powerMonitor.isOnBatteryPower() &&
        ([...live.entries()].some(
          ([id, entry]) => entry.run || entry.session.isCompacting || runningTasks(id).length,
        ) ||
          hasUpcomingSchedules());
      if (awake && blocker === undefined)
        blocker = powerSaveBlocker.start('prevent-app-suspension');
      if (!awake && blocker !== undefined) {
        powerSaveBlocker.stop(blocker);
        blocker = undefined;
      }
    };
    const applyDesktop = ({ tray: visible, keepAwake }: ReturnType<typeof desktopPreferences>) => {
      if (visible && !tray) createTray(window);
      if (!visible && tray) {
        tray.destroy();
        tray = undefined;
        trayMenu?.hide();
      }
      clearInterval(timer);
      timer = keepAwake ? setInterval(updatePower, 15000) : undefined;
      updatePower();
    };
    applyDesktop(desktopPreferences());
    desktopEvents.on('change', applyDesktop);
    powerMonitor.on('on-battery', updatePower);
    powerMonitor.on('on-ac', updatePower);
    window.once('closed', () => {
      desktopEvents.off('change', applyDesktop);
      powerMonitor.off('on-battery', updatePower);
      powerMonitor.off('on-ac', updatePower);
      clearInterval(timer);
      if (blocker !== undefined) powerSaveBlocker.stop(blocker);
    });
  }

  if (smokeTest && !terminalSmokeTest) {
    const iconPath = join(app.getAppPath(), 'assets', 'Nisyro.png');
    if (nativeImage.createFromPath(iconPath).isEmpty()) {
      throw new Error(`Application icon failed to load: ${iconPath}`);
    }
    const database = new Database(':memory:');
    try {
      database.exec('CREATE TABLE smoke (value TEXT NOT NULL)');
      database.prepare('INSERT INTO smoke VALUES (?)').run('ok');
      const row = database.prepare('SELECT value FROM smoke').get() as { value: string };
      if (row.value !== 'ok') throw new Error('SQLite smoke check failed');
      await new Promise((resolve) => setTimeout(resolve, 300));
      const rendered = await window.webContents.executeJavaScript(
        i18nT('main.document_queryselector_main_null', {
          value0: JSON.stringify(app.getVersion()),
        }),
      );
      if (!rendered) throw new Error('Renderer or preload smoke check failed');
      const pi = await loadPi();
      if (typeof pi.createAgentSession !== 'function')
        throw new Error('Pi runtime smoke check failed');
      await new Promise<void>((resolve, reject) => {
        const pty = spawnPty(locateBash(), ['--noprofile', '--norc', '-c', 'echo NISYRO_PTY_OK'], {
          cols: 80,
          rows: 24,
          ...(process.platform === 'win32' ? { useConptyDll: true } : {}),
        });
        let output = '';
        pty.onData((data) => {
          output += data;
          if (output.includes('NISYRO_PTY_OK')) resolve();
        });
        pty.onExit(({ exitCode }) => {
          if (exitCode !== 0) reject(new Error(`PTY smoke check failed (${exitCode}): ${output}`));
        });
      });
      console.log(
        'Smoke check passed: SQLite, renderer, preload isolation, Agent runtime (ESM), Bash PTY.',
      );
    } finally {
      database.close();
    }
    app.quit();
  }
}

function showMainWindow(window: BrowserWindow): void {
  if (process.platform === 'darwin') app.show();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function createTray(window: BrowserWindow): void {
  tray?.destroy();
  const icon = nativeImage
    .createFromPath(join(app.getAppPath(), 'assets', 'Nisyro.png'))
    .resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Nisyro');
  tray.on('click', () => showMainWindow(window));
  if (process.platform === 'win32') {
    createTrayMenuWindow();
    tray.on('right-click', showTrayMenu);
    return;
  }
  tray.setContextMenu(buildTrayContextMenu(window));
}

function trayAction(value: TrayAction) {
  return () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    showMainWindow(mainWindow);
    sendToRenderer(mainWindow.webContents, 'window:tray-action', value);
  };
}

function buildMacApplicationMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Nisyro',
      submenu: [
        { role: 'about' },
        { label: t('main.settings'), click: trayAction('open-settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: t('main.file'),
      submenu: [
        { label: t('main.new_chat'), click: trayAction('new-chat') },
        { label: t('main.new_project'), click: trayAction('new-project') },
        { label: t('main.close_window'), click: (_item, window) => window?.close() },
      ],
    },
    { role: 'editMenu', label: t('main.edit') },
    { label: t('main.view'), submenu: [{ role: 'togglefullscreen' }] },
    { role: 'windowMenu', label: t('main.window') },
  ]);
}

function buildTrayContextMenu(window: BrowserWindow): Menu {
  return Menu.buildFromTemplate([
    { label: t('main.open_main_window'), click: () => showMainWindow(window) },
    { type: 'separator' },
    {
      label: t('main.new_chat'),
      click: () => {
        showMainWindow(window);
        sendToRenderer(window.webContents, 'window:tray-action', 'new-chat');
      },
    },
    {
      label: t('main.new_project'),
      click: () => {
        showMainWindow(window);
        sendToRenderer(window.webContents, 'window:tray-action', 'new-project');
      },
    },
    { type: 'separator' },
    { label: t('main.quit'), click: quitApp },
  ]);
}

function createTrayMenuWindow(): BrowserWindow {
  if (trayMenu && !trayMenu.isDestroyed()) return trayMenu;
  const window = new BrowserWindow({
    width: 200,
    height: 200,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.on('blur', () => {
    if (!window.webContents.isDevToolsOpened()) window.hide();
  });
  window.on('hide', () => clearInterval(trayIconWatch));
  window.on('closed', () => {
    clearInterval(trayIconWatch);
    trayMenu = undefined;
  });
  trayMenu = window;
  if (devUrl) void window.loadURL(`${devUrl}/tray-menu.html`);
  else void window.loadFile(join(__dirname, '../renderer/tray-menu.html'));
  return window;
}

function showTrayMenu(): void {
  const cursor = screen.getCursorScreenPoint();
  const window = createTrayMenuWindow();
  const workArea = screen.getDisplayNearestPoint(cursor).workArea;
  const { width, height } = window.getBounds();
  const { x, y } = trayMenuPosition(cursor, workArea, { width, height }, trayMenuInset);
  window.setPosition(x, y);
  window.show();
  window.focus();
  const iconBounds = tray?.getBounds();
  clearInterval(trayIconWatch);
  trayIconWatch = setInterval(() => {
    const current = tray?.getBounds();
    if (
      current?.x !== iconBounds?.x ||
      current?.y !== iconBounds?.y ||
      current?.width !== iconBounds?.width ||
      current?.height !== iconBounds?.height
    )
      window.hide();
  }, trayIconWatchInterval);
}

ipcMain.on('tray-menu:select', (event, action: unknown) => {
  if (!trayMenu || event.sender !== trayMenu.webContents) return;
  if (action !== 'open' && action !== 'new-chat' && action !== 'new-project' && action !== 'quit')
    return;
  trayMenu.hide();
  if (action === 'quit') {
    quitApp();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  showMainWindow(mainWindow);
  if (action !== 'open') sendToRenderer(mainWindow.webContents, 'window:tray-action', action);
});

ipcMain.on('tray-menu:dismiss', (event) => {
  if (trayMenu && event.sender === trayMenu.webContents) trayMenu.hide();
});

ipcMain.on('tray-menu:resize', (event, size: unknown) => {
  if (!trayMenu || event.sender !== trayMenu.webContents) return;
  if (typeof size !== 'object' || size === null) return;
  const { width, height, inset } = size as {
    width?: unknown;
    height?: unknown;
    inset?: unknown;
  };
  if (typeof width !== 'number' || typeof height !== 'number' || typeof inset !== 'number') return;
  if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(inset)) return;
  trayMenuInset = Math.max(0, Math.round(inset));
  trayMenu.setContentSize(Math.ceil(width), Math.ceil(height));
});

initialized
  .then((ready) => (ready ? createWindow() : undefined))
  .catch((error: unknown) => {
    console.error(error);
    diagnostics?.crashes.record({ kind: 'startup-failure', error });
    if (!smokeTest) {
      dialog.showErrorBox(
        t('main.nisyro_couldn_t_start'),
        error instanceof Error ? error.message : String(error),
      );
    }
    diagnostics?.stop();
    app.exit(1);
  });
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
let sessionsClosed = false;
app.on('before-quit', (event) => {
  quitting = true;
  if (!sessionsClosed && hasLiveSessions()) {
    event.preventDefault();
    sessionsClosed = true;
    void shutdownSessions(2000).finally(() => app.quit());
  }
});
app.on('will-quit', () => {
  tray?.destroy();
  for (const stop of stopModules) stop();
  closeRemoteWatch();
  closeHelper();
  closeAllPortTunnels();
  void closeRemoteOpens();
  for (const stop of stopStorage) stop();
  closeDatabase();
  diagnostics?.stop();
});
app.on('activate', () => {
  void createWindow()
    .then(() => {
      if (mainWindow) showMainWindow(mainWindow);
    })
    .catch((error: unknown) => {
      console.error(error);
      diagnostics?.crashes.record({ kind: 'startup-failure', error });
      diagnostics?.stop();
      app.exit(1);
    });
});
