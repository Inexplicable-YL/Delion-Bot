import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  beginChatTool,
  branchChatFiles,
  chatFileHistory,
  chatTurnReverted,
  compareChatFileVersions,
  deleteChatFiles,
  editChatFileHistory,
  endChatTool,
  flushChatFiles,
  hasPendingChatFiles,
  freezeChatTurn,
  listChatFileHistory,
  openChatWindow,
  readChatFileSnapshot,
  readChatFileVersion,
  restoreChatFileVersion,
  revertChatTurn,
  revertChatTurns,
  startChatTurn,
  userChatWrite,
  watchChatFiles,
  type AgentActor,
} from '../../../../src/core/agent/files/chat-files';
import { readTurnFileChange } from '../../../../src/core/agent/files/changes';
import { chatShareDirectory } from '../../../../src/core/agent/session/store';
import { hostPorts } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';

beforeEach(() => {
  provideTestHostPorts({});
});

const pathOf = (sessionId: string, name: string) => join(chatShareDirectory(sessionId), name);
const write = (sessionId: string, name: string, text: string) => {
  mkdirSync(join(pathOf(sessionId, name), '..'), { recursive: true });
  writeFileSync(pathOf(sessionId, name), text);
};
const read = (sessionId: string, name: string) =>
  existsSync(pathOf(sessionId, name)) ? readFileSync(pathOf(sessionId, name), 'utf8') : null;
const agent = (sessionId: string, turnId: string, parentTurnId?: string): AgentActor => ({
  kind: 'agent',
  sessionId,
  turnId,
  ...(parentTurnId && { parentTurnId }),
});
const runCommand = async (owner: string, actor: AgentActor, work: () => void) => {
  const close = await openChatWindow(owner, actor, true);
  work();
  await close();
};
const sources = async (sessionId: string, name: string) => {
  await flushChatFiles();
  return (await chatFileHistory(sessionId, `share/${name}`)).map(({ event: { source } }) =>
    source.kind === 'agent' ? `agent:${source.sessionId}` : source.kind,
  );
};

it('记录工作区更改、保存后的撤销、重命名和移动的来源', async () => {
  const id = randomUUID();
  const history = (name: string) => chatFileHistory(id, `share/${name}`);
  write(id, 'a.md', 'first');
  await history('a.md');
  userChatWrite([pathOf(id, 'a.md')], () => write(id, 'a.md', 'second'));
  await history('a.md');
  userChatWrite([pathOf(id, 'a.md')], () => write(id, 'a.md', 'first'), 'undo-redo');
  await history('a.md');
  const a = pathOf(id, 'a.md');
  const b = pathOf(id, 'b.md');
  const moved = pathOf(id, 'notes/b.md');
  userChatWrite([a, b], () => renameSync(a, b), 'rename');
  await history('b.md');
  mkdirSync(dirname(moved), { recursive: true });
  userChatWrite([b, moved], () => renameSync(b, moved), 'move');
  await history('notes/b.md');
  await flushChatFiles();

  expect((await history('a.md')).map(({ event }) => event.source)).toEqual([
    { kind: 'user', operation: 'workspace' },
    { kind: 'user' },
    { kind: 'user', operation: 'undo-redo' },
    { kind: 'user', operation: 'rename' },
  ]);
  expect((await history('notes/b.md')).map(({ event }) => event.source)).toEqual([
    { kind: 'user', operation: 'move' },
  ]);
}, 15_000);

