import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';

const displaySettings = z.object({
  expandTrace: z.boolean(),
  showContext: z.boolean(),
  plainText: z.boolean(),
  changesCard: z.enum(['compact', 'detailed']),
});

export const useChatDisplay = create<z.infer<typeof displaySettings>>()(
  persist<z.infer<typeof displaySettings>>(
    () => ({ expandTrace: false, showContext: true, plainText: false, changesCard: 'detailed' }),
    {
      name: 'nisyro.chat.display',
      merge: (stored, current) => ({
        ...current,
        ...displaySettings.partial().safeParse(stored).data,
      }),
    },
  ),
);
