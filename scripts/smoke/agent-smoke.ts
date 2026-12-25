import { app, type BrowserWindow } from 'electron';
import { join, resolve } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const env = process.env;
for (const key of ['NISYRO_SMOKE_BASE_URL', 'NISYRO_SMOKE_API_KEY', 'NISYRO_SMOKE_MODEL'])
  if (!env[key]) throw new Error(`缺少环境变量 ${key}`);
const root = resolve(process.argv[2] || '.');
(app as typeof app & { setAppPath(path: string): void }).setAppPath(root);
const profile = mkdtempSync(join(tmpdir(), 'nisyro-agent-smoke-'));
app.setPath('userData', mkdtempSync(join(profile, 'data-')));
app.setPath('documents', mkdtempSync(join(profile, 'documents-')));
process.argv.push('--terminal-smoke-test');

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', () => {
    void run(window)
      .then(() => {
        console.log('Agent smoke passed:', profile);
        app.quit();
      })
      .catch((error: unknown) => {
        console.error(error);
        app.exit(1);
      });
  });
});
createRequire(__filename)(join(root, 'out/main/index.cjs'));

async function run(window: BrowserWindow) {
  const js = (source: string) => window.webContents.executeJavaScript(source);
  const call = (expression: string) => js(`(async () => ${expression})()`);
  await call(
    `window.nisyro.bridge.invoke('llm:save', ${JSON.stringify({
      name: 'smoke',
      baseUrl: env.NISYRO_SMOKE_BASE_URL,
      apiKey: env.NISYRO_SMOKE_API_KEY,
      models: [env.NISYRO_SMOKE_MODEL],
    })})`,
  );
  const alpha = await call(
    `window.nisyro.bridge.invoke('workspace:create', { parentId: null, name: 'alpha', kind: 'project' })`,
  );
  const beta = await call(
    `window.nisyro.bridge.invoke('workspace:create', { parentId: null, name: 'beta', kind: 'project' })`,
  );
  const state = await call(`window.nisyro.bridge.invoke('workspace:state')`);
  const dirOf = (id: string) => state.entries.find((entry: { id: string }) => entry.id === id).path;
  const alphaDir = dirOf(alpha.id);
  const betaDir = dirOf(beta.id);
  writeFileSync(join(alphaDir, 'notes.md'), '# 笔记\n\n状态：draft\n');

  const ask = async (sessionId: string, text: string, context: string[] = []) => {
    const chat = await call(
      `window.nisyro.bridge.invoke('agent:ask', ${JSON.stringify({ sessionId, text, attachments: [], comments: [], context })})`,
    );
    const reply = chat.messages.at(-1);
    console.log(
      `[${text.slice(0, 24)}…]`,
      reply.toolResults.map((t: { name: string }) => t.name).join(','),
      '→',
      reply.content.slice(0, 80),
    );
    assert.ok(!reply.interrupted, `回复中断：${reply.content}`);
    return chat;
  };

  const a = await call(
    `window.nisyro.bridge.invoke('agent:create-session', ${JSON.stringify({ projectId: alpha.id, scope: 'chat' })})`,
  );
  assert.equal(a.cwd, alphaDir);
  await ask(
    a.sessionId,
    '请用 edit 把引用文件里的 draft 改成 final，然后在项目里新建 todo.md 写一行 ship it。',
    [join(alphaDir, 'notes.md')],
  );
  assert.match(readFileSync(join(alphaDir, 'notes.md'), 'utf8'), /状态：final/);
  assert.ok(existsSync(join(alphaDir, 'todo.md')), 'todo.md 应在 alpha 项目目录内');
  assert.ok(!existsSync(join(betaDir, 'todo.md')), 'todo.md 不应出现在 beta');

  const b = await call(
    `window.nisyro.bridge.invoke('agent:create-session', ${JSON.stringify({ projectId: beta.id, scope: 'chat' })})`,
  );
  assert.equal(b.cwd, betaDir);
  await ask(b.sessionId, '在当前项目新建 hello.txt，内容是 beta。');
  assert.equal(readFileSync(join(betaDir, 'hello.txt'), 'utf8').trim(), 'beta');
  assert.ok(!existsSync(join(alphaDir, 'hello.txt')));

  const followUp = await ask(a.sessionId, '刚才你在 todo.md 里写了什么？只回答那一行内容。');
  assert.match(followUp.messages.at(-1).content, /ship it/i);
  const reopened = await call(
    `window.nisyro.bridge.invoke('agent:open-session', ${JSON.stringify({ sessionId: a.sessionId })})`,
  );
  assert.equal(reopened.messages.filter((m: { role: string }) => m.role === 'user').length, 2);
  assert.equal(reopened.projectId, alpha.id);
}
