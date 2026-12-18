import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import {
  findSessionCommand,
  permissionModeSchema,
  sessionPermissionLabels,
  type MainSessionCommand,
  type SessionCommandArgument,
  type WorkspaceChat,
} from '../../protocol/agent';
import { hostPorts } from '../../ports';
import * as changes from '../files/changes';
import { branchChatFiles, deleteChatFiles } from '../files/chat-files';
import { rebaseChatText } from '../files/chat-paths';
import { forkSessionFile, loadPi, resolveModel } from '../pi';
import { usableLlmProviders } from '../model/providers';
import { commandOutputDirectory } from '../sandbox/command-output';
import { closeSidechat, sidechatBusy } from './sidechat';
import { disposeSessionTasks, stopSessionTasks, taskOutputDirectory } from '../tasks/tasks';
import { deleteSessionTaskFiles, listStoredTasks } from '../tasks/task-history';
import { compactionWindow } from '../context/compaction';
import { live, sessionBranch, type Live } from './live';
import { changeGoal } from '../goal/goal';
import { cancelFullAccessRequest, setSessionPermissionMode } from './permissions';
import { COMPACTION_DETAILS, entryTurnId, publish, snapshot } from './projection';
import { reviewPrompt } from '../prompt/review-prompt';
import {
  askSession,
  disposeLive,
  ensureLive,
  resumeGoal,
  sessionOpening,
  stopArchivedRun,
} from './run';
import {
  adoptSessionFile,
  applyDefaultPermission,
  archiveProject,
  childSessionIds,
  emptySessionId,
  insertSession,
  localCommandReplies,
  compactionModel,
  storeCompactionModel,
  modelAutoCompaction,
  modelChoice,
  preloadPi,
  readPermissionMode,
  readySelection,
  removeSession,
  row,
  sessionCwd,
  sessionPreferences,
  writePermissionMode,
  storeModel,
  storeProject,
  storeModelAutoCompaction,
  storeLocalCommandReply,
  storeTitle,
  storeVisibility,
} from './store';

export { setSessionPermissionMode } from './permissions';

function idleSessionIds(id: string) {
  const ids = [id, ...childSessionIds(id)];
  if (
    sidechatBusy(id) ||
    ids.some((sessionId) => {
      const entry = live.get(sessionId);
      return sessionOpening(sessionId) || entry?.run || entry?.session.isCompacting;
    })
  )
    throw new Error('请等待当前回答完成');
  return ids;
}

function closeSessionExecution(id: string) {
  const ids = idleSessionIds(id);
  cancelFullAccessRequest(id);
  void closeSidechat(id);
  for (const sessionId of ids) {
    stopSessionTasks(sessionId);
    const entry = live.get(sessionId);
    if (entry) disposeLive(sessionId, entry);
  }
}

export async function newSession(projectId: string | null): Promise<WorkspaceChat> {
  if (projectId !== null) sessionCwd(projectId, null);
  let empty = emptySessionId(projectId);
  if (empty && !live.get(empty) && existsSync(row(empty).file)) {
    await preloadPi();
    empty = emptySessionId(projectId);
  }
  if (empty && !live.get(empty)?.run) {
    if (!live.has(empty)) applyDefaultPermission(empty);
    return snapshot(empty);
  }
  return snapshot(insertSession(projectId));
}

export async function forkSession(id: string, entryId: string): Promise<WorkspaceChat> {
  const meta = row(id);
  if (!meta.file || !existsSync(meta.file)) throw new Error('会话还没有可分支的记录');
  const file = await forkSessionFile(meta.file, sessionCwd(meta.project_id, meta.cwd), entryId);
  const forked = adoptSessionFile(meta, file, '分支：');
  writePermissionMode(forked, readPermissionMode(id));
  if (meta.project_id === null) {
    const { branch } = sessionBranch(id);
    const end = branch.findIndex((item) => item.id === entryId) + 1;
    const turns = branch.map(entryTurnId);
    const inherited = turns.slice(0, end).filter((turn) => turn !== undefined);
    const later = end
      ? turns
          .slice(end)
          .filter((turn): turn is string => turn !== undefined && !inherited.includes(turn))
      : [];
    try {
      await branchChatFiles(id, forked, entryId, [...new Set(later)]);
      const rebase = (value: unknown): unknown => {
        if (typeof value === 'string') return rebaseChatText(value, id, forked);
        if (Array.isArray(value)) return value.map(rebase);
        if (value === null || typeof value !== 'object') return value;
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, rebase(child)]),
        );
      };
      const records = (await readFile(file, 'utf8')).trimEnd().split('\n');
      const content =
        records.map((record) => JSON.stringify(rebase(JSON.parse(record)))).join('\n') + '\n';
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, content);
        await rename(temporary, file);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    } catch (error) {
      await deleteSession(forked);
      throw error;
    }
  }
  return snapshot(forked);
}