it('时间线可比较、查看、还原版本，并把删除的记录合并到前一条', async () => {
  const id = randomUUID();
  const history = () => chatFileHistory(id, 'share/a.md');
  const path = 'share/a.md';
  write(id, 'a.md', 'first');
  write(id, 'b.md', 'first');
  await history();
  await flushChatFiles();
  await runCommand(id, agent(id, randomUUID()), () => {
    write(id, 'a.md', 'second');
    write(id, 'b.md', 'second');
  });
  await flushChatFiles();
  const [first, second] = (await history()).map(({ event }) => event.id);
  await editChatFileHistory(id, path, first!, '初稿');
  await expect(editChatFileHistory(id, path, first!, null)).rejects.toThrow();
  await editChatFileHistory(id, path, second!, null);

  const merged = await history();
  expect(merged).toMatchObject([{ event: { id: first }, toEventId: second, name: '初稿' }]);
  expect(await chatFileHistory(id, 'share/b.md')).toHaveLength(2);
  expect(await readChatFileVersion(id, first!, second!, path)).toMatchObject({ after: 'second' });
  expect(await compareChatFileVersions(id, path, first!, second!)).toMatchObject({
    before: 'first',
    after: 'second',
  });
  expect(new TextDecoder().decode((await readChatFileSnapshot(id, path, second!)).bytes!)).toBe(
    'second',
  );

  write(id, 'a.md', 'unsaved-to-timeline');
  expect(await compareChatFileVersions(id, path, second!, null)).toMatchObject({
    before: 'second',
    after: 'unsaved-to-timeline',
  });
  await restoreChatFileVersion(id, path, second!);
  expect(read(id, 'a.md')).toBe('second');
  await expect(history()).resolves.toMatchObject([
    { event: { id: first }, toEventId: second, name: '初稿' },
    { event: { source: { kind: 'user' } } },
    { event: { source: { kind: 'restore' } } },
  ]);
}, 15_000);

it('从共享文件目录之外查找已删除的历史路径，并在原位置重建文件', async () => {
  const id = randomUUID();
  const other = randomUUID();
  const name = 'notes/deleted.md';
  const path = `share/${name}`;
  const privatePath = join(hostPorts().paths.storage(), 'chat-sessions', id);
  mkdirSync(privatePath, { recursive: true });
  writeFileSync(join(privatePath, 'private.txt'), 'private');
  write(id, name, 'stored content');
  write(id, 'keep.txt', 'other content');
  write(other, name, 'another session');
  await chatFileHistory(id, path);
  await chatFileHistory(other, path);
  await flushChatFiles();
  const [saved] = await chatFileHistory(id, path);
  rmSync(pathOf(id, name));
  rmdirSync(dirname(pathOf(id, name)));

  const catalog = () => listChatFileHistory(new Set([id]));
  await expect(catalog()).resolves.toMatchObject([
    { sessionId: id, path: 'share/keep.txt', deleted: false },
    { sessionId: id, path, file: pathOf(id, name), deleted: true },
  ]);
  const combined = await listChatFileHistory(new Set([id, other]));
  expect(combined.filter((entry) => entry.path === path)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sessionId: id, file: pathOf(id, name), deleted: true }),
      expect.objectContaining({ sessionId: other, file: pathOf(other, name), deleted: false }),
    ]),
  );
  await restoreChatFileVersion(id, path, saved!.toEventId);
  expect(read(id, name)).toBe('stored content');
  expect(read(other, name)).toBe('another session');
  expect(await catalog()).toContainEqual(expect.objectContaining({ path, deleted: false }));
}, 15_000);

