import { Component, NO_ERRORS_SCHEMA, computed, inject } from '@angular/core';
import { PokemonList } from '../components/pokemon-list';
import { Favorites } from '../data/favorites';
import { pokemonFromId } from '../data/pokemon';

/** The reference's (tabs)/favorites: the saved ids, each row fetching its own name. */
@Component({
  selector: 'app-favorites',
  imports: [PokemonList],
  schemas: [NO_ERRORS_SCHEMA],
  template: `
    <app-pokemon-list
      headerText="Favorites"
      emptyMessage="No favorite Pokémon saved"
      [data]="pokemon()"
    />
  `,
})
export class FavoritesPage {
  readonly #favorites = inject(Favorites);
  protected readonly pokemon = computed(() =>
    this.#favorites.ids().map(pokemonFromId),
  );
}
