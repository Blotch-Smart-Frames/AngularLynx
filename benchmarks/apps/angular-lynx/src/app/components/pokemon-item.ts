import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

import placeholder from '../../assets/pokemon-logo.png';
import { SENTINEL_ROW } from '../data/bench';
import { pokedexBench } from '../data/bench-screen';
import { typeColor } from '../data/colors';
import { type Pokemon, capitalize, dexNumber } from '../data/pokemon';
import { PokemonDetails } from '../data/pokemon-details';
import { FavoriteButton } from './favorite-button';

/**
 * The row marker's color on a `pokedex` launch, or null: read once, as the
 * module loads, so a row pays nothing for it.
 */
const ROW_MARKER = pokedexBench() ? SENTINEL_ROW : null;

/**
 * A row of the list (PokemonItem in the original): the sprite, the number and
 * name, a dot for each of the Pokémon's types, and the heart. Each row
 * fetches its own Pokémon's detail for the types, as the original does.
 *
 * `*lynxListFor` reuses a row scrolled away for the one scrolled to, so
 * everything it shows is derived from its inputs.
 */
@Component({
  selector: 'app-pokemon-item',
  imports: [LYNX_ELEMENTS, FavoriteButton],
  template: `
    <!-- The original's TouchableOpacity: dims to 0.2 while pressed. Lynx has
         no :active, so the press comes from touch events. -->
    <view
      class="card"
      [style.opacity]="pressing() ? 0.2 : 1"
      (bindtap)="open()"
      (bindtouchstart)="pressing.set(true)"
      (bindtouchend)="pressing.set(false)"
      (bindtouchcancel)="pressing.set(false)"
    >
      @if (marker) {
        <!-- The probe's row marker, on a benchmark launch that measures
             how much of the list is blank (data/bench-screen.ts). -->
        <view class="marker" [style.background-color]="marker"></view>
      }
      <view class="image">
        <image
          class="sprite"
          mode="aspectFit"
          [src]="pokemon().imageUrl ?? undefined"
          [placeholder]="placeholder"
        />
      </view>
      <view class="info">
        <text class="name" [text-maxline]="1"
          >{{ index() + 1 }}. {{ name() }}</text
        >
        <text class="subtitle" [text-maxline]="1">{{ number() }}</text>
      </view>
      <view class="trailing">
        @if (types(); as types) {
          <view class="dots">
            @for (type of types; track type) {
              <view
                class="dot"
                [attr.accessibility-label]="type"
                [style.background-color]="color(type)"
              ></view>
            }
          </view>
        }
        <app-favorite-button [pokemonId]="pokemon().id" [size]="20" />
      </view>
    </view>
  `,
  styles: `
    .card {
      display: flex;
      flex-direction: row;
      align-items: center;
      padding: 16px;
      border-radius: 4px;
      background-color: #fff;
      border: 1px solid #e3e3e3;
    }
    .marker {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 1px;
    }
    .image {
      display: flex;
      width: 64px;
      height: 64px;
      justify-content: center;
      align-items: center;
      margin-right: 12px;
      border-radius: 8px;
      border: 1px solid #e3e3e3;
    }
    .sprite {
      width: 56px;
      height: 56px;
    }
    .info {
      display: flex;
      flex-direction: column;
      flex: 1;
      gap: 4px;
    }
    .name {
      font-size: 16px;
      font-weight: 600;
      color: #1a1a1a;
      text-overflow: ellipsis;
    }
    .subtitle {
      font-size: 12px;
      color: #9e9e9e;
      text-overflow: ellipsis;
    }
    .trailing {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 8px;
      margin-left: 8px;
    }
    .dots {
      display: flex;
      flex-direction: row;
      gap: 4px;
    }
    .dot {
      width: 20px;
      height: 20px;
      border-radius: 10px;
    }
  `,
})
export class PokemonItem {
  readonly pokemon = input.required<Pokemon>();
  readonly index = input.required<number>();

  readonly #router = inject(Router);
  readonly #details = inject(PokemonDetails);

  protected readonly placeholder = placeholder;
  protected readonly marker = ROW_MARKER;
  protected readonly pressing = signal(false);
  protected readonly color = typeColor;

  /**
   * This row's Pokémon's detail, fetched once per id. Its state is read in a
   * computed of its own (see PokemonDetails.get()).
   */
  readonly #entry = computed(() => this.#details.get(this.pokemon().id));
  readonly #detail = computed(() => this.#entry()());

  protected readonly types = computed(() => {
    const detail = this.#detail();
    return detail.status === 'success' ? detail.data.types : null;
  });

  // A favorite's row has no name until its detail arrives.
  protected readonly name = computed(() => {
    const detail = this.#detail();
    return capitalize(
      this.pokemon().name ||
        (detail.status === 'success' ? detail.data.name : ''),
    );
  });

  protected readonly number = computed(() => dexNumber(this.pokemon().id));

  /** Opens the detail sheet over the tabs (the `sheet` outlet). */
  protected open(): void {
    void this.#router.navigate([
      { outlets: { sheet: ['pokemon', this.pokemon().id] } },
    ]);
  }
}