export async function sessionExportBranch(id: string) {
  const { file } = row(id);
  if (!file || !existsSync(file)) throw new Error('这个会话还没有可导出的记录');
  const pi = await loadPi();
  const entry = live.get(id);
  if (entry?.run || entry?.session.isCompacting) throw new Error('请等待当前回答或压缩完成');
  return (entry?.session.sessionManager ?? pi.SessionManager.open(file)).getBranch();
}

export function openSession(id: string): WorkspaceChat {
  row(id);
  return snapshot(id);
}

export function updateSessionVisibility(
  id: string,
  patch: { archived?: boolean; pinned?: boolean },
) {
  row(id);
  storeVisibility(id, patch);
  if (patch.archived) {
    for (const sessionId of [id, ...childSessionIds(id)]) stopArchivedSession(sessionId);
  }
}

function stopArchivedSession(id: string) {
  cancelFullAccessRequest(id);
  stopSessionTasks(id);
  stopArchivedRun(id);
  void closeSidechat(id);
}

export function moveSession(id: string, projectId: string | null) {
  const meta = row(id);
  if (meta.project_id === projectId) return;
  if (projectId !== null) sessionCwd(projectId, null);
  if (meta.parent_id) throw new Error('请移动主会话');
  closeSessionExecution(id);
  storeProject(id, projectId);
  publish(id);
}

export function archiveProjectSessions(projectId: string | null): string[] {
  const ids = archiveProject(projectId);
  for (const id of ids) stopArchivedSession(id);
  return ids;
}

export async function deleteSession(id: string) {
  cancelFullAccessRequest(id);
  await closeSidechat(id);
  await disposeSessionTasks(id);
  const entry = live.get(id);
  if (entry) {
    const done = entry.run?.done;
    if (entry.run) entry.run.cancelled = true;
    await entry.session.abort();
    await done;
    disposeLive(id, entry);
  }
  for (const child of childSessionIds(id)) await deleteSession(child);
  const { file } = row(id);
  deleteSessionTaskFiles(id);
  removeSession(id);
  await changes.deleteTurnChanges(id);
  await deleteChatFiles(id);
  await rm(commandOutputDirectory(id), { recursive: true, force: true });
  await rm(taskOutputDirectory(id), { recursive: true, force: true });
  if (file && existsSync(file)) await hostPorts().desktop.trash(file);
}

function compactionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Nothing to compact/i.test(message)) return '对话还太短，没有可压缩的内容';
  if (/Already compacted/i.test(message)) return '刚压缩过，还没有新的内容可压缩';
  return `压缩失败：${message}`;
}

const tokenUnits = { k: 3, m: 6, b: 9 };

function formatTokenCount(tokens: number): string {
  for (const [unit, exponent] of Object.entries(tokenUnits).reverse()) {
    const scale = 10 ** exponent;
    if (tokens >= scale) return `${tokens / scale}${unit}`;
  }
  return String(tokens);
}

