import { Injectable, computed, inject, signal } from '@angular/core';
import { LynxLocalStorage } from '@blotch/angular-lynx';

const STORAGE_KEY = 'favorites';

/**
 * The favorited Pokémon ids, kept across launches in `LynxLocalStorage`, as
 * the original keeps its zustand store in AsyncStorage.
 *
 * They're a record keyed by id, as the original's are, so the Favorites tab
 * lists them in the same order: `Object.keys` puts integer keys in numeric
 * order, whatever order they were added in.
 */
@Injectable({ providedIn: 'root' })
export class Favorites {
  readonly #storage = inject(LynxLocalStorage);
  readonly #favorites = signal<Readonly<Record<string, true>>>({});

  readonly ids = computed(() => Object.keys(this.#favorites()));

  constructor() {
    // Read once, when something first asks about favorites. Storage is
    // asynchronous, as AsyncStorage is, so they show a moment after the
    // screen does, as zustand's persist middleware rehydrates them.
    void this.#storage
      .getItem<Record<string, true>>(STORAGE_KEY)
      .then((stored) => {
        // Merged over what's there, as zustand's persist middleware merges
        // what it rehydrates over the store's state.
        if (stored)
          this.#favorites.update((current) => ({ ...current, ...stored }));
      });
  }

  isFavorite(id: string): boolean {
    return this.#favorites()[id] === true;
  }

  toggle(id: string): void {
    const next = { ...this.#favorites() };
    if (next[id]) {
      delete next[id];
    } else {
      next[id] = true;
    }
    this.#favorites.set(next);
    void this.#storage.setItem(STORAGE_KEY, next);
  }
}
