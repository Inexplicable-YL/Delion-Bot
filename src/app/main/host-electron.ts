import { t as i18nT } from '../../core/protocol/i18n';
import { Tokenizer } from './tokenizer';
import { scriptImports } from './script-imports';
import {
  BrowserWindow,
  Notification,
  app,
  dialog,
  nativeImage,
  net,
  safeStorage,
  shell,
  type WebContents,
} from 'electron';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CredentialDecryptionError,
  type BundledResource,
  type ClientHandle,
  type Desktop,
  type HostPorts,
  type SecretNamespace,
} from '../../core/ports';
import { getDatabase } from './database';
import { agentContract } from '../../core/protocol/agent';
import type { EventPayload } from '../../core/protocol/contract';
import {
  chatContract,
  liveCompactionTranscript,
  notifyAwaitingAnswer,
  requestChatPermission,
} from '../../modules/chat';
import { withoutToolImages } from '../../core/agent/session/projection';
import { sendToRenderer, workspaceWindow } from './window';
import {
  desktopPreferences,
  notifyRunFinished,
  notifyScheduleFailed,
} from '../../modules/settings';
import { storageDirectory, writeStorage } from './storage';
import { locateBash } from '../../modules/terminal';
import { projectsPort } from '../../modules/remotes';
import { t } from '../../core/protocol/i18n';

const secretPath = (namespace: SecretNamespace) =>
  join(app.getPath('userData'), `${namespace}.bin`);

function writeSealed(namespace: SecretNamespace, plaintext: string): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(t('main.credential_encryption_isn_t'));
  const path = secretPath(namespace);
  const sealed = safeStorage.encryptString(plaintext);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    if (existsSync(path)) {
      try {
        safeStorage.decryptString(readFileSync(path));
      } catch {
        copyFileSync(path, `${path}.unreadable-${randomUUID()}.bak`);
      }
    }
    writeFileSync(temporary, sealed);
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function readSealed(namespace: SecretNamespace): string | null {
  const path = secretPath(namespace);
  if (!existsSync(path)) return null;
  if (!safeStorage.isEncryptionAvailable()) throw new Error(t('main.credential_decryption_isn_t'));
  try {
    return safeStorage.decryptString(readFileSync(path));
  } catch (cause) {
    throw new CredentialDecryptionError(namespace, cause);
  }
}

const bundledInRepo: Record<BundledResource, string> = {
  'nisyro-helper': join('vendor', 'nisyro-helper'),
  'remote-rg': join('.build', 'remote-rg'),
  openssh: join('vendor', 'openssh'),
  scopedfs: join('.build', 'scopedfs'),
};

const clients = new Set<WebContents>();

const windowOf = (owner: ClientHandle) => BrowserWindow.fromWebContents(owner as WebContents);

async function requestPermission(
  session: string,
  request: Parameters<typeof requestChatPermission>[1],
  signal: AbortSignal,
) {
  if (signal.aborted) return { approved: false, reason: 'cancelled' } as const;
  const window = workspaceWindow();
  if (!window) return { approved: false, reason: 'unavailable' } as const;
  const closed = new AbortController();
  const abort = () => closed.abort();
  window.once('closed', abort);
  try {
    return await requestChatPermission(session, request, AbortSignal.any([signal, closed.signal]));
  } finally {
    window.off('closed', abort);
  }
}

const desktop: Desktop = {
  approve: (request) => {
    const { session, signal, kind: capability } = request;
    if (request.kind === 'full')
      return requestPermission(
        session,
        { capability, kind: 'full', title: t('main.enable_full_access'), fields: [] },
        signal,
      );
    if (request.kind === 'plan')
      return requestPermission(
        session,
        {
          capability,
          kind: 'plan',
          title: t('main.review_plan'),
          fields: [{ label: t('main.plan'), value: request.plan }],
        },
        signal,
      );
    if (request.kind === 'tool') {
      const { title, fields, grant } = request;
      return requestPermission(
        session,
        { capability, kind: 'operation', title, fields, grant },
        signal,
      );
    }
    if (request.kind === 'command') {
      const { command, cwd, remote, sandbox, escalation } = request;
      return requestPermission(
        session,
        {
          capability,
          kind: 'command',
          title: escalation ? t('main.run_command_with_expanded') : t('main.run_command'),
          fields: [
            { label: t('main.command'), value: command },
            {
              label: t('main.location'),
              value: remote
                ? `${remote.host}${remote.port ? t('main.port', { port: remote.port }) : ''}`
                : t('main.this_computer'),
            },
            { label: t('main.working_directory'), value: cwd },
            {
              label: t('main.sandbox'),
              value: escalation ? `${sandbox} → ${escalation.mode}` : sandbox,
            },
            ...(escalation ? [{ label: t('main.reason'), value: escalation.justification }] : []),
          ],
        },
        signal,
      );
    }
    const { action, path, oldText, content, grant } = request;
    return requestPermission(
      session,
      {
        capability,
        kind: 'operation',
        title: t(
          {
            write: i18nT('main.write_file'),
            edit: i18nT('main.edit_file'),
            mkdir: i18nT('main.create_folder'),
            delete: i18nT('main.delete_file'),
          }[action],
        ),
        fields: [
          { label: t('main.path'), value: path },
          ...(oldText === undefined ? [] : [{ label: t('main.before'), value: oldText }]),
          ...(content === undefined ? [] : [{ label: t('main.content'), value: content }]),
        ],

        grant,
      },
      signal,
    );
  },
  async pickFiles(owner, kind) {
    const window = windowOf(owner);
    if (!window) return [];
    const result = await dialog.showOpenDialog(
      window,
      kind === 'directory'
        ? { title: t('main.add_local_folder'), properties: ['openDirectory'] }
        : {
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: t('main.file'), extensions: ['*'] }],
          },
    );
    return result.canceled ? [] : result.filePaths;
  },
  async pickSavePath(owner, { title, defaultPath, extension }) {
    const options = {
      title,
      defaultPath,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    };
    const window = owner && windowOf(owner);
    const { canceled, filePath } = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    return canceled || !filePath ? null : filePath;
  },
  reveal: (path) => shell.showItemInFolder(path),
  async open(path) {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  },
  trash: (path) => shell.trashItem(path),
  sendToWindows(channel) {
    for (const window of BrowserWindow.getAllWindows()) sendToRenderer(window.webContents, channel);
  },
};