async function modelAutoCompactionReply(id: string, args: string): Promise<string> {
  if (/^model(?:\s|$)/i.test(args)) {
    const { provider } = readySelection(row(id)).selection;
    const choice = args.slice(5).trim();
    if (choice && choice !== 'auto' && !provider.models.includes(choice))
      return '请选择当前服务商已启用的模型。';
    if (choice) storeCompactionModel(provider.id, choice === 'auto' ? null : choice);
    return '当前服务商的压缩模型：' + (compactionModel(provider.id) ?? '跟随会话');
  }
  const reset = args.toLowerCase() === 'auto';
  let tokens: number | undefined;
  if (args && !reset) {
    const match = /^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([kmb])?$/i.exec(args);
    if (match) {
      const [, whole, fraction, unit] = match;
      const amount = whole!.replaceAll(',', '') + (fraction ?? '');
      const exponent = unit
        ? tokenUnits[unit.toLowerCase() as keyof typeof tokenUnits]
        : Number(amount) < 1_000
          ? 3
          : 0;
      if (!fraction || unit) tokens = Number(`${amount}e${exponent}`);
    }
    if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 1_000)
      return `无法解析“${args}”。请输入“默认”，或至少 1k tokens（例如 8k、200000，或简写为 200）。`;
  }
  const { selection } = readySelection(row(id));
  const { model } = await resolveModel(selection);
  const providerId = selection.provider.id;
  const modelId = selection.model;
  const defaultWindow = compactionWindow(model);
  const capped = (window: number) =>
    window > defaultWindow ? `（预留输出后上限为 ${formatTokenCount(defaultWindow)}）` : '';
  if (reset) {
    storeModelAutoCompaction(providerId, modelId, null);
    return `${model.name} 的自动压缩窗口已恢复默认：${formatTokenCount(defaultWindow)} tokens。`;
  }
  if (tokens !== undefined) {
    storeModelAutoCompaction(providerId, modelId, tokens);
    return `${model.name} 的自动压缩窗口已设置为 ${formatTokenCount(tokens)} tokens${capped(tokens)}。`;
  }
  const setting = modelAutoCompaction(providerId, modelId);
  const window = setting ?? defaultWindow;
  return `${model.name} 的自动压缩窗口：${formatTokenCount(window)} tokens（${setting === undefined ? '默认' : '来自设置'}）${capped(window)}\n\n当上下文接近该窗口大小（上限已为输出预留空间）时，自动压缩会对对话进行总结。`;
}

async function permissionReply(id: string, args: string) {
  const options = Object.values(sessionPermissionLabels);
  if (!args) {
    return `当前权限：${sessionPermissionLabels[readPermissionMode(id)]}。

可选：${options.join('、')}。`;
  }
  const requested = permissionModeSchema.safeParse(args);
  if (!requested.success) throw new Error(`用法：/权限 [${options.join('|')}]`);
  await setSessionPermissionMode(id, requested.data);
  const current = readPermissionMode(id);
  return current === requested.data
    ? `已切换为${sessionPermissionLabels[current]}。`
    : `未切换，当前仍为${sessionPermissionLabels[current]}。`;
}

export async function runLocalSessionCommand(
  id: string,
  name: Exclude<MainSessionCommand, 'goal'> | 'autocompact' | 'permission' | 'review',
  args: string,
) {
  if (row(id).parent_id) throw new Error('子 Agent 的会话只读');
  const entry = live.get(id);
  if (entry?.run || entry?.session.isCompacting) throw new Error('请等待当前运行结束');
  const sentAt = Date.now();
  const command = findSessionCommand(name);
  const label = command?.label ?? (name === 'permission' ? '权限' : '重载');
  const argument: SessionCommandArgument | undefined =
    command && 'argument' in command ? command.argument : undefined;
  const choices =
    name === 'permission'
      ? Object.entries(sessionPermissionLabels).map(([value, label]) => ({ value, label }))
      : argument?.choices;
  const displayedArgs = choices?.find(({ value }) => value === args)?.label ?? args;
  const input = displayedArgs ? `/${label} ${displayedArgs}` : `/${label}`;
  let reply: string;
  try {
    if (name === 'autocompact') {
      reply = await modelAutoCompactionReply(id, args);
      if (!sessionPreferences().autoCompact)
        reply += '\n\n自动压缩已关闭。可在「设置 › 通用 › 偏好设置」中开启。';
    } else if (name === 'permission') reply = await permissionReply(id, args);
    else if (name === 'review') {
      await askSession(id, {
        text: input,
        attachments: [],
        context: [],
        sessions: [],
        comments: [],
        instructions: await reviewPrompt(row(id), args, sessionPreferences()),
        readOnly: true,
      });
      return localCommandReplies(id);
    } else {
      const previous =
        name === 'compact'
          ? sessionBranch(id).branch.findLast(({ type }) => type === 'compaction')?.id
          : undefined;
      await runSessionCommand(id, name, args);
      if (name === 'compact') {
        const current = sessionBranch(id).branch.findLast(({ type }) => type === 'compaction')?.id;
        reply = current !== previous ? '上下文已压缩。' : '已取消压缩。';
      } else
        reply =
          name === 'plan'
            ? args.trim() === 'off'
              ? '已切换为自动批准。'
              : '已进入计划模式。'
            : name === 'name'
              ? `已将对话重命名为「${row(id).title}」。`
              : '已重新加载 Skills、扩展与 AGENTS.md。';
    }
  } catch (error) {
    reply = error instanceof Error ? error.message : String(error);
  }
  return storeLocalCommandReply(id, { input, reply, sentAt, repliedAt: Date.now() });
}

