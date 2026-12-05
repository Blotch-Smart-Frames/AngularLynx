import {
  Component,
  NO_ERRORS_SCHEMA,
  computed,
  inject,
  input,
} from '@angular/core';
import { Favorites } from '../data/favorites';

let lastTap: { readonly pokemonId: string; readonly at: number } | undefined;

/**
 * Whether this Pokémon's heart was tapped a moment ago. NativeScript lets every gesture recognizer
 * under a finger fire together (its delegate recognizes them simultaneously), so a tap on the heart
 * is a tap on the card around it too, where React Native's innermost touchable takes the touch
 * alone. The card asks this to leave the heart's taps to the heart; it names its own Pokémon, so a
 * quick tap on another card still opens that one.
 */
export function heartTappedRecently(pokemonId: string): boolean {
  return lastTap?.pokemonId === pokemonId && Date.now() - lastTap.at < 250;
}

/**
 * The reference's FavoriteButton: a heart that toggles the Pokémon in the favorites store. The
 * hearts are the reference's SVGs, as template images in the asset catalog, tinted by the Image.
 */
@Component({
  selector: 'app-favorite-button',
  schemas: [NO_ERRORS_SCHEMA],
  template: `
    <Image
      [src]="favorite() ? 'res://heart_solid' : 'res://heart'"
      [tintColor]="favorite() ? '#E53935' : '#9E9E9E'"
      [width]="size()"
      [height]="size()"
      [automationText]="testID()"
      [accessibilityLabel]="
        favorite() ? 'Remove from favorites' : 'Add to favorites'
      "
      (tap)="toggle()"
    ></Image>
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

  protected toggle(): void {
    lastTap = { pokemonId: this.pokemonId(), at: Date.now() };
    this.favorites.toggle(this.pokemonId());
  }
}
