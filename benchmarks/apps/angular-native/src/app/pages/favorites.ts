import { Component, computed, inject } from '@angular/core';
import { PokemonList } from '../components/pokemon-list.ts';
import { TabScreenFrame } from '../components/tab-screen-frame.ts';
import { Favorites } from '../data/favorites.ts';
import { pokemonFromId } from '../data/pokemon.ts';

/** The reference's (tabs)/favorites: the saved ids, each row fetching its own name. */
@Component({
  selector: 'app-favorites',
  imports: [PokemonList, TabScreenFrame],
  host: { style: 'flex: 1' },
  template: `
    <app-tab-screen-frame>
      <app-pokemon-list
        headerText="Favorites"
        emptyMessage="No favorite Pokémon saved"
        [data]="pokemon()"
      />
    </app-tab-screen-frame>
  `,
})
export class FavoritesPage {
  readonly #favorites = inject(Favorites);
  protected readonly pokemon = computed(() =>
    this.#favorites.ids().map(pokemonFromId),
  );
}
