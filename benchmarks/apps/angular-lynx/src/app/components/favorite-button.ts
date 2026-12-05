import { Component, computed, inject, input } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

import { Colors } from '../data/colors';
import { Favorites } from '../data/favorites';
import { icon } from '../data/icons';

// The two drawings a button shows, made once rather than per row.
const HEART = icon('heart', Colors.textSecondary);
const HEART_SOLID = icon('heartSolid', Colors.favorite);

/**
 * The heart that adds a Pokémon to the favorites or takes it out
 * (FavoriteButton in the original): outlined gray, or solid red.
 */
@Component({
  selector: 'app-favorite-button',
  imports: [LYNX_ELEMENTS],
  template: `
    <!-- catchtap: the tap stays here, so a row's heart doesn't also open the
         row's detail. hit-slop is the original's hitSlop of 8. -->
    <view
      hit-slop="8px"
      accessibility-element="true"
      accessibility-traits="button"
      [attr.accessibility-label]="
        favorite() ? 'Remove from favorites' : 'Add to favorites'
      "
      (catchtap)="toggle()"
    >
      <svg
        [attr.content]="favorite() ? heartSolid : heart"
        [style.width.px]="size()"
        [style.height.px]="size()"
      />
    </view>
  `,
})
export class FavoriteButton {
  readonly pokemonId = input.required<string>();
  readonly size = input(20);

  readonly #favorites = inject(Favorites);

  protected readonly heart = HEART;
  protected readonly heartSolid = HEART_SOLID;
  protected readonly favorite = computed(() =>
    this.#favorites.isFavorite(this.pokemonId()),
  );

  protected toggle(): void {
    this.#favorites.toggle(this.pokemonId());
  }
}
