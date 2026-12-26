import { approveDesktopRequest } from './permission-request';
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
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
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
import { chatContract, liveCompactionTranscript, notifyAwaitingAnswer } from '../../modules/chat';
import { withoutToolImages } from '../../core/agent/session/projection';
import { sendToRenderer, workspaceWindow } from './window';
import {
  desktopPreferences,
  notifyRunFinished,
  notifyScheduleFailed,
} from '../../modules/settings';
import { storageDirectory, writeStorage } from './storage';
import { locateBash } from '../../modules/terminal';
import { recordTurnResult } from '../../modules/telemetry';
import { projectsPort } from '../../modules/remotes';
import { t } from '../../core/protocol/i18n';

const secretPath = (namespace: SecretNamespace) =>
  join(app.getPath('userData'), `${namespace}.bin`);

const sealedValues = new Map<SecretNamespace, string>();
const sealedErrors = new Map<SecretNamespace, Error>();

function replaceSealed(path: string, sealed: Buffer): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, sealed);
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export async function hydrateSecrets(): Promise<void> {
  sealedValues.clear();
  sealedErrors.clear();
  const directory = app.getPath('userData');
  if (!existsSync(directory)) return;
  const available = await safeStorage.isAsyncEncryptionAvailable();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
    const namespace = entry.name.slice(0, -'.bin'.length);
    const path = join(directory, entry.name);
    if (!available) {
      sealedErrors.set(namespace, new Error(t('main.credential_decryption_isn_t')));
      continue;
    }
    let decrypted: Electron.DecryptStringAsyncReturnValue;
    try {
      decrypted = await safeStorage.decryptStringAsync(readFileSync(path));
    } catch (cause) {
      sealedErrors.set(namespace, new CredentialDecryptionError(namespace, cause));
      continue;
    }
    sealedValues.set(namespace, decrypted.result);
    if (decrypted.shouldReEncrypt) {
      const sealed = await safeStorage.encryptStringAsync(decrypted.result).catch(() => null);
      if (sealed) replaceSealed(path, sealed);
    }
  }
}

function readSealed(namespace: SecretNamespace): string | null {
  const error = sealedErrors.get(namespace);
  if (error) throw error;
  return sealedValues.get(namespace) ?? null;
}

async function writeSealed(namespace: SecretNamespace, plaintext: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new Error(t('main.credential_encryption_isn_t'));
  const path = secretPath(namespace);
  const sealed = await safeStorage.encryptStringAsync(plaintext);
  if (existsSync(path)) {
    try {
      await safeStorage.decryptStringAsync(readFileSync(path));
    } catch {
      copyFileSync(path, `${path}.unreadable-${randomUUID()}.bak`);
    }
  }
  replaceSealed(path, sealed);
  sealedValues.set(namespace, plaintext);
  sealedErrors.delete(namespace);
}

const bundledInRepo: Record<BundledResource, string> = {
  'nisyro-helper': join('vendor', 'nisyro-helper'),
  'remote-rg': join('.build', 'remote-rg'),
  openssh: join('vendor', 'openssh'),
  scopedfs: join('.build', 'scopedfs'),
};

const clients = new Set<WebContents>();

const windowOf = (owner: ClientHandle) => BrowserWindow.fromWebContents(owner as WebContents);

const desktop: Desktop = {
  approve: approveDesktopRequest,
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
    async remove(namespace) {
      await rm(secretPath(namespace), { force: true });
      sealedValues.delete(namespace);
      sealedErrors.delete(namespace);
    },
  },
  notifier: {
    notifyRunFinished(sessionId, status, source, detail) {
      notifyRunFinished(sessionId, status, source, detail);
      recordTurnResult(status);
    },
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
