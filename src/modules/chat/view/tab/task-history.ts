import { z } from 'zod';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { BackgroundTaskItem } from '../../../../ui/agent/BackgroundTasks';

const storedHistory = z.object({
  clearedBefore: z.record(
    z.string(),
    z.object({ bash: z.number().optional(), subagent: z.number().optional() }),
  ),
});

type TaskHistoryState = {
  clearedBefore: Record<string, Partial<Record<BackgroundTaskItem['kind'], number>>>;
  clearFinished: (sessionId: string, kind: BackgroundTaskItem['kind']) => void;
};

export const useTaskHistory = create<TaskHistoryState>()(
  persist(
    (set) => ({
      clearedBefore: {},
      clearFinished: (sessionId, kind) =>
        set((state) => ({
          clearedBefore: {
            ...state.clearedBefore,
            [sessionId]: { ...state.clearedBefore[sessionId], [kind]: Date.now() },
          },
        })),
    }),
    {
      name: 'delion.session.task-history',
      partialize: ({ clearedBefore }) => ({ clearedBefore }),
      merge: (persisted, current) => {
        const parsed = storedHistory.safeParse(persisted);
        return parsed.success ? { ...current, ...parsed.data } : current;
      },
    },
  ),
);
