import { clearSessionGrants } from '../permissions/grants';
import { t as i18nT } from '../../protocol/i18n';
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
import { deleteSessionBackups } from './integrity/backups';
import { checkpointSession, forgetSession, verifySessionFile } from './integrity/check';
import { usableLlmProviders } from '../model/providers';
import { commandOutputDirectory } from '../sandbox/command-output';
import { closeSidechat, sidechatBusy } from './sidechat';
import { disposeSessionTasks, stopSessionTasks, taskOutputDirectory } from '../tasks/tasks';
import { deleteSessionTaskFiles, listStoredTasks } from '../tasks/task-history';
import { compactionWindow } from '../context/compaction';
import { applySelection, live, sessionBranch, type Live } from './live';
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
    throw new Error(i18nT('core.please_wait_for_the'));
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
  if (!meta.file || !existsSync(meta.file)) throw new Error(i18nT('core.the_session_has_no'));
  const cwd = sessionCwd(meta.project_id, meta.cwd);
  verifySessionFile({
    sessionId: id,
    file: meta.file,
    source: 'open',
    cwd,
    repair: !live.has(id),
  });
  const file = await forkSessionFile(meta.file, cwd, entryId);
  const forked = adoptSessionFile(meta, file, i18nT('core.branch'));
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
        checkpointSession(forked, file);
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
  if (!file || !existsSync(file)) throw new Error(i18nT('core.there_are_no_exportable'));
  const pi = await loadPi();
  const entry = live.get(id);
  if (entry?.run || entry?.session.isCompacting)
    throw new Error(i18nT('core.please_wait_for_the_2'));
  if (entry) return entry.session.sessionManager.getBranch();
  verifySessionFile({ sessionId: id, file, source: 'export' });
  return pi.SessionManager.open(file).getBranch();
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
  if (meta.parent_id) throw new Error(i18nT('core.please_move_the_main'));
  closeSessionExecution(id);
  storeProject(id, projectId);
  clearSessionGrants(id);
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
    if (entry.run) {
      entry.run.cancelled = true;
      entry.hooks?.cancel();
    }
    await entry.session.abort();
    await done;
    await entry.hooks?.end('clear');
    disposeLive(id, entry);
  }
  for (const child of childSessionIds(id)) await deleteSession(child);
  const { file } = row(id);
  deleteSessionTaskFiles(id);
  removeSession(id);
  forgetSession(id);
  deleteSessionBackups(id);
  clearSessionGrants(id);
  await changes.deleteTurnChanges(id);
  await deleteChatFiles(id);
  await rm(commandOutputDirectory(id), { recursive: true, force: true });
  await rm(taskOutputDirectory(id), { recursive: true, force: true });
  if (file && existsSync(file)) await hostPorts().desktop.trash(file);
}

function compactionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Nothing to compact/i.test(message)) return i18nT('core.the_conversation_is_too');
  if (/Already compacted/i.test(message)) return i18nT('core.just_compressed_there_is');
  return i18nT('core.compression_failed', { value0: message });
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
      return i18nT('core.please_select_a_model');
    if (choice) storeCompactionModel(provider.id, choice === 'auto' ? null : choice);
    return (
      i18nT('core.current_provider_s_compression') +
      (compactionModel(provider.id) ?? i18nT('core.follow_the_conversation'))
    );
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
      return i18nT('core.unable_to_parse_please', { value0: args });
  }
  const { selection } = readySelection(row(id));
  const { model } = await resolveModel(selection);
  const providerId = selection.provider.id;
  const modelId = selection.model;
  const defaultWindow = compactionWindow(model);
  const capped = (window: number) =>
    window > defaultWindow
      ? i18nT('core.the_upper_limit_after', {
          value0: formatTokenCount(defaultWindow),
        })
      : '';
  if (reset) {
    storeModelAutoCompaction(providerId, modelId, null);
    return i18nT('core.the_automatic_compression_window', {
      value0: model.name,
      value1: formatTokenCount(defaultWindow),
    });
  }
  if (tokens !== undefined) {
    storeModelAutoCompaction(providerId, modelId, tokens);
    return i18nT('core.the_automatic_compression_window_2', {
      value0: model.name,
      value1: formatTokenCount(tokens),
      value2: capped(tokens),
    });
  }
  const setting = modelAutoCompaction(providerId, modelId);
  const window = setting ?? defaultWindow;
  return i18nT('core.automatic_compression_window_for', {
    value0: model.name,
    value1: formatTokenCount(window),
    value2: setting === undefined ? i18nT('core.default') : i18nT('core.from_settings'),
    value3: capped(window),
  });
}

