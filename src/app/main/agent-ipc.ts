import { ipcMain, shell } from 'electron';
import { z } from 'zod';
import { checkWorkspaceSender } from './window';
import {
  listLlmProviders,
  removeLlmProvider,
  saveLlmProvider,
  setLlmProviderEnabled,
  verifyLlm,
  verifyLlmModel,
} from '../../core/agent/model/providers';
import { agentContract } from '../../core/protocol/agent';
import { capabilitiesContract } from '../../core/protocol/capabilities';
import { channelsOf, implement } from '../../core/protocol/contract';
import { llmContract } from '../../core/protocol/llm';
import { agentProtocol } from '../../core/agent/protocol';
import {
  hasLiveSessions as hasLiveMainSessions,
  invalidateSessions,
  shutdownSessions as shutdownMainSessions,
} from '../../core/agent/session/run';
import { preloadPi } from '../../core/agent/session/store';
import { emit, hostPorts } from '../../core/ports';
import { t } from '../../core/protocol/i18n';
import { hasSidechats, shutdownSidechats } from '../../core/agent/session/sidechat';
import { gcChatMedia } from '../../core/agent/files/media';
import { flushChatFiles, hasPendingChatFiles } from '../../core/agent/files/chat-files';
import { flushProjectFiles, hasPendingProjectFiles } from '../../core/agent/files/project-history';
import {
  findSkill,
  listSkills,
  readSkill,
  revealSkill,
  setGlobalSkillEnabled,
  setSkillEnabled,
  skillDirectory,
} from '../../core/capabilities/skills';
import {
  DOCUMENT_SKILL,
  DOCUMENT_SKILLS,
  documentSkillsDependency,
  installDocumentSkills,
  cancelDocumentSkillsInstallation,
} from '../../modules/document';
import { remoteById, targetOf } from '../../modules/remotes';
import { uploadSkillToRemote } from '../../core/remote/context';
import { remoteProjectOf } from '../../modules/remotes';
import {
  addMcpServer,
  listMcpServers,
  mcpServerInputSchema,
  mcpServerPatchSchema,
  refreshMcpServer,
  removeMcpServer,
  updateMcpServer,
} from '../../core/capabilities/mcp';
import {
  domainTools,
  listBuiltinCapabilities,
  setBuiltinCapabilities,
} from '../../core/capabilities/tools';
import { readSubagentLimit, setSubagentLimit } from '../../core/agent/tasks/subagent';
import { llmCatalog, loadPi } from '../../core/agent/pi';
import {
  listWebSearchEntries,
  listWebSearchKeySources,
  listWebSearchOptions,
  readWebSearchKey,
  removeWebSearchEntry,
  saveWebSearchEntry,
  selectWebSearchEntry,
  webSearchEntryInputSchema,
} from '../../core/capabilities/web-search';

export { gcChatMedia, hasLiveSessions, invalidateSessions, loadPi, shutdownSessions };

function hasLiveSessions() {
  return (
    hasLiveMainSessions() || hasSidechats() || hasPendingChatFiles() || hasPendingProjectFiles()
  );
}

