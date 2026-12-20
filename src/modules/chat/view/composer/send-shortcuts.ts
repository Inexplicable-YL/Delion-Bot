import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';

const shortcuts = z.object({
  queueKey: z.enum(['Enter', 'Ctrl+Enter']),
  sendKey: z.enum(['Enter', 'Ctrl+Enter']).default('Enter'),
});
export type SendMode = 'insert' | 'queue';
export type SendShortcut = z.infer<typeof shortcuts>['queueKey'];
export const defaultSendShortcuts: z.infer<typeof shortcuts> = {
  queueKey: 'Ctrl+Enter',
  sendKey: 'Enter',
};

export function otherSendKey(key: SendShortcut): SendShortcut {
  return key === 'Enter' ? 'Ctrl+Enter' : 'Enter';
}

export const useSendShortcuts = create<z.infer<typeof shortcuts>>()(
  persist(() => defaultSendShortcuts, {
    name: 'nisyro.chat.send-shortcuts',
    merge: (stored, current) => shortcuts.safeParse(stored).data ?? current,
  }),
);

export const alternateShortcut = (key: SendShortcut) =>
  key === 'Enter' ? 'Ctrl+Enter' : 'Ctrl+Shift+Enter';
