import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { release } from 'node:os';
import { join } from 'node:path';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import {
  captureFeedbackSnapshot,
  type FeedbackSessionSnapshot,
} from '../../../../core/agent/session/feedback-snapshot';
import { emit, hostPorts } from '../../../../core/ports';
import { t } from '../../../../core/protocol/i18n';
import { chatContract, type FeedbackItem, type FeedbackSubmitInput } from '../../contract';
import {
  maxFeedbackImageBytes,
  maxFeedbackImages,
  sha256Hex,
  validateImageMagic,
  type FeedbackScreenshotPayload,
  type FeedbackWirePayload,
} from './protocol';
import { FeedbackQueue } from './queue';

const requestTimeoutMs = 15_000;

let worker: Worker | undefined;
let fallbackQueue: FeedbackQueue | undefined;
let serial = 0;

const pendingRequests = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

function feedbackDbPath(): string {
  return join(hostPorts().paths.userData(), 'feedback.db');
}

function rejectPending(id: number, error: Error): void {
  const entry = pendingRequests.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingRequests.delete(id);
  entry.reject(error);
}

function emitUpdate(item: FeedbackItem): void {
  try {
    emit(chatContract, 'feedbackUpdated', item);
  } catch (error) {
    void error;
  }
}

function ensureFallbackQueue(): FeedbackQueue {
  if (!fallbackQueue) {
    fallbackQueue = new FeedbackQueue(feedbackDbPath(), process.env, { onUpdate: emitUpdate });
  }
  return fallbackQueue;
}

function spawnWorker(): boolean {
  if (worker) return true;
  try {
    worker = new Worker(join(__dirname, 'feedback-worker.cjs'), {
      workerData: { path: feedbackDbPath() },
      env: SHARE_ENV,
    });
  } catch (error) {
    void error;
    return false;
  }
  const current = worker;
  const disconnect = () => {
    if (worker !== current) return;
    worker = undefined;
    for (const [id] of pendingRequests) {
      rejectPending(id, new Error('feedback_worker_disconnected'));
    }
  };
  current.on('error', disconnect);
  current.on('exit', disconnect);
  current.on(
    'message',
    (
      message:
        | { event: 'updated'; item: FeedbackItem }
        | { id: number; result: unknown }
        | { id: number; error: string },
    ) => {
      if (worker !== current) return;
      if ('event' in message) {
        emitUpdate(message.item);
        return;
      }
      if ('error' in message) {
        rejectPending(message.id, new Error(message.error));
      } else {
        const entry = pendingRequests.get(message.id);
        if (entry) {
          clearTimeout(entry.timer);
          pendingRequests.delete(message.id);
          entry.resolve(message.result);
        }
      }
    },
  );
  current.unref();
  return true;
}

function runWorker<T>(message: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!spawnWorker() || !worker) {
      reject(new Error('feedback_worker_unavailable'));
      return;
    }
    const id = ++serial;
    const timer = setTimeout(() => {
      rejectPending(id, new Error('feedback_worker_timeout'));
    }, requestTimeoutMs);
    timer.unref();
    pendingRequests.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    try {
      worker.postMessage({ id, ...message });
    } catch (error) {
      void error;
      rejectPending(id, new Error('feedback_worker_post_failed'));
    }
  });
}

function emptySnapshot(sessionId: string): FeedbackSessionSnapshot {
  return {
    session: {
      id: sessionId,
      title: '',
      project_id: '',
      project_name: '',
      kind: 'normal',
      is_remote: false,
      cwd: '',
      provider: '',
      model: '',
      effort: '',
      permission_mode: '',
      total_turns: 0,
      included_turns: 0,
    },
    turns: [],
  };
}

export function startFeedbackService(): () => void {
  spawnWorker();
  let waiting: NodeJS.Timeout | undefined;
  let resuming = false;
  const resumeQuit = () => {
    if (!waiting) return;
    clearTimeout(waiting);
    waiting = undefined;
    resuming = true;
    app.quit();
  };
  const beforeQuit = (event: Electron.Event) => {
    if (resuming) {
      resuming = false;
      return;
    }
    if (event.defaultPrevented || !pendingRequests.size) return;
    event.preventDefault();
    waiting ??= setTimeout(resumeQuit, 1500);
  };
  app.on('before-quit', beforeQuit);
  return () => {
    app.off('before-quit', beforeQuit);
    clearTimeout(waiting);
    waiting = undefined;
    const current = worker;
    worker = undefined;
    if (current) {
      try {
        current.postMessage('close');
      } catch (error) {
        void error;
      }
    }
    for (const [id] of pendingRequests) {
      rejectPending(id, new Error('feedback_service_closed'));
    }
    if (fallbackQueue) {
      fallbackQueue.close();
      fallbackQueue = undefined;
    }
  };
}

export async function submitFeedback(input: FeedbackSubmitInput): Promise<FeedbackItem> {
  const description = input.description.trim();
  if (!description) throw new Error(t('chat.feedback_description_required'));
  if (input.images.length > maxFeedbackImages) throw new Error(t('chat.feedback_too_many_images'));
  const screenshots: FeedbackScreenshotPayload[] = input.images.map((img, index) => {
    const bytes = Buffer.from(img.dataBase64, 'base64');
    if (bytes.length > maxFeedbackImageBytes || !validateImageMagic(img.mimeType, bytes)) {
      throw new Error(t('chat.feedback_invalid_image'));
    }
    return {
      index,
      name: img.name.trim().slice(0, 128) || `screenshot-${index + 1}`,
      mime_type: img.mimeType,
      size_bytes: bytes.length,
      sha256: sha256Hex(bytes),
      data_base64: bytes.toString('base64'),
    };
  });
  let snapshot: FeedbackSessionSnapshot;
  try {
    snapshot = await captureFeedbackSnapshot(input.sessionId);
  } catch (error) {
    void error;
    snapshot = emptySnapshot(input.sessionId);
  }
  const payload: FeedbackWirePayload = {
    schema_version: 1,
    feedback_id: randomUUID(),
    created_at: new Date().toISOString(),
    description,
    contact: (input.contact ?? '').trim().slice(0, 200),
    app: {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      os_release: release(),
      locale: app.getLocale(),
    },
    session: snapshot.session,
    turns: snapshot.turns,
    screenshots,
  };
  try {
    return await runWorker<FeedbackItem>({ op: 'enqueue', payload });
  } catch (error) {
    void error;
    return ensureFallbackQueue().enqueue(payload);
  }
}

export async function listFeedback(): Promise<FeedbackItem[]> {
  try {
    return await runWorker<FeedbackItem[]>({ op: 'list' });
  } catch (error) {
    void error;
    return ensureFallbackQueue().list();
  }
}

export async function retryFeedback(id: string): Promise<FeedbackItem> {
  try {
    return await runWorker<FeedbackItem>({ op: 'retry', feedbackId: id });
  } catch (error) {
    void error;
    return ensureFallbackQueue().retry(id);
  }
}

export async function deleteFeedback(id: string): Promise<void> {
  try {
    await runWorker<void>({ op: 'remove', feedbackId: id });
  } catch (error) {
    void error;
    ensureFallbackQueue().remove(id);
  }
}
