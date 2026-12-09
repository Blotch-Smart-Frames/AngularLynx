import { Injectable, signal, type Signal } from '@angular/core';

/**
 * How far up the on-screen keyboard reaches, in px: what
 * {@link LynxKeyboard.height} reads. It lives here rather than in the
 * service, as the color scheme does (see color-scheme.ts), because the
 * elements that feed it are made by the document, outside any injector, and
 * the device has one keyboard whichever app's field brought it up. It goes
 * back to 0 when that field is destroyed, or the app is (see
 * keyboardAppDestroyed).
 */
const height = signal(0);

/**
 * The field the keyboard last reported a height to, while it reaches up.
 * Its 0 puts the height back to 0, and so does its removal (see
 * keyboardFieldRemoved). Another field's 0 doesn't: focus moving from one
 * field to another can bring the new field's height before the old one's 0.
 */
let field: object | null = null;

type KeyboardSystemInfo = { platform?: string; pixelRatio?: number };

const systemInfo = (): KeyboardSystemInfo | undefined =>
  (typeof lynx !== 'undefined'
    ? (lynx as { SystemInfo?: KeyboardSystemInfo }).SystemInfo
    : undefined) ??
  (typeof SystemInfo !== 'undefined'
    ? (SystemInfo as KeyboardSystemInfo)
    : undefined);

/**
 * The keyboard's height in px, from what a field's `keyboardheightchange`
 * reports. iOS sends points, which are px. Android sends physical pixels,
 * so they're divided by the screen's pixel ratio.
 */
const toPx = (reported: number): number => {
  const info = systemInfo();
  const px =
    info?.platform === 'Android' ? reported / (info.pixelRatio || 1) : reported;
  return Math.max(0, px);
};

/**
 * Notes what a field's `keyboardheightchange` reported (see
 * listenForKeyboard).
 */
const noteKeyboardHeight = (from: object, reported: number): void => {
  const px = toPx(reported);
  if (px > 0) {
    field = from;
    height.set(px);
  } else if (field === from || field === null) {
    field = null;
    height.set(0);
  }
};

/** An element that can listen to its own events, as LynxElement does. */
type ListeningElement = {
  addEventListener(
    name: string,
    listener: (event: { detail?: { height?: number } }) => void,
  ): void;
};

/**
 * @internal Has a new `<input>` or `<textarea>` report the keyboard's
 * height to {@link LynxKeyboard} (see LynxDocument's createElement). Lynx
 * tells only the field that has the focus how tall the keyboard is, with
 * `keyboardheightchange`, and sends a field's events only to a handler, so
 * every field listens, whether the app does or not.
 */
export const listenForKeyboard = (element: ListeningElement): void => {
  element.addEventListener('bindkeyboardheightchange', (event) =>
    noteKeyboardHeight(element, event.detail?.height ?? 0),
  );
};

/**
 * @internal A field's native element left the page (see LynxElement's
 * #markPaintingDead). The keyboard goes with the field that had it, which
 * then reports nothing more, so the height goes back to 0.
 */
export const keyboardFieldRemoved = (element: object): void => {
  if (element !== field) return;
  field = null;
  height.set(0);
};

/**
 * @internal An app is torn down, and its fields with it (see
 * provideRenderer). Destroying an app queues its elements' removals for a
 * flush that never comes, so the field that had the keyboard isn't released
 * (see keyboardFieldRemoved): the height is put back here, or the next app
 * on the page (a spec's) would start with it. It runs for every app, whether
 * or not anything injected LynxKeyboard, since every field reports the
 * keyboard.
 */
export const keyboardAppDestroyed = (): void => {
  field = null;
  height.set(0);
};

/**
 * How tall the on-screen keyboard is, as a signal any part of a screen can
 * read: a footer pinned to the bottom edge (a chat's message box, a form's
 * Save bar) rises clear of it, whichever field has the keyboard.
 *
 * Every `<input>` and `<textarea>` reports it, including the ones inside
 * `ui-input`, `ui-textarea` and `ui-search-field`, with no code in the app.
 * Lynx tells only the field with the focus, with its `keyboardheightchange`
 * event, which an app can still bind as well.
 *
 * ```ts
 * readonly #keyboard = inject(LynxKeyboard);
 *
 * protected readonly footerPadding = computed(() => {
 *   const height = this.#keyboard.height();
 *   return height > 0
 *     ? `${height + 8}px`
 *     : 'calc(env(safe-area-inset-bottom) + 8px)';
 * });
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxKeyboard {
  /**
   * How far up the keyboard reaches, in px, and `0` while it's away. Lynx
   * measures it differently on each platform:
   *
   * - **iOS:** from the bottom edge of the window.
   * - **Android:** from the bottom edge of the Lynx view. The apps
   *   `ng build --platform android` makes shrink their window above the
   *   keyboard, so there it's `0` once the window has: the keyboard covers
   *   none of the app, whose bottom edge is already above it.
   * - **Web preview:** always `0`. Lynx for Web's fields report no keyboard.
   *
   * It goes back to `0` when the keyboard hides, and when the field that
   * had it leaves the page.
   */
  readonly height: Signal<number> = height.asReadonly();
}