async function permissionReply(id: string, args: string) {
  const options = Object.values(sessionPermissionLabels).map((label) => i18nT(label));
  if (!args) {
    return i18nT('core.current_permissions_optional', {
      value0: i18nT(sessionPermissionLabels[readPermissionMode(id)]),
      value1: options.join('、'),
    });
  }
  const requested = permissionModeSchema.safeParse(args);
  if (!requested.success)
    throw new Error(i18nT('core.usage_permissions', { value0: options.join('|') }));
  await setSessionPermissionMode(id, requested.data);
  const current = readPermissionMode(id);
  return current === requested.data
    ? i18nT('core.switched_to', { value0: i18nT(sessionPermissionLabels[current]) })
    : i18nT('core.not_switched_currently_still', {
        value0: i18nT(sessionPermissionLabels[current]),
      });
}

export async function runLocalSessionCommand(
  id: string,
  name: Exclude<MainSessionCommand, 'goal'> | 'autocompact' | 'permission' | 'review',
  args: string,
) {
  if (row(id).parent_id) throw new Error(i18nT('core.the_child_agent_s'));
  const entry = live.get(id);
  if (entry?.run || entry?.session.isCompacting)
    throw new Error(i18nT('core.please_wait_for_the_3'));
  const sentAt = Date.now();
  const command = findSessionCommand(name);
  const label = command
    ? i18nT(command.label)
    : name === 'permission'
      ? i18nT('core.permissions')
      : i18nT('core.overload');
  const argument: SessionCommandArgument | undefined =
    command && 'argument' in command ? command.argument : undefined;
  const choices =
    name === 'permission'
      ? Object.entries(sessionPermissionLabels).map(([value, label]) => ({
          value,
          label: i18nT(label),
        }))
      : argument?.choices?.map((choice) => ({ value: choice.value, label: i18nT(choice.label) }));
  const displayedArgs = choices?.find(({ value }) => value === args)?.label ?? args;
  const input = displayedArgs ? `/${label} ${displayedArgs}` : `/${label}`;
  let reply: string;
  try {
    if (name === 'autocompact') {
      reply = await modelAutoCompactionReply(id, args);
      if (!sessionPreferences(row(id).project_id).autoCompact)
        reply += i18nT('core.automatic_compression_is_turned');
    } else if (name === 'permission') reply = await permissionReply(id, args);
    else if (name === 'review') {
      await askSession(id, {
        text: input,
        attachments: [],
        context: [],
        sessions: [],
        comments: [],
        instructions: await reviewPrompt(row(id), args, sessionPreferences(row(id).project_id)),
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
        reply =
          current !== previous
            ? i18nT('core.the_context_is_compressed')
            : i18nT('core.compression_canceled');
      } else
        reply =
          name === 'plan'
            ? args.trim() === 'off'
              ? i18nT('core.switched_to_automatic_approval')
              : i18nT('core.entered_planning_mode')
            : name === 'name'
              ? i18nT('core.conversation_renamed', { value0: row(id).title })
              : i18nT('core.skills_extensions_and_agents');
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
    if (entry?.run) throw new Error(i18nT('core.please_wait_for_the'));
    if (entry?.session.isCompacting) throw new Error(i18nT('core.compressing_context_please_wait'));
  };
  if (name === 'goal') {
    if (meta.parent_id) throw new Error(i18nT('core.the_child_agent_s'));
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
    const action = changeGoal(
      entry,
      text,
      text === 'resume' ? listStoredTasks(id) : undefined,
      meta.project_id,
    );
    publish(id);
    if (action) {
      try {
        if (action === 'resume') return await resumeGoal(id, entry);
        return await askSession(id, {
          text: entry.goal!.objective,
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
    if (!title) throw new Error(i18nT('core.usage_rename_new_title'));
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
      throw new Error(i18nT('core.just_compressed_there_is'));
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
  if (!provider) throw new Error(i18nT('core.provider_does_not_exist_2'));
  if (!provider.models.includes(model)) throw new Error(i18nT('core.the_model_is_not_3'));
  storeModel(id, providerId, model, null);
  await applySelection(id);
  publish(id);
  return snapshot(id);
}

export async function setSessionEffort(id: string, level: string): Promise<WorkspaceChat> {
  const choice = modelChoice(row(id));
  if (choice.kind !== 'ready') throw new Error(i18nT('core.please_first_select_an'));
  if (!choice.effortLevels.includes(level)) throw new Error(i18nT('core.this_gear_is_not'));
  const { provider, model } = choice.selection;
  storeModel(id, provider.id, model, level);
  await applySelection(id);
  publish(id);
  return snapshot(id);
}
