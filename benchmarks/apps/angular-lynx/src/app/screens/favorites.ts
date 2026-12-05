import { Component, computed, inject } from '@angular/core';

import { PokemonList } from '../components/pokemon-list';
import { TabScreenFrame } from '../components/tab-screen-frame';
import { Favorites } from '../data/favorites';
import { pokemonFromId } from '../data/pokemon';

/**
 * The Favorites tab: the favorited Pokémon, each row fetching its detail
 * for its name.
 */
@Component({
  selector: 'app-favorites',
  imports: [PokemonList, TabScreenFrame],
  template: `
    <app-tab-screen-frame>
      <app-pokemon-list
        headerText="Favorites"
        [data]="pokemon()"
        [emptyState]="{ message: 'No favorite Pokémon saved' }"
      />
    </app-tab-screen-frame>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
    }
  `,
})
export class FavoritesScreen {
  readonly #favorites = inject(Favorites);
  protected readonly pokemon = computed(() =>
    this.#favorites.ids().map(pokemonFromId),
  );
}
