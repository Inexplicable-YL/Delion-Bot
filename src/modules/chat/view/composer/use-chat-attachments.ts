import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, useSyncExternalStore, type SetStateAction } from 'react';
import { createStore } from 'zustand/vanilla';
import type { ChatMediaView } from '../../../../core/protocol/agent';
import {
  CHAT_DOCUMENT_MAX_BYTES,
  CHAT_TEXT_ATTACHMENT_MAX_BYTES,
  chatFileKindOfFile,
} from '../../../../core/protocol/chat-input';
import { agentClient } from '../client';
import { releaseChatMedia } from '../reply/media';

export function useChatAttachments() {
  const [store] = useState(() => {
    const attachments = createStore<ChatMediaView[]>(() => []);
    return {
      subscribe: attachments.subscribe,
      snapshot: attachments.getState,
      update: (next: SetStateAction<ChatMediaView[]>) => attachments.setState(next, true),
      hasAttachments: () => attachments.getState().length > 0,
      release: () => releaseChatMedia(attachments.getState().map((item) => item.id)),
    };
  });
  const attachments = useSyncExternalStore(store.subscribe, store.snapshot);
  return {
    attachments,
    update: store.update,
    hasAttachments: store.hasAttachments,
    release: store.release,
  };
}

export interface LoadingAttachment {
  key: string;
  name: string;
  hash?: string;
}

interface Staging {
  loading: LoadingAttachment[];
  hashes: Record<string, string>;
}

export const DUPLICATE_ATTACHMENT = 'chat.an_attachment_with_the';

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function useAttachmentStaging() {
  const [store] = useState(() => createStore<Staging>(() => ({ loading: [], hashes: {} })));
  const { loading } = useSyncExternalStore(store.subscribe, store.getState);
  const setLoading = (update: (loading: LoadingAttachment[]) => LoadingAttachment[]) =>
    store.setState((state) => ({ ...state, loading: update(state.loading) }));

  const stage = async (
    file: File,
    attachedIds: readonly string[],
    batchHashes: Set<string>,
  ): Promise<ChatMediaView | null> => {
    const key = crypto.randomUUID();
    setLoading((current) => [...current, { key, name: file.name }]);
    const active = () => store.getState().loading.some((item) => item.key === key);
    try {
      const limit =
        (await chatFileKindOfFile(file)) === 'text'
          ? CHAT_TEXT_ATTACHMENT_MAX_BYTES
          : CHAT_DOCUMENT_MAX_BYTES;
      if (file.size > limit)
        throw new Error(
          i18nT('chat.attachment_exceeds_mb_limit', {
            value0: limit / 1024 / 1024,
          }),
        );
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = await sha256(bytes);
      const { hashes, loading: current } = store.getState();
      if (
        batchHashes.has(hash) ||
        attachedIds.some((id) => hashes[id] === hash) ||
        current.some((item) => item.hash === hash)
      )
        throw new Error(i18nT(DUPLICATE_ATTACHMENT));
      if (!active()) return null;
      setLoading((items) => items.map((item) => (item.key === key ? { ...item, hash } : item)));
      const view = await agentClient['stage-media']({ name: file.name, bytes });
      if (!active()) {
        releaseChatMedia([view.id]);
        return null;
      }
      batchHashes.add(hash);
      store.setState((state) => ({ ...state, hashes: { ...state.hashes, [view.id]: hash } }));
      return view;
    } finally {
      setLoading((current) => current.filter((item) => item.key !== key));
    }
  };

  const cancel = (key: string) =>
    setLoading((current) => current.filter((item) => item.key !== key));

  return { loading, stage, cancel };
}
