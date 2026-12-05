import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

type FavoritesStore = {
  favorites: Record<string, true>;
  toggle: (name: string) => void;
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
    }),
    {
      name: 'favorites',
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);