async function shutdownSessions(timeoutMs: number) {
  await Promise.race([
    Promise.all([shutdownMainSessions(timeoutMs), shutdownSidechats()]).then(() =>
      Promise.all([flushChatFiles(), flushProjectFiles()]),
    ),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

function invalidating<T>(fn: () => T): T {
  const result = fn();
  if (result instanceof Promise) return result.finally(invalidateSessions) as T;
  invalidateSessions();
  return result;
}

function changingWebSearch<T>(fn: () => T): T {
  const result = invalidating(fn);
  emit(capabilitiesContract, 'webSearchChanged', undefined);
  return result;
}

const llm = implement(llmContract, {
  catalog: () => llmCatalog(),
  list: () => listLlmProviders(),
  save: async (input) => {
    const saved = await saveLlmProvider(input);
    invalidateSessions(saved.id);
    return saved;
  },
  remove: async (id) => {
    await removeLlmProvider(id);
    invalidateSessions(id);
  },
  setEnabled: async ({ id, enabled }) => {
    await setLlmProviderEnabled(id, enabled);
    invalidateSessions(id);
  },
  verify: verifyLlm,
  verifyModel: verifyLlmModel,
});

const capabilities = implement(capabilitiesContract, {
  listSkills: () => listSkills(),
  installSkillDependencies: (skill) => {
    z.literal('document-skills').parse(skill);
    return invalidating(async () => {
      await installDocumentSkills();
      if (documentSkillsDependency().status === 'ready')
        for (const name of DOCUMENT_SKILLS) await setGlobalSkillEnabled(name, true);
      return listSkills();
    });
  },
  cancelSkillInstallation: (skill) => {
    z.literal('document-skills').parse(skill);
    cancelDocumentSkillsInstallation();
  },
  setSkillEnabled: ({ id, enabled }) => invalidating(() => setSkillEnabled(id, enabled)),
  readSkill,
  revealSkill,
  uploadSkillToRemote: ({ id, remotePath, overwrite }) =>
    invalidating(async () => {
      const found = await findSkill(id);
      const skillName = z
        .string()
        .trim()
        .min(1)
        .max(100)
        .refine((value) => !/[/\\]/.test(value) && value !== '.' && value !== '..')
        .parse(found.name);
      if (skillName === DOCUMENT_SKILL) throw new Error(t('main.document_reading_is_only'));
      const project = remoteProjectOf(remotePath);
      if (!project) throw new Error(t('main.the_target_is_not'));
      return uploadSkillToRemote({
        target: targetOf(remoteById(project.remoteId)),
        skillDir: skillDirectory(found),
        name: skillName,
        remoteDir: project.path,
        overwrite,
      });
    }),
  listMcpServers: () => listMcpServers(),
  addMcpServer: (config) =>
    invalidating(() =>
      addMcpServer(mcpServerInputSchema.parse(config), (url) => shell.openExternal(url)),
    ),
  updateMcpServer: ({ id, patch }) =>
    invalidating(() =>
      updateMcpServer(id, mcpServerPatchSchema.parse(patch), (url) => shell.openExternal(url)),
    ),
  removeMcpServer: (id) => invalidating(() => removeMcpServer(id)),
  refreshMcpServer: (id) =>
    invalidating(() => refreshMcpServer(id, (url) => shell.openExternal(url))),
  listBuiltinCapabilities: () => listBuiltinCapabilities(),
  setBuiltinCapability: ({ name, enabled }) =>
    changingWebSearch(() => setBuiltinCapabilities([name], enabled)),
  setBuiltinDomain: ({ domain, enabled }) =>
    changingWebSearch(() => setBuiltinCapabilities(domainTools(domain), enabled)),
  subagentLimit: () => readSubagentLimit(),
  setSubagentLimit,
  listWebSearchEntries: () => listWebSearchEntries(),
  listWebSearchOptions: () => listWebSearchOptions(),
  saveWebSearchEntry: (entry) =>
    changingWebSearch(() => saveWebSearchEntry(webSearchEntryInputSchema.parse(entry))),
  removeWebSearchEntry: (id) => changingWebSearch(() => removeWebSearchEntry(id)),
  selectWebSearchEntry: (id) => changingWebSearch(() => selectWebSearchEntry(id)),
  listWebSearchKeySources: () => listWebSearchKeySources(),
  readWebSearchKey,
});

export function registerAgentIpc() {
  for (const channel of channelsOf(agentContract)) {
    const name = channel.slice(agentContract.namespace.length + 1);
    ipcMain.handle(channel, async (event, input: unknown) => {
      checkWorkspaceSender(event);
      hostPorts().broadcaster.subscribe(event.sender);
      if (name !== 'create-session' && name !== 'list-sessions' && name !== 'list-commands')
        await preloadPi();
      return agentProtocol.call(name, input);
    });
  }
  for (const ipc of [llm, capabilities])
    for (const name of Object.keys(ipc.contract.procedures))
      ipcMain.handle(`${ipc.contract.namespace}:${name}`, (event, input: unknown) => {
        checkWorkspaceSender(event);
        return ipc.call(name, input);
      });
}
