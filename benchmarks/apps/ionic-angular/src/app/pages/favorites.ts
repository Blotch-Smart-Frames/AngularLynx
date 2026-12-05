import { Component, computed, inject } from '@angular/core';
import { IonContent } from '@ionic/angular';
import { PokemonList } from '../components/pokemon-list';
import { Favorites } from '../data/favorites';
import { pokemonFromId } from '../data/pokemon';

/** The reference's (tabs)/favorites: the saved ids, each row fetching its own name. */
@Component({
  selector: 'app-favorites',
  imports: [IonContent, PokemonList],
  template: `
    <ion-content [scrollY]="false">
      <app-pokemon-list
        headerText="Favorites"
        emptyMessage="No favorite Pokémon saved"
        [data]="pokemon()"
      />
    </ion-content>
  `,
})
export class FavoritesPage {
  readonly #favorites = inject(Favorites);
  protected readonly pokemon = computed(() =>
    this.#favorites.ids().map(pokemonFromId),
  );
}
