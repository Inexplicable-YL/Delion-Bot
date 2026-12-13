import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';

const displaySettings = z.object({
  expandTrace: z.boolean(),
  showContext: z.boolean(),
  plainText: z.boolean(),
});

export const useChatDisplay = create<z.infer<typeof displaySettings>>()(
  persist<z.infer<typeof displaySettings>>(
    () => ({ expandTrace: false, showContext: true, plainText: false }),
    {
      name: 'delion.chat.display',
      merge: (stored, current) => displaySettings.safeParse(stored).data ?? current,
    },
  ),
);
