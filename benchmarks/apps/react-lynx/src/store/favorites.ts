import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { lynxLocalStorage } from './storage';

type FavoritesStore = {
  favorites: Record<string, true>;
  toggle: (name: string) => void;
  /**
   * Saves the favorite as the main-thread heart drew it
   * (components/FavoriteButton.tsx): a toggle could undo it when the heart it
   * read was older than the store.
   */
  setFavorite: (name: string, favorite: boolean) => void;
};

export const useFavoritesStore = create<FavoritesStore>()(
  persist(
    (set, get) => ({
      favorites: {},
      toggle: (name) => {
        const { favorites } = get();
        const next = { ...favorites };
        if (next[name]) {
          delete next[name];
        } else {
          next[name] = true;
        }
        set({ favorites: next });
      },
      setFavorite: (name, favorite) => {
        const next = { ...get().favorites };
        if (favorite) {
          next[name] = true;
        } else {
          delete next[name];
        }
        set({ favorites: next });
      },
    }),
    {
      name: 'favorites',
      storage: createJSONStorage(() => lynxLocalStorage),
    },
  ),
);
