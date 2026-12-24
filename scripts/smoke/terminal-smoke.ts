import { app, type BrowserWindow } from 'electron';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] || '.');
(app as typeof app & { setAppPath: (path: string) => void }).setAppPath(root);
if (root.endsWith('.asar')) {
  Object.defineProperty(app, 'isPackaged', { value: true });
  (process as NodeJS.Process & { resourcesPath: string }).resourcesPath = dirname(root);
}
const profile = mkdtempSync(join(tmpdir(), 'nisyro-terminal-smoke-'));
app.setPath('userData', profile);
app.setPath('documents', profile);
if (process.platform === 'win32') process.env.APPDATA = profile;
process.argv.push('--terminal-smoke-test');

const PROJECT = '终端 ; & 中文';
const mac = process.platform === 'darwin';
type InputModifier = NonNullable<Electron.InputEvent['modifiers']>[number];
const clipboardModifiers: InputModifier[] = mac ? ['meta'] : ['control', 'shift'];

interface TerminalSession {
  id: string;
  buffer: string;
}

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

const escape = String.fromCharCode(27);
const bell = String.fromCharCode(7);
const cursorRows = new RegExp(`${escape}\\[\\d*(;\\d*)?H`, 'g');
const ansiSequences = new RegExp(
  `${escape}\\[[0-?]*[ -/]*[@-~]|${escape}\\][^${bell}]*${bell}|${escape}[=>]`,
  'g',
);
const lines = (buffer: string) =>
  buffer
    .replace(cursorRows, '\n')
    .replace(ansiSequences, '')
    .split(/\r?\n/)
    .map((line) => line.trim());

