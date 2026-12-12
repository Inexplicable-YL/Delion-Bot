import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';

const shortcuts = z.object({ queueKey: z.enum(['Enter', 'Ctrl+Enter']) });
export type SendMode = 'insert' | 'queue';
export type SendShortcut = z.infer<typeof shortcuts>['queueKey'];
export const defaultSendShortcuts: z.infer<typeof shortcuts> = { queueKey: 'Ctrl+Enter' };

export function otherSendKey(key: SendShortcut): SendShortcut {
  return key === 'Enter' ? 'Ctrl+Enter' : 'Enter';
}

export const useSendShortcuts = create<z.infer<typeof shortcuts>>()(
  persist(() => defaultSendShortcuts, {
    name: 'delion.chat.send-shortcuts',
    merge: (stored, current) => shortcuts.safeParse(stored).data ?? current,
  }),
);
