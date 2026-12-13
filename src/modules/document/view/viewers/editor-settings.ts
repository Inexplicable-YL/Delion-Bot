import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const useEditorSettings = create<{
  wordWrap: boolean;
  newTabs: boolean;
  setNewTabs: (next: boolean) => void;
  toggleWordWrap: () => void;
}>()(
  persist(
    (set) => ({
      wordWrap: false,
      newTabs: false,
      setNewTabs: (newTabs) => set({ newTabs }),
      toggleWordWrap: () => set((state) => ({ wordWrap: !state.wordWrap })),
    }),
    { name: 'delion.editor' },
  ),
);
