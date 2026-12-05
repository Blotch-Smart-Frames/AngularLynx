import { Component, computed, inject, input } from '@angular/core';
import { Pressable } from '@ng-native/components';
import { NgIcon } from '@ng-native/icons';
import { Favorites } from '../data/favorites.ts';
import { HEART, HEART_SOLID } from '../icons.ts';

/** The reference's FavoriteButton: a heart that toggles the Pokémon in the favorites store. */
@Component({
  selector: 'app-favorite-button',
  imports: [NgIcon, Pressable],
  template: `
    <pressable
      [hitSlop]="8"
      [testID]="testID()"
      [accessibilityLabel]="
        favorite() ? 'Remove from favorites' : 'Add to favorites'
      "
      (press)="favorites.toggle(pokemonId())"
    >
      <ng-icon
        [svg]="favorite() ? heartSolid : heart"
        [size]="size()"
        [color]="favorite() ? '#E53935' : '#9E9E9E'"
      />
    </pressable>
  `,
})
export class FavoriteButton {
  readonly pokemonId = input.required<string>();
  readonly size = input(20);
  readonly testID = input<string>();

  protected readonly favorites = inject(Favorites);
  protected readonly favorite = computed(() =>
    this.favorites.has(this.pokemonId()),
  );
  protected readonly heart = HEART;
  protected readonly heartSolid = HEART_SOLID;
}
