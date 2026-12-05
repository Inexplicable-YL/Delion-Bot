import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LibrarySort } from './library-filter';

export type LibraryLayout = 'grid' | 'list';

type LibraryPreferences = {
  layout: LibraryLayout;
  sort: LibrarySort;
  favorites: string[];
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  toggleFavorite: (path: string) => void;
};

export const useLibraryPreferences = create<LibraryPreferences>()(
  persist(
    (set) => ({
      layout: 'list',
      sort: 'modified',
      favorites: [],
      sidebarCollapsed: false,
      sidebarWidth: 248,
      toggleFavorite: (path) =>
        set((state) => ({
          favorites: state.favorites.includes(path)
            ? state.favorites.filter((item) => item !== path)
            : [...state.favorites, path],
        })),
    }),
    {
      name: 'delion.library.preferences',
      version: 1,
      partialize: ({ layout, sort, favorites, sidebarCollapsed, sidebarWidth }) => ({
        layout,
        sort,
        favorites,
        sidebarCollapsed,
        sidebarWidth,
      }),
    },
  ),
);