async function run(window: BrowserWindow) {
  const js = (source: string) => window.webContents.executeJavaScript(source);
  let projectId: string | undefined;
  const sessions = (): Promise<TerminalSession[]> =>
    js(`window.nisyro.bridge.invoke('terminal:list', '${projectId}')`);
  const wait = async (check: () => unknown, label: string) => {
    const until = Date.now() + 15000;
    while (Date.now() < until) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (projectId) console.error((await sessions()).map((item) => lines(item.buffer).slice(-8)));
    throw new Error(`Timed out: ${label}`);
  };
  const waitDom = (source: string, label: string) => wait(() => js(source), label);
  const printed = (id: string, marker: string) =>
    wait(
      async () => lines((await sessions()).find((item) => item.id === id)!.buffer).includes(marker),
      `output ${marker}`,
    );
  const promptAfter = (id: string, marker: string) =>
    wait(async () => {
      const output = lines((await sessions()).find((item) => item.id === id)!.buffer);
      return output.slice(output.lastIndexOf(marker) + 1).some((line) => /[$%>#]$/.test(line));
    }, `prompt after ${marker}`);
  const focus = () => js(`document.querySelector('.xterm-helper-textarea').focus()`);
  const press = async (keyCode: string, modifiers: InputModifier[] = []) => {
    await focus();
    for (const type of ['keyDown', 'keyUp'] as const)
      window.webContents.sendInputEvent({ type, keyCode, modifiers });
  };
  const type = async (text: string) => {
    await focus();
    for (const keyCode of text) window.webContents.sendInputEvent({ type: 'char', keyCode });
  };

  projectId = (
    await js(
      `window.nisyro.bridge.invoke('workspace:create', { parentId: null, name: '${PROJECT}', kind: 'project' })`,
    )
  ).id;
  await new Promise<void>((resolve) => {
    window.webContents.once('did-finish-load', () => resolve());
    window.reload();
  });
  await waitDom(
    `!!document.querySelector('button[aria-label="${PROJECT} 的项目菜单"]')`,
    'project navigation',
  );
  await js(
    `document.querySelector('button[aria-label="${PROJECT} 的项目菜单"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))`,
  );
  await waitDom(
    `[...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent.trim() === '打开项目')`,
    'project menu',
  );
  await js(
    `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === '打开项目').click()`,
  );
  await waitDom(
    `!!document.querySelector('button[aria-label="打开项目终端"]')`,
    'project sidebar terminal button',
  );
  await js(`document.querySelector('button[aria-label="打开项目终端"]').click()`);
  await waitDom(`!!document.querySelector('.xterm-helper-textarea')`, 'Terminal tab and xterm');
  await wait(async () => {
    const items = await sessions();
    return (
      items.length === 1 && /[$%>#]$/.test(lines(items[0]!.buffer).filter(Boolean).at(-1) ?? '')
    );
  }, 'shell prompt');
  const [first] = await sessions();
  assert.ok(first);
  assert.doesNotMatch(first.buffer, /Cannot load PSReadline/i);

  await type('echo NISYRO_EDITX');
  for (const keyCode of ['Left', 'Delete', 'Enter']) await press(keyCode);
  await printed(first.id, 'NISYRO_EDIT');

  await js(
    `window.nisyro.bridge.invoke('terminal:write', { id: '${first.id}', data: 'echo INTERRUPT_READY; sleep 30\\r' })`,
  );
  await printed(first.id, 'INTERRUPT_READY');
  await press('c', ['control']);
  await promptAfter(first.id, 'INTERRUPT_READY');
  await js(
    `window.nisyro.bridge.invoke('terminal:write', { id: '${first.id}', data: 'echo INTERRUPT_OK\\r' })`,
  );
  await printed(first.id, 'INTERRUPT_OK');

  await js(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    readText: async () => 'echo NISYRO_PASTE',
    writeText: async (text) => { window.terminalCopiedText = text; }
  } })`);
  await press('v', clipboardModifiers);
  await press('Enter');
  await printed(first.id, 'NISYRO_PASTE');

  const box = await js(`(() => {
    const span = [...document.querySelectorAll('.xterm-rows span')]
      .filter(span => span.textContent.trim().length > 0)
      .pop();
    const row = span.closest('.xterm-rows > div').getBoundingClientRect();
    const rect = span.getBoundingClientRect();
    return { x1: Math.round(rect.left + 1), x2: Math.round(rect.right - 1), y: Math.round(row.top + row.height / 2) };
  })()`);
  for (const [type, x] of [
    ['mouseDown', box.x1],
    ['mouseMove', box.x2],
    ['mouseUp', box.x2],
  ] as const)
    window.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, x, y: box.y });
  await waitDom(
    `!document.querySelector('button[aria-label="复制终端选区"]').disabled`,
    'drag selection',
  );
  await js(`window.terminalCopiedText = ''`);
  await press('c', clipboardModifiers);
  await waitDom(`window.terminalCopiedText.length > 0`, 'shortcut copies selection');
  await js(`window.terminalCopiedText = ''`);
  for (const type of ['mouseDown', 'mouseUp'] as const)
    window.webContents.sendInputEvent({
      type,
      button: 'right',
      clickCount: 1,
      x: box.x1,
      y: box.y,
    });
  await waitDom(`window.terminalCopiedText.length > 0`, 'right-click copies selection');

  await js(`document.querySelector('button[aria-label="新建终端"]').click()`);
  await wait(async () => (await sessions()).length === 2, 'second session');
  const second = (await sessions()).find((item) => item.id !== first.id);
  assert.ok(second);
  await js(
    `window.nisyro.bridge.invoke('terminal:write', { id: '${second.id}', data: 'echo NISYRO_SECOND; pwd\\r' })`,
  );
  await printed(second.id, 'NISYRO_SECOND');
  await wait(
    async () => (await sessions()).find((item) => item.id === second.id)!.buffer.includes(PROJECT),
    'project cwd',
  );

  await js(`document.querySelector('button[aria-label="在 ${PROJECT} 中新建对话"]').click()`);
  await waitDom(`!!document.querySelector('[role="tab"][data-tab^="chat:"]')`, 'chat tab');
  await js(`document.querySelector('[role="tab"][data-tab^="chat:"]').click()`);
  await waitDom(`!document.querySelector('.xterm')`, 'switch away');
  await js(`document.querySelector('[data-tab="terminal:${projectId}"]').click()`);
  await waitDom(`!!document.querySelector('.xterm-helper-textarea')`, 'remount terminal');
  assert.deepEqual(
    (await sessions()).map((item) => item.id),
    [first.id, second.id],
  );

  await js(`document.querySelector('button[aria-label="关闭终端 2"]').click()`);
  await wait(async () => (await sessions()).length === 1, 'close one session');
  await js(`document.querySelector('[data-tab="terminal:${projectId}"] button').click()`);
  await wait(async () => (await sessions()).length === 0, 'close Terminal tab');
  console.log(
    'Terminal smoke passed: shell prompt, keyboard editing, Control+C, clipboard, project cwd, multi-session, remount, cleanup.',
  );
}