it('同归属的连续改动在 15 秒滑动窗口内合并，最多等 30 秒', async () => {
  const onCommit = vi.fn();
  const unwatch = watchChatFiles(() => false, onCommit);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const id = randomUUID();
  const history = () => chatFileHistory(id, 'share/a.md');
  const save = (text: string) => userChatWrite([pathOf(id, 'a.md')], () => write(id, 'a.md', text));
  try {
    await history();
    save('first');
    expect(await history()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(14_000);
    save('second');
    expect(await history()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(14_000);
    save('third');
    expect(await history()).toHaveLength(0);
    expect(onCommit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    const snapshots = await history();
    expect(snapshots).toHaveLength(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    const [merged] = snapshots;
    expect(
      await readChatFileVersion(id, merged!.event.id, merged!.event.id, 'share/a.md'),
    ).toMatchObject({ status: 'added', after: 'third' });

    save('fourth');
    expect(await history()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(await history()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await history()).toHaveLength(2);
    expect(onCommit).toHaveBeenCalledTimes(2);
  } finally {
    unwatch();
    await flushChatFiles();
    vi.useRealTimers();
  }
});

it('Agent 运行期间交错的用户改动与 Agent 改动各自归属', async () => {
  const id = randomUUID();
  const turnId = randomUUID();
  await startChatTurn(id, turnId);
  const actor = agent(id, turnId);
  await beginChatTool(id, actor, {
    toolName: 'write',
    toolCallId: 'w1',
    input: { path: join(chatShareDirectory(id), 'report.md') },
  });
  write(id, 'report.md', 'agent draft');
  userChatWrite([pathOf(id, 'notes.md')], () => write(id, 'notes.md', 'user note'));
  await endChatTool(id, 'w1');
  await new Promise((resolve) => setTimeout(resolve, 0));
  userChatWrite([pathOf(id, 'report.md')], () => write(id, 'report.md', 'user fix'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await runCommand(id, actor, () => write(id, 'report.md', 'agent final'));

  expect(await sources(id, 'notes.md')).toEqual(['user']);
  expect(await sources(id, 'report.md')).toEqual([`agent:${id}`, 'user', `agent:${id}`]);
});

it('子 Agent 的改动记在子会话名下，并随主轮次一起撤销', async () => {
  const id = randomUUID();
  const child = randomUUID();
  const turnId = randomUUID();
  write(id, 'kept.md', 'v1');
  await startChatTurn(id, turnId);
  await runCommand(id, agent(child, randomUUID(), turnId), () => write(id, 'kept.md', 'child'));
  write(id, 'other.md', 'user');

  await freezeChatTurn(id, id, turnId, new Date().toISOString(), 'completed');
  expect(
    await readTurnFileChange(id, turnId, join(chatShareDirectory(id), 'kept.md')),
  ).toMatchObject({
    before: 'v1',
    after: 'child',
  });
  expect(await chatFileHistory(id, 'share/kept.md')).toHaveLength(2);
  expect(await sources(id, 'kept.md')).toEqual(['user', `agent:${child}`]);
  await revertChatTurns(id, [turnId]);
  expect(read(id, 'kept.md')).toBe('v1');
  expect(read(id, 'other.md')).toBe('user');
});

it('重试只撤销模型改动，保留用户之后对同一文件的修改', async () => {
  const id = randomUUID();
  write(id, 'kept.md', 'v1');
  write(id, 'edited.md', 'v1');
  write(id, 'removed.md', 'v1');
  const turnId = randomUUID();
  await startChatTurn(id, turnId);
  await runCommand(id, agent(id, turnId), () => {
    write(id, 'kept.md', 'model');
    write(id, 'edited.md', 'model');
    write(id, 'created.md', 'model');
    rmSync(pathOf(id, 'removed.md'));
  });
  write(id, 'edited.md', 'user');

  await revertChatTurns(id, [turnId]);

  expect(read(id, 'kept.md')).toBe('v1');
  expect(read(id, 'edited.md')).toBe('user');
  expect(read(id, 'created.md')).toBeNull();
  expect(read(id, 'removed.md')).toBe('v1');
  expect(await sources(id, 'edited.md')).toEqual(['user', `agent:${id}`, 'user']);
});

it('撤销单轮改动时恢复改动前的共享文件，并记为已撤销', async () => {
  const id = randomUUID();
  const turnId = randomUUID();
  write(id, 'kept.md', 'v1');
  write(id, 'removed.md', 'v1');
  await startChatTurn(id, turnId);
  await runCommand(id, agent(id, turnId), () => {
    write(id, 'kept.md', 'model');
    write(id, 'created.md', 'model');
    rmSync(pathOf(id, 'removed.md'));
  });

  expect(await chatTurnReverted(id, turnId)).toBe(false);
  await revertChatTurn(id, turnId);

  expect([read(id, 'kept.md'), read(id, 'created.md'), read(id, 'removed.md')]).toEqual([
    'v1',
    null,
    'v1',
  ]);
  expect(await chatTurnReverted(id, turnId)).toBe(true);
  await expect(revertChatTurn(id, turnId)).rejects.toThrow('已撤销');
});

it('本轮之后文件又被修改时拒绝撤销，不改动任何文件', async () => {
  const id = randomUUID();
  const turnId = randomUUID();
  await startChatTurn(id, turnId);
  await runCommand(id, agent(id, turnId), () => {
    write(id, 'kept.md', 'model');
    write(id, 'edited.md', 'model');
  });
  write(id, 'edited.md', 'user');

  await expect(revertChatTurn(id, turnId)).rejects.toThrow('1 个文件');
  expect([read(id, 'kept.md'), read(id, 'edited.md')]).toEqual(['model', 'user']);
  expect(await chatTurnReverted(id, turnId)).toBe(false);
});

it('分支拷贝下一轮开始前的文件状态，并能在新会话撤销继承的轮次', async () => {
  const source = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  await startChatTurn(source, first);
  await runCommand(source, agent(source, first), () => write(source, 'notes/a.md', 'first'));
  write(source, 'notes/a.md', 'user');
  await startChatTurn(source, second);
  await runCommand(source, agent(source, second), () => write(source, 'notes/a.md', 'second'));

  const target = randomUUID();
  await branchChatFiles(source, target, 'entry', [second]);
  expect(read(target, 'notes/a.md')).toBe('user');

  const latest = randomUUID();
  await branchChatFiles(source, latest, 'entry', []);
  await deleteChatFiles(source);
  expect(read(latest, 'notes/a.md')).toBe('second');
  const [firstVersion] = await chatFileHistory(latest, 'share/notes/a.md');
  const snapshot = await readChatFileSnapshot(latest, 'share/notes/a.md', firstVersion!.event.id);
  expect(Buffer.from(snapshot.bytes!).toString('utf8')).toBe('first');
  write(latest, 'notes/a.md', 'first');
  await revertChatTurns(latest, [first]);
  expect(read(latest, 'notes/a.md')).toBeNull();
});

it('重启后从版本库读回归属与历史，大文件只记录元数据', async () => {
  const id = randomUUID();
  const turnId = randomUUID();
  write(id, 'kept.md', 'v1');
  write(id, 'other.md', 'v1');
  await startChatTurn(id, turnId);
  await runCommand(id, agent(id, turnId), () => {
    write(id, 'kept.md', 'model');
    write(id, 'large.bin', 'x'.repeat(5 * 1024 * 1024 + 1));
  });

  await flushChatFiles();
  const ports = hostPorts();
  vi.resetModules();
  (await import('../../../../src/core/ports')).provideHostPorts(ports);
  const restarted = await import('../../../../src/core/agent/files/chat-files');
  const [original] = await restarted.chatFileHistory(id, 'share/kept.md');
  const [other] = await restarted.chatFileHistory(id, 'share/other.md');
  expect(original!.event.id).toBe(other!.event.id);
  expect(await restarted.readChatFileSnapshot(id, 'share/other.md', other!.event.id)).toEqual({
    bytes: new Uint8Array(Buffer.from('v1')),
    exists: true,
  });
  const history = await restarted.chatFileHistory(id, 'share/large.bin');
  expect(history.map(({ event }) => event.source.kind)).toEqual(['agent']);
  expect(history[0]!.change.after?.stored).toBe(false);
  const target = randomUUID();
  await restarted.branchChatFiles(id, target, 'entry', [turnId]);
  expect(read(target, 'kept.md')).toBe('v1');
  await restarted.revertChatTurns(id, [turnId]);
  expect(read(id, 'kept.md')).toBe('v1');
  expect(read(id, 'large.bin')).toBeNull();
});

it('一批写入失败时保留版本和归属，恢复写入后可撤销', async () => {
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => reported.mockRestore());
  const id = randomUUID();
  const turnId = randomUUID();
  write(id, 'a.md', 'v1');
  await chatFileHistory(id, 'share/a.md');
  await flushChatFiles();
  const pendingEntries = join(
    hostPorts().paths.userData(),
    'chat-local-history',
    id,
    'events.json.tmp',
  );
  mkdirSync(pendingEntries);
  await startChatTurn(id, turnId);
  await runCommand(id, agent(id, turnId), () => write(id, 'a.md', 'model'));
  expect(await sources(id, 'a.md')).toEqual(['user']);
  expect(hasPendingChatFiles()).toBe(true);
  await vi.waitFor(() =>
    expect(reported).toHaveBeenCalledWith(
      '保存聊天文件版本失败',
      expect.objectContaining({ code: 'EISDIR' }),
    ),
  );
  rmdirSync(pendingEntries);

  expect(await sources(id, 'a.md')).toEqual(['user', `agent:${id}`]);
  await revertChatTurns(id, [turnId]);
  expect(read(id, 'a.md')).toBe('v1');
});

it('退出保存会等待已排队的用户修改', async () => {
  const id = randomUUID();
  await chatFileHistory(id, 'share/a.md');
  userChatWrite([pathOf(id, 'a.md')], () => write(id, 'a.md', 'last save'));

  expect(hasPendingChatFiles()).toBe(true);
  await flushChatFiles();
  const [saved] = await chatFileHistory(id, 'share/a.md');
  expect(saved?.event.source).toEqual({ kind: 'user' });
  const snapshot = await readChatFileSnapshot(id, 'share/a.md', saved!.event.id);
  expect(new TextDecoder().decode(snapshot.bytes!)).toBe('last save');
});
