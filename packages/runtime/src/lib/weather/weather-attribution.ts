import {
  Component,
  computed,
  ErrorHandler,
  inject,
  input,
  signal,
} from '@angular/core';
import { LynxLinking } from '../linking/linking';
import { LynxImage } from '../lynx-elements/image';
import { LynxText } from '../lynx-elements/text';
import { LynxTheme } from '../theme/theme';
import type { ImageLoadDetail } from '../types/element-events';
import type { WeatherForecast } from './weather.types';

/** The logo's height, in px: the one Apple's files are drawn for. */
const LOGO_HEIGHT = 14;

/**
 * How many times wider than high the logo is, until its file says: the
 * English one's.
 */
const LOGO_RATIO = 5.5;

/**
 * Whose weather the app shows: the weather service's logo, and a link to the
 * other sources of its data, which open in the browser over the app. Apple
 * asks for both wherever its weather is shown, so put one next to it:
 *
 * ```html
 * <lynx-weather-attribution [forecast]="forecast" />
 * ```
 *
 * The logo follows the app's light or dark appearance and its language, and
 * is the service's name as text where it can't be loaded. A screen reader
 * reads it all as one link.
 *
 * To draw your own instead, use the forecast's `attribution`.
 */
@Component({
  selector: 'lynx-weather-attribution',
  imports: [LynxImage, LynxText],
  template: `
    @if (logo(); as src) {
      <image
        mode="aspectFit"
        [src]="src"
        [style.height.px]="logoHeight"
        [style.width.px]="logoHeight * ratio()"
        [accessibility-element]="false"
        (bindload)="onLogo($event.detail)"
        (binderror)="failed.set(src)"
      />
    } @else {
      <text
        [class]="textClass()"
        [style]="textStyle()"
        [accessibility-element]="false"
        >{{ attribution().serviceName }}</text
      >
    }
    <text
      [class]="textClass()"
      [style]="linkStyle()"
      [accessibility-element]="false"
      >{{ label() }}</text
    >
  `,
  host: {
    // As high as a finger needs, since all of it is the link.
    style:
      'display: flex; flex-direction: row; align-items: center; min-height: 44px; column-gap: 8px;',
    // A view of its own on Android. Lynx draws an element without one into its
    // parent, label and all, whatever it listens to: TalkBack finds nothing
    // there if it was turned on after the screen was built, nor does a UI
    // test.
    flatten: 'false',
    'accessibility-element': 'true',
    'accessibility-traits': 'link',
    '[attr.accessibility-label]': 'name()',
    '(bindtap)': 'open()',
  },
})
export class LynxWeatherAttribution {
  /** The forecast the app shows. */
  readonly forecast = input.required<Pick<WeatherForecast, 'attribution'>>();

  /** The link's text, for an app in another language. */
  readonly label = input('Other data sources');

  /**
   * Classes for the text. Without them it's small, and black or white to
   * match the app's appearance.
   */
  readonly textClass = input('');

  protected readonly logoHeight = LOGO_HEIGHT;
  protected readonly ratio = signal(LOGO_RATIO);
  /** The logo that couldn't be loaded, if one couldn't. */
  protected readonly failed = signal<string | undefined>(undefined);

  readonly #theme = inject(LynxTheme);
  readonly #linking = inject(LynxLinking);
  readonly #errors = inject(ErrorHandler);

  protected readonly attribution = computed(() => this.forecast().attribution);

  protected readonly logo = computed(() => {
    const { logoLight, logoDark } = this.attribution();
    const logo = this.#theme.appearance() === 'dark' ? logoDark : logoLight;
    return logo === this.failed() ? undefined : logo;
  });

  protected readonly name = computed(
    () => `${this.attribution().serviceName}, ${this.label()}`,
  );

  protected readonly textStyle = computed(() => {
    // An inline style would win over the classes.
    if (this.textClass() !== '') return '';
    const color = this.#theme.appearance() === 'dark' ? '#ffffff' : '#000000';
    return `font-size: 12px; color: ${color};`;
  });

  /** The link's text is underlined, as a link in the middle of an app is. */
  protected readonly linkStyle = computed(() => {
    const style = this.textStyle();
    return style && `${style} text-decoration: underline;`;
  });

  /**
   * Gives the logo its own shape: in some languages it's half as wide.
   */
  protected onLogo({ width, height }: ImageLoadDetail): void {
    if (width > 0 && height > 0) this.ratio.set(width / height);
  }

  protected open(): void {
    this.#linking
      .openInApp(this.attribution().legalUrl)
      .catch((error: unknown) => this.#errors.handleError(error));
  }
}
