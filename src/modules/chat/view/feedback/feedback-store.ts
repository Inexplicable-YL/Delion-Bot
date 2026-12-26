import { create } from 'zustand';
import type { FeedbackItem } from '../../contract';
import { chatClient, onFeedbackUpdated } from '../client';

interface FeedbackStoreState {
  items: FeedbackItem[];
  loaded: boolean;
  refresh: () => Promise<FeedbackItem[]>;
  upsert: (item: FeedbackItem) => void;
  remove: (id: string) => void;
}

export const useFeedbackStore = create<FeedbackStoreState>((set) => ({
  items: [],
  loaded: false,
  refresh: async () => {
    if (typeof window === 'undefined' || !window.nisyro) return [];
    const items = await chatClient.feedbackList();
    set({ items, loaded: true });
    return items;
  },
  upsert: (item) =>
    set((state) => {
      const index = state.items.findIndex((entry) => entry.id === item.id);
      if (index === -1) return { items: [item, ...state.items], loaded: true };
      const next = [...state.items];
      next[index] = item;
      return { items: next, loaded: true };
    }),
  remove: (id) =>
    set((state) => ({
      items: state.items.filter((entry) => entry.id !== id),
    })),
}));

onFeedbackUpdated((item) => {
  useFeedbackStore.getState().upsert(item);
});
