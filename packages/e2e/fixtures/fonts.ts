import { Component, computed, inject, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxFont } from '@blotch/angular-lynx';

/**
 * A font whose only letter, M, is a quarter as wide as the text's size. The
 * app's `@font-face` font (packaged.ttf) has the same letter at twice the
 * size, so a text's width says which font drew it, or that neither did.
 */
const NARROW_FONT =
  'data:font/ttf;base64,AAEAAAAKAIAAAwAgT1MvMkUtQuMAAAEoAAAAYGNtYXAADACgAAABkAAAADRnbHlmcRbH0AAAAcwAAAAwaGVhZGAQQ5wAAACsAAAANmhoZWEEHABmAAAA5AAAACRobXR4ASwAMgAAAYgAAAAGbG9jYQAYAAwAAAHEAAAABm1heHAABAAGAAABCAAAACBuYW1lA5Mb5gAAAfwAAABwcG9zdAA0AAAAAAJsAAAAJgABAAAAAQAAZoHFfV8PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAyAAAAyAK8AAAAAwACAAAAAAAAAAEAAAMg/zgAAAD6ADIAMgDIAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwD6AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAAE0ATQMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAAA+gAyADIAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAATf//AAAATf///7QAAQAAAAAAAAAMABgAAAABADIAAADIArwAAwAAMxEzETKWArz9RAABADIAAADIArwAAwAAMxEzETKWArz9RAAAAAYATgADAAEECQABABIAAAADAAEECQACAA4AEgADAAEECQADABIAAAADAAEECQAEABIAAAADAAEECQAFAAIAIAADAAEECQAGABIAAABFADIARQBOAGEAcgByAG8AdwBSAGUAZwB1AGwAYQByADEAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAMAAA';

/**
 * The same letter in a font of another name, for a family only addFont() has.
 * Lynx keeps the fonts it has loaded by their data, so NARROW_FONT under a
 * second family could be there already, and hide a text that isn't drawn again
 * once its font has loaded.
 */
const OWN_FONT =
  'data:font/ttf;base64,AAEAAAAKAIAAAwAgT1MvMkUtQuMAAAEoAAAAYGNtYXAADACgAAABkAAAADRnbHlmcRbH0AAAAcwAAAAwaGVhZGAQQ5wAAACsAAAANmhoZWEEHABmAAAA5AAAACRobXR4ASwAMgAAAYgAAAAGbG9jYQAYAAwAAAHEAAAABm1heHAABAAGAAABCAAAACBuYW1lAuobJgAAAfwAAABqcG9zdAA0AAAAAAJoAAAAJgABAAAAAQAAZ9PHB18PPPUAAwPoAAAAAAAAAAAAAAAAAAAAAAAyAAAAyAK8AAAAAwACAAAAAAAAAAEAAAMg/zgAAAD6ADIAMgDIAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwD6AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAAE0ATQMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAAA+gAyADIAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAATf//AAAATf///7QAAQAAAAAAAAAMABgAAAABADIAAADIArwAAwAAMxEzETKWArz9RAABADIAAADIArwAAwAAMxEzETKWArz9RAAAAAYATgADAAEECQABAAwAAAADAAEECQACAA4ADAADAAEECQADAAwAAAADAAEECQAEAAwAAAADAAEECQAFAAIAGgADAAEECQAGAAwAAABFADIARQBPAHcAbgBSAGUAZwB1AGwAYQByADEAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAwAAA=';

/**
 * Which font drew "MM" at 40px, by its width: 160px, 20px, or about 66px.
 */
const fontOf = (width: number): string =>
  width === 0
    ? '…'
    : width > 120
      ? 'packaged'
      : width < 40
        ? 'added'
        : 'system';

/**
 * E2E fixture for LynxFont.addFont() with a family the app's `@font-face`
 * rules use too (issue #1668). The harness puts packaged.ttf in the app and
 * declares it as "E2E Font" in src/styles.css, so the build packages it and
 * the shells register it before the first screen.
 *
 * "Fonts" shows which font drew the page's first text. A tap adds the narrow
 * font under the same name, and once addFont() resolves, shows a second text
 * and the font that drew it: `Fonts: packaged, then added`. On Android the
 * packaged font used to win. On iOS the second text stays in it (issue #1699),
 * so fonts.yaml is marked as a known failure there. The two texts are the same
 * on purpose: Lynx for Android keeps the layouts of texts it has drawn and
 * hands them to a text with the same content and style, old font included.
 *
 * The tap adds a font with a family name of its own too, which the docs say to
 * use, and shows a text in it with the second one: `, own added`.
 *
 * It covers the screen, like websocket.ts, and is opened from the places
 * page's "Open fonts": the pages under the counter page have no room left.
 */
@Component({
  selector: 'app-fonts',
  imports: [LYNX_ELEMENTS],
  styles: `
    .sample {
      font-family: 'E2E Font';
      font-size: 40px;
      align-self: flex-start;
    }
    .own {
      font-family: 'E2E Own';
    }
  `,
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false" (bindtap)="replace()">Fonts: {{ fonts() }}</text>
      <text class="sample" (bindlayoutchange)="first.set($event.detail.width)"
        >MM</text
      >
      @if (added()) {
        <text
          class="sample"
          (bindlayoutchange)="second.set($event.detail.width)"
          >MM</text
        >
        <text
          class="sample own"
          (bindlayoutchange)="own.set($event.detail.width)"
          >MM</text
        >
      }
    </view>
  `,
})
export class FontsRoute {
  readonly #fonts = inject(LynxFont);
  readonly first = signal(0);
  readonly second = signal(0);
  readonly own = signal(0);
  readonly added = signal(false);
  readonly #failure = signal('');
  /** What drew the first text when the font was added, or draws it now. */
  readonly #before = signal('');
  readonly fonts = computed(() => {
    if (this.#failure()) return this.#failure();
    const before = this.#before() || fontOf(this.first());
    return this.added()
      ? `${before}, then ${fontOf(this.second())}, own ${fontOf(this.own())}`
      : before;
  });

  replace(): void {
    // Kept, so the line says what the first text was drawn in before this.
    this.#before.set(fontOf(this.first()));
    Promise.all([
      this.#fonts.addFont({
        fontFamily: 'E2E Font',
        src: `url("${NARROW_FONT}")`,
      }),
      this.#fonts.addFont({
        fontFamily: 'E2E Own',
        src: `url("${OWN_FONT}")`,
      }),
    ]).then(
      () => this.added.set(true),
      (error: Error) => this.#failure.set(error.message),
    );
  }
}