export const electronPorts: HostPorts = {
  tokenizer: new Tokenizer(),
  scriptImports,
  paths: {
    userData: () => app.getPath('userData'),
    home: () => app.getPath('home'),
    documents: () => app.getPath('documents'),
    temp: () => app.getPath('temp'),
    storage: storageDirectory,
    setStorage: writeStorage,
    applicationCode: () => {
      if (!app.isPackaged) return app.getAppPath();
      const directory = dirname(process.execPath);
      return process.platform === 'darwin' ? resolve(directory, '../..') : directory;
    },
    bundled: (name) =>
      app.isPackaged
        ? join(process.resourcesPath, name)
        : join(app.getAppPath(), bundledInRepo[name]),
    bash: locateBash,
    quickjsWorker: () => join(__dirname, 'quickjs-worker.cjs'),
  },
  secrets: {
    write: writeSealed,
    read: readSealed,
    remove(namespace) {
      const path = secretPath(namespace);
      if (existsSync(path)) unlinkSync(path);
    },
  },
  notifier: {
    notifyRunFinished,
    notifyAwaitingAnswer,
    notifyScheduleFailed,
    show(title, body, onClick) {
      const window = workspaceWindow();
      if (
        !Notification.isSupported() ||
        !window ||
        window.isFocused() ||
        !desktopPreferences().notifications
      )
        return;
      const toast = new Notification({ title, body });
      toast.on('click', () => {
        const target = workspaceWindow();
        if (!target) return;
        if (target.isMinimized()) target.restore();
        target.show();
        target.focus();
        onClick?.();
      });
      toast.show();
    },
  },
  broadcaster: {
    viewedSessions: new Set(),
    subscribe(client) {
      const target = client as WebContents;
      if (clients.has(target)) return;
      clients.add(target);
      const unsubscribe = () => {
        clients.delete(target);
        if (!clients.size) this.viewedSessions = new Set();
        target.off('destroyed', unsubscribe);
        target.off('render-process-gone', unsubscribe);
      };
      target.once('destroyed', unsubscribe);
      target.once('render-process-gone', unsubscribe);
    },
    send(channel, ...args) {
      if (channel === `${chatContract.namespace}:permissionRequestsChanged`) {
        const window = workspaceWindow();
        if (window) sendToRenderer(window.webContents, channel, ...args);
        return;
      }
      if (clients.size && channel === `${agentContract.namespace}:session-update`) {
        const { sessionId } = args[0] as EventPayload<typeof agentContract, 'session-update'>;
        const transcript = liveCompactionTranscript(sessionId);
        if (transcript) {
          const payload: EventPayload<typeof chatContract, 'compactionChanged'> = {
            sessionId,
            ...transcript,
          };
          for (const client of clients)
            sendToRenderer(client, `${chatContract.namespace}:compactionChanged`, payload);
        }
      } else if (clients.size && channel === `${agentContract.namespace}:session-stream`) {
        const frame = args[0] as EventPayload<typeof agentContract, 'session-stream'>;
        const { sessionId } = frame;
        const transcript = 'message' in frame ? liveCompactionTranscript(sessionId) : undefined;
        const message = transcript?.messages.at(-1);
        if (transcript && message?.role === 'assistant') {
          const payload: EventPayload<typeof chatContract, 'compactionStream'> = {
            sessionId,
            entryId: transcript.entryId,
            message: withoutToolImages(message),
          };
          for (const client of clients)
            sendToRenderer(client, `${chatContract.namespace}:compactionStream`, payload);
        }
      }
      for (const client of clients) sendToRenderer(client, channel, ...args);
    },
  },
  imageCodec: {
    preview(source) {
      const image =
        typeof source === 'string'
          ? nativeImage.createFromPath(source)
          : nativeImage.createFromBuffer(source);
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const scale = 480 / Math.max(width, height);
      const thumbnail =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
            })
          : image;
      return { url: thumbnail.toDataURL(), width, height };
    },
  },
  desktop,
  network: { isOnline: () => net.isOnline(), fetch: (url, init) => net.fetch(url, init) },
  database: getDatabase,
  workspaceClient: () => workspaceWindow()?.webContents ?? null,
  projects: projectsPort,
};
