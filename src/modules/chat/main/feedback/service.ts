import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { release } from 'node:os';
import { join } from 'node:path';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { captureFeedbackSnapshot } from '../../../../core/agent/session/feedback-snapshot';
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

const requestTimeoutMs = 15_000;

let worker: Worker | undefined;
let serial = 0;

const pendingRequests = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

function rejectPending(id: number, error: Error): void {
  const entry = pendingRequests.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingRequests.delete(id);
  entry.reject(error);
}

function sendWorker<T>(message: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!worker) {
      reject(new Error(t('chat.feedback_unavailable')));
      return;
    }
    const id = ++serial;
    const timer = setTimeout(() => {
      rejectPending(id, new Error(t('chat.feedback_unavailable')));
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
      rejectPending(id, new Error(t('chat.feedback_unavailable')));
    }
  });
}

export function startFeedbackService(): () => void {
  const path = join(hostPorts().paths.userData(), 'feedback.db');
  try {
    worker = new Worker(join(__dirname, 'feedback-worker.cjs'), {
      workerData: { path },
      env: SHARE_ENV,
    });
  } catch (error) {
    void error;
    return () => {};
  }
  const current = worker;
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
  const disconnect = () => {
    if (worker !== current) return;
    worker = undefined;
    for (const [id] of pendingRequests) {
      rejectPending(id, new Error(t('chat.feedback_unavailable')));
    }
    resumeQuit();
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
        try {
          emit(chatContract, 'feedbackUpdated', message.item);
        } catch (error) {
          void error;
        }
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
      if (!pendingRequests.size) resumeQuit();
    },
  );
  current.unref();
  app.on('before-quit', beforeQuit);
  return () => {
    app.off('before-quit', beforeQuit);
    clearTimeout(waiting);
    waiting = undefined;
    try {
      current.postMessage('close');
    } catch (error) {
      void error;
    }
    disconnect();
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
  const snapshot = await captureFeedbackSnapshot(input.sessionId);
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
  return sendWorker<FeedbackItem>({ op: 'enqueue', payload });
}

export function listFeedback(): Promise<FeedbackItem[]> {
  return sendWorker<FeedbackItem[]>({ op: 'list' });
}

export function retryFeedback(id: string): Promise<FeedbackItem> {
  return sendWorker<FeedbackItem>({ op: 'retry', feedbackId: id });
}

export function deleteFeedback(id: string): Promise<void> {
  return sendWorker<void>({ op: 'remove', feedbackId: id });
}
