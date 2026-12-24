import { app, BrowserWindow, dialog, Menu, type NativeImage } from 'electron';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] || '.');
(app as typeof app & { setAppPath: (path: string) => void }).setAppPath(root);
const packaged = root.endsWith('.asar');
if (packaged) {
  Object.defineProperty(app, 'isPackaged', { value: true });
  (process as NodeJS.Process & { resourcesPath: string }).resourcesPath = dirname(root);
}
const profile = mkdtempSync(join(tmpdir(), 'nisyro-desktop-smoke-'));
for (const name of ['userData', 'documents', 'home']) app.setPath(name, profile);
process.argv.push('--terminal-smoke-test');
app.setLoginItemSettings = () => {
  throw new Error('Smoke must not register login items');
};
let declined = 0;
let dockIcon: NativeImage | undefined;
const dock = app.dock;
if (process.platform === 'darwin' && dock) {
  const setIcon = dock.setIcon.bind(dock);
  dock.setIcon = (icon) => {
    if (typeof icon !== 'string') dockIcon = icon;
    setIcon(icon);
  };
}
dialog.showMessageBoxSync = () => {
  declined++;
  return 1;
};

app.once('browser-window-created', (_event, window) => {
  window.webContents.setBackgroundThrottling(false);
  window.webContents.once('did-finish-load', () => {
    void run(window)
      .then(() => app.quit())
      .catch((error: unknown) => {
        console.error(error);
        app.exit(1);
      });
  });
});
createRequire(__filename)(join(root, 'out/main/index.cjs'));

interface TitlebarButton {
  label: string | null;
  rect: { left: number; top: number; bottom: number; right: number };
  drag: string;
}

interface TitlebarLayout {
  overlay: { x: number; height: number };
  visible: boolean;
  header: { top: number; height: number; bottom: number; right: number };
  paddingLeft: string;
  drag: string;
  buttons: TitlebarButton[];
}

