import {
  computed,
  DestroyRef,
  DOCUMENT,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import { LynxGlobalData } from '../data-flow/global-data';
import { screenViewport } from '../global-events/global-events';

/**
 * Which way round the page is: `'portrait'` when it's at least as tall as
 * it's wide, as Lynx's `@media (orientation: portrait)` decides, so a square
 * page is portrait in both.
 */
export type ViewportOrientation = 'portrait' | 'landscape';

/**
 * A size the host app sent: a positive number, or the string Lynx Explorer
 * passes for a query parameter of the bundle URL (`?viewportWidth=600`).
 * Anything else is no size.
 */
const sizeOf = (data: Record<string, unknown>, key: string): number | null => {
  const value = data[key];
  const size =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(size) && size > 0 ? size : null;
};

/**
 * The page's size and the app window's, in CSS pixels, as signals that follow
 * a phone folding or unfolding, a rotation, and a window being resized in
 * split screen.
 *
 * Lynx 4 lays a page out again at its new size by itself, so `%`, `vw`, `vh`
 * and `rpx` lengths adapt without code, and `@media` rules, Tailwind's
 * `md:` included, are matched again at the new size, though a `display` in
 * one is unreliable on Lynx 4.1. Read these to change what's on the screen
 * rather than how big it is, such as showing a list and its details side by
 * side once the page is wide enough.
 *
 * They come from the host app's global props, as Lynx's foldable guide
 * describes: `viewportWidth` and `viewportHeight` for the LynxView,
 * `screenWidth` and `screenHeight` for the window it's in. The apps
 * `ng build --platform` makes send all four, and send them again, before Lynx
 * lays the page out at the new size, whenever one changes. So a template that
 * reads them changes in the same frame as the layout.
 *
 * A host that doesn't send them, such as Lynx Explorer, and the web preview
 * still get a page size that follows: the window's `resize` event, which
 * fires once Lynx has laid the page out at its new size (`innerWidth` and
 * `innerHeight`). The window's size then stays the screen's, from Lynx's
 * `SystemInfo`, which Lynx sets once when the page starts.
 *
 * {@link LynxSystemInfo}'s `screenWidth` and `screenHeight` are that
 * `SystemInfo`, so they don't follow a fold. Read these instead.
 *
 * @usageNotes
 * ```typescript
 * const viewport = inject(LynxViewport);
 *
 * // A list beside its details on an unfolded phone or a tablet.
 * const twoPane = computed(() => viewport.width() >= 600);
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxViewport {
  readonly #globalData = inject(LynxGlobalData);
  /**
   * The page's size as the window's `resize` event last reported it: what a
   * host that sends no `viewportWidth` and `viewportHeight` leaves to go by.
   */
  readonly #measured = signal(
    measuredSize(inject(DOCUMENT, { optional: true })),
  );

  constructor() {
    // The `document` is the runtime's own (`DOCUMENT`, from provideRenderer),
    // whose window hears `resize` from the page natively and from the
    // `<lynx-view>` on the web. Optional, as a unit test may have none.
    // Listened to whether or not the host sends the sizes, which can first
    // arrive after this is made: the event fires only when the page changes
    // size, and costs a read of innerWidth and innerHeight then.
    const document = inject(DOCUMENT, { optional: true });
    const view = document?.defaultView;
    if (view && typeof view.addEventListener === 'function') {
      const update = () => this.#measured.set(measuredSize(document));
      view.addEventListener('resize', update);
      inject(DestroyRef).onDestroy(() =>
        view.removeEventListener('resize', update),
      );
    }
  }

  /**
   * The page's width in CSS pixels: the LynxView's, which is what `100vw`,
   * a page-wide `100%` and `@media (width …)` measure against.
   */
  readonly width: Signal<number> = computed(
    () => this.#prop('viewportWidth') ?? this.#measured().width,
  );

  /**
   * The page's height in CSS pixels: the LynxView's. On Android it's shorter
   * while the keyboard is open, since the shell makes room for it there; on
   * iOS the keyboard covers the page instead.
   */
  readonly height: Signal<number> = computed(
    () => this.#prop('viewportHeight') ?? this.#measured().height,
  );

  /**
   * The width of the app's window in CSS pixels, which `rpx` lengths are a
   * 750th of. The whole screen, unless the app shares it with another in
   * split screen, or is folded onto a phone's outer screen.
   */
  readonly screenWidth: Signal<number> = computed(
    () => this.#prop('screenWidth') ?? (screenViewport().width || this.width()),
  );

  /**
   * The height of the app's window in CSS pixels. See
   * {@link LynxViewport.screenWidth}.
   */
  readonly screenHeight: Signal<number> = computed(
    () =>
      this.#prop('screenHeight') ?? (screenViewport().height || this.height()),
  );

  /**
   * `'portrait'` while the page is at least as tall as it's wide, otherwise
   * `'landscape'`: the page's shape, as `@media (orientation)` has it, not
   * the phone's. An unfolded phone held upright can be landscape.
   */
  readonly orientation: Signal<ViewportOrientation> = computed(() =>
    this.height() >= this.width() ? 'portrait' : 'landscape',
  );

  #prop(key: string): number | null {
    return sizeOf(
      this.#globalData.globalData() as Record<string, unknown>,
      key,
    );
  }
}

/**
 * The page's size, from its window's `innerWidth` and `innerHeight`: the
 * LynxView's once Lynx has laid it out, and the screen's before (see
 * global-events/window.ts). The screen's where the runtime has no window.
 */
const measuredSize = (
  document: Document | null,
): { width: number; height: number } => {
  const view = document?.defaultView as
    | { innerWidth?: number; innerHeight?: number }
    | null
    | undefined;
  const width = view?.innerWidth;
  const height = view?.innerHeight;
  return typeof width === 'number' && typeof height === 'number'
    ? { width, height }
    : screenViewport();
};
