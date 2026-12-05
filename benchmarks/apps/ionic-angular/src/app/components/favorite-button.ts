import { Component, computed, inject, input } from '@angular/core';
import { IonIcon } from '@ionic/angular';
import { Favorites } from '../data/favorites';

/** The reference's FavoriteButton: a heart that toggles the Pokémon in the favorites store. */
@Component({
  selector: 'app-favorite-button',
  imports: [IonIcon],
  template: `
    <button
      type="button"
      [attr.data-testid]="testID()"
      [attr.aria-label]="
        favorite() ? 'Remove from favorites' : 'Add to favorites'
      "
      (click)="toggle($event)"
    >
      <ion-icon
        [src]="
          favorite() ? 'assets/icons/heart-solid.svg' : 'assets/icons/heart.svg'
        "
        [style.font-size.px]="size()"
        [style.color]="favorite() ? '#E53935' : '#9E9E9E'"
      />
    </button>
  `,
  styles: `
    button {
      display: flex;
      /* The reference's hitSlop of 8. */
      margin: -8px;
      padding: 8px;
      border: 0;
      background: none;
    }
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

  protected toggle(event: Event): void {
    // The heart sits in the row, whose tap opens the detail.
    event.stopPropagation();
    this.favorites.toggle(this.pokemonId());
  }
}