async function run(window: BrowserWindow) {
  const js = (source: string) =>
    window.webContents.executeJavaScript(source).catch((error: unknown) => {
      console.error('Failed desktop fixture:', source);
      throw error;
    });
  const wait = async (predicate: () => unknown, label: string) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
  };
  await wait(() => js("!!document.querySelector('main')"), 'app mounted');
  assert.equal(await js('window.nisyro.platform'), process.platform);
  const composer =
    '!!document.querySelector(\'[aria-label="对话"] [data-slot="prompt-input-toolbar"]\')';
  await wait(() => js(composer), 'chat composer mounted');
  const chat = await js("window.nisyro.bridge.invoke('agent:create-session', { projectId: null })");
  assert.ok(chat);
  const sessionId = JSON.stringify(chat.sessionId);
  const requestFullAccess = () =>
    js(
      `void window.nisyro.bridge.invoke('agent:set-permission-mode', { sessionId: ${sessionId}, mode: 'full' })`,
    );
  const mode = () =>
    js(
      `window.nisyro.bridge.invoke('agent:open-session', { sessionId: ${sessionId} }).then(chat => chat.permissionMode)`,
    );
  const modal = "document.querySelector('[role=alertdialog]')";
  const clickModalButton = (label: string) =>
    js(
      `[...${modal}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );
  await requestFullAccess();
  await wait(() => js(`!!${modal}`), 'full access confirmation in workspace');
  assert.equal(await mode(), 'auto-approval');
  await clickModalButton('取消');
  await wait(() => js(`!${modal}`), 'full access confirmation declined');
  assert.equal(await mode(), 'auto-approval');
  await requestFullAccess();
  await wait(() => js(`!!${modal}`), 'full access confirmation reopened');
  assert.equal(
    await js(
      `[...${modal}.querySelectorAll('button')].find(button => button.textContent.trim() === '启用完全访问').disabled`,
    ),
    true,
  );
  await js(`${modal}.querySelector('input[type=checkbox]').click()`);
  await clickModalButton('启用完全访问');
  await wait(async () => (await mode()) === 'full', 'full access enabled after confirmation');
  await js(
    `window.nisyro.bridge.invoke('agent:set-permission-mode', { sessionId: ${sessionId}, mode: 'approval' })`,
  );
  window.webContents.send('chat:permissionRequestsChanged', {
    sessionId: chat.sessionId,
    requests: [
      {
        id: randomUUID(),
        kind: 'operation',
        title: '联网搜索',
        fields: [{ label: '搜索词', value: 'Nisyro' }],
      },
    ],
  });
  await wait(
    () =>
      js(
        `!!document.querySelector('section[aria-label="权限审批"]') && !(${composer}) && !${modal}`,
      ),
    'operation approval replaces the composer',
  );
  window.webContents.send('chat:permissionRequestsChanged', {
    sessionId: chat.sessionId,
    requests: [],
  });
  await wait(() => js(composer), 'composer returns after approval clears');
  if (process.platform === 'darwin') {
    assert.ok(dockIcon);
    assert.ok(!dockIcon.isEmpty(), 'Dock icon must use generated macOS assets');
    assert.deepEqual(
      dockIcon.getSize(),
      { width: 1024, height: 1024 },
      'Dock icon must use generated macOS assets',
    );
    const bounds = window.getBounds();
    const zoom = window.webContents.getZoomFactor();
    const fontSize = await js('document.documentElement.style.fontSize');
    try {
      for (const width of [1100, 600]) {
        window.setSize(width, bounds.height);
        for (const [factor, font] of [
          [0.9, 12],
          [1, 16],
          [1.5, 20],
        ] as const) {
          window.webContents.setZoomFactor(factor);
          await js(`document.documentElement.style.fontSize = '${font}px'`);
          await wait(
            () => js(`Math.abs(innerWidth * ${factor} - ${width}) < 2`),
            'titlebar zoom and resize',
          );
          let layout: TitlebarLayout | undefined;
          await wait(async () => {
            const current: TitlebarLayout = await js(`(() => {
            const header = document.querySelector('header');
            return {
              overlay: navigator.windowControlsOverlay.getTitlebarAreaRect().toJSON(),
              visible: navigator.windowControlsOverlay.visible,
              header: header.getBoundingClientRect().toJSON(),
              paddingLeft: getComputedStyle(header).paddingLeft,
              drag: getComputedStyle(header).getPropertyValue('-webkit-app-region'),
              buttons: [...header.querySelectorAll('button')].map(button => ({
                label: button.getAttribute('aria-label'),
                rect: button.getBoundingClientRect().toJSON(),
                drag: getComputedStyle(button).getPropertyValue('-webkit-app-region'),
              })),
            };
            })()`);
            layout = current;
            return (
              Math.abs(parseFloat(current.paddingLeft) - current.overlay.x) < 1 &&
              Math.abs(current.header.height - current.overlay.height) < 1
            );
          }, 'titlebar overlay and CSS geometry').catch((error: unknown) => {
            console.error('Titlebar geometry did not settle:', { width, factor, font, layout });
            throw error;
          });
          assert.ok(layout);
          assert.equal(layout.visible, true);
          assert.ok(layout.overlay.x > 0 && layout.overlay.height > 0);
          assert.equal(layout.header.top, 0);
          assert.ok(Math.abs(layout.header.height - layout.overlay.height) < 1);
          assert.equal(layout.drag, 'drag');
          for (const { rect, drag } of layout.buttons) {
            assert.ok(
              rect.left >= layout.overlay.x - 1,
              `导航覆盖原生窗口按钮: ${JSON.stringify({ width, factor, font, layout })}`,
            );
            assert.ok(
              rect.top >= -1 && rect.bottom <= layout.header.bottom + 1,
              `导航超出标题栏: ${JSON.stringify({ width, factor, font, layout, button: { rect, drag } })}`,
            );
            assert.ok(rect.right <= layout.header.right + 1, '导航超出窗口');
            assert.equal(drag, 'no-drag');
          }
        }
      }
    } finally {
      window.setBounds(bounds);
      window.webContents.setZoomFactor(zoom);
      await js(`document.documentElement.style.fontSize = ${JSON.stringify(fontSize)}`);
    }
  }
  if (process.platform === 'darwin') {
    const update = await js("window.nisyro.bridge.invoke('update:state')");
    assert.equal(update.phase, packaged ? 'unsupported' : 'idle');
    if (!packaged) {
      const checked = await js("window.nisyro.bridge.invoke('update:check')");
      assert.equal(checked.phase, 'unsupported');
      assert.equal(checked.reason, 'not-packaged');
      assert.deepEqual(await js("window.nisyro.bridge.invoke('update:state')"), checked);
    }
    const workspace = await js("window.nisyro.bridge.invoke('workspace:state')");
    console.log(
      '[EXPECTED] macOS PPTX export must reject the request. Electron will log the IPC error; the assertion below checks it.',
    );
    const exportError = await js(
      "window.nisyro.bridge.invoke('document:exportOfficePdf', { type: 'workspace', id: '00000000-0000-4000-8000-000000000001' }).then(() => '', error => error.message)",
    );
    assert.match(exportError, /当前平台暂不支持 PPTX 转 PDF/);
    assert.deepEqual(await js("window.nisyro.bridge.invoke('workspace:state')"), workspace);
    console.log('[PASS] macOS PPTX export rejected as expected; workspace unchanged.');
    assert.equal(
      await js('document.querySelector(\'header button[aria-label="关闭"]\') === null'),
      true,
    );
    const menu = Menu.getApplicationMenu();
    assert.ok(menu);
    const items = menu.items.flatMap((item) => item.submenu?.items ?? []);
    assert.ok(items.some((item) => item.role === 'quit'));
    assert.ok(items.some((item) => item.role === 'copy'));
    assert.ok(items.some((item) => item.role === 'paste'));
    const close = items.find((item) => item.label === '关闭窗口');
    assert.ok(close);
    assert.ok(!close.accelerator);
    window.show();
    close.click(close, undefined, {} as Electron.KeyboardEvent);
    assert.equal(window.isVisible(), true);
    const popup = new BrowserWindow({
      parent: window,
      modal: true,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    await popup.loadURL('data:text/html,<title>Login window fixture</title>');
    popup.show();
    close.click(close, popup, {} as Electron.KeyboardEvent);
    await wait(() => popup.isDestroyed(), 'menu closes focused auxiliary window');
    assert.equal(window.isDestroyed(), false);
    assert.equal(window.isVisible(), true);
    close.click(close, window, {} as Electron.KeyboardEvent);
    assert.equal(window.isDestroyed(), false);
    assert.equal(window.isVisible(), false);
    const settings = items.find((item) => item.label === '设置…');
    assert.ok(settings);
    settings.click(settings, window, {} as Electron.KeyboardEvent);
    await wait(() => js("!!document.querySelector('[data-setting-id]')"), 'native settings action');
  } else assert.equal(Menu.getApplicationMenu(), null);

  const project = await js(
    "window.nisyro.bridge.invoke('workspace:create', { parentId: null, name: '生命周期测试', kind: 'project' })",
  );
  const id = randomUUID();
  await js(
    `window.nisyro.bridge.invoke('terminal:create', { projectId: '${project.id}', id: '${id}' })`,
  );
  const checkRuntime = async (marker: string) => {
    await js(
      `window.nisyro.bridge.invoke('terminal:write', { id: '${id}', data: ${JSON.stringify(`echo ${marker}\r`)} })`,
    );
    await wait(
      () =>
        js(
          `window.nisyro.bridge.invoke('terminal:list', '${project.id}').then(items => items.some(item => item.id === '${id}' && item.buffer.includes('${marker}\\r\\n') && item.exitCode === null))`,
        ),
      'live PTY',
    );
  };
  await checkRuntime('BEFORE_CLOSE');
  window.show();
  window.close();
  assert.equal(window.isDestroyed(), false);
  assert.equal(window.isVisible(), false);
  app.emit('activate', {}, false);
  await wait(() => window.isVisible(), 'Dock activation restores window');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await checkRuntime('AFTER_REOPEN');

  await js('window.onbeforeunload = () => false; void 0');
  app.quit();
  await wait(() => declined === 1, 'cancel unsaved-note exit');
  await checkRuntime('AFTER_CANCEL');
  window.close();
  assert.equal(window.isVisible(), false);
  app.emit('activate', {}, false);
  await wait(() => window.isVisible(), 'reopen after cancelled exit');
  await js('window.onbeforeunload = null; void 0');

  console.log(
    'Desktop smoke passed: Mac titlebar safe area/zoom/font sizing, platform preload/menu, unsupported Mac conversion guard, focused-window close, close/reopen, cancelled note exit preserves live PTY; no login registration.',
  );
}