export async function runSessionCommand(
  id: string,
  name: MainSessionCommand,
  args: string,
): Promise<WorkspaceChat> {
  const meta = row(id);
  const busy = (entry: Live | undefined) => {
    if (entry?.run) throw new Error('请等待当前回答完成');
    if (entry?.session.isCompacting) throw new Error('正在压缩上下文，请稍候');
  };
  if (name === 'goal') {
    if (meta.parent_id) throw new Error('子 Agent 的会话只读');
    const text = args.trim();
    if (!text) return snapshot(id);
    const entry = await ensureLive(id);
    if (
      text === 'resume' &&
      (entry.run ? entry.run.cancelled || entry.run.finishing : entry.session.isCompacting)
    ) {
      await (entry.run?.done ?? entry.session.waitForIdle());
      return runSessionCommand(id, name, text);
    }
    const action = changeGoal(entry, text, text === 'resume' ? listStoredTasks(id) : undefined);
    publish(id);
    if (action) {
      try {
        if (action === 'resume') return await resumeGoal(id, entry);
        return await askSession(id, {
          text,
          attachments: [],
          context: [],
          sessions: [],
          comments: [],
        });
      } catch (error) {
        if (entry.goal?.status === 'active') {
          changeGoal(entry, 'pause');
          publish(id);
        }
        throw error;
      }
    }
    return snapshot(id);
  }
  if (name === 'plan') {
    busy(live.get(id));
    await setSessionPermissionMode(id, args.trim() === 'off' ? 'auto-approval' : 'plan');
    if (args.trim() && args.trim() !== 'off')
      return askSession(id, {
        text: args.trim(),
        attachments: [],
        context: [],
        sessions: [],
        comments: [],
      });
  } else if (name === 'name') {
    const title = args.trim();
    if (!title) throw new Error('用法：/重命名 新标题');
    storeTitle(id, title);
  } else if (name === 'reload') {
    const entry = live.get(id);
    busy(entry);
    if (entry) disposeLive(id, entry);
    if (modelChoice(row(id)).kind === 'ready') await ensureLive(id);
  } else {
    const entry = await ensureLive(id);
    busy(entry);
    const last = entry.session.sessionManager.getBranch().at(-1);
    if (last?.type === 'custom' && last.customType === COMPACTION_DETAILS)
      throw new Error('刚压缩过，还没有新的内容可压缩');
    try {
      await entry.session.compact(args || undefined);
    } catch (error) {
      if (!/Compaction cancelled/i.test(error instanceof Error ? error.message : '')) {
        throw new Error(compactionError(error));
      }
    } finally {
      if (entry.stale) disposeLive(id, entry);
    }
  }
  publish(id);
  return snapshot(id);
}

export async function setSessionModel(
  id: string,
  providerId: string,
  model: string,
): Promise<WorkspaceChat> {
  row(id);
  const provider = usableLlmProviders().find(({ id }) => id === providerId);
  if (!provider) throw new Error('提供商不存在、已停用或缺少 API Key');
  if (!provider.models.includes(model)) throw new Error('模型不在该提供商的模型列表中');
  storeModel(id, providerId, model, null);
  await applySelection(id);
  publish(id);
  return snapshot(id);
}

export async function setSessionEffort(id: string, level: string): Promise<WorkspaceChat> {
  const choice = modelChoice(row(id));
  if (choice.kind !== 'ready') throw new Error('请先为这个会话选择可用的模型');
  if (!choice.effortLevels.includes(level))
    throw new Error('该档位不在这个模型开启的推理强度列表中，请先在设置中勾选');
  const { provider, model } = choice.selection;
  storeModel(id, provider.id, model, level);
  await applySelection(id);
  publish(id);
  return snapshot(id);
}

async function applySelection(id: string) {
  const entry = live.get(id);
  if (!entry) return;
  if (entry.run || entry.session.isCompacting) {
    entry.stale = true;
    return;
  }
  const choice = modelChoice(row(id));
  if (choice.kind !== 'ready') return;
  const { model, thinking } = await resolveModel(choice.selection);
  await entry.session.setModel(model);
  entry.session.setThinkingLevel(thinking);
  entry.providerId = choice.selection.provider.id;
}
