import type {
  PointerEventHost,
  pointerEventFor,
  PointerEventSource,
} from './pointer-events';

/**
 * The code that makes pointer events, which only some apps need: the source
 * that turns an element's touches into them, and the event the document gets
 * for a touch anywhere (pointer-events.ts).
 *
 * `ɵenablePointerEvents()` sets it (enable-pointer-events.ts), and the build
 * calls that at the top of every main-thread module that names a pointer
 * event, as a template's `(pointerdown)` or a library's
 * `addEventListener('pointermove', …)` does. Until then it's null, so it
 * isn't in the main-thread script of an app that never listens for one:
 * PrimJS reads that script whole as it loads it (#707).
 */
export type PointerEventParts = {
  /** Makes an element's source of pointer events. */
  readonly source: (host: PointerEventHost) => PointerEventSource;
  /** Makes one pointer event from a touch. */
  readonly event: typeof pointerEventFor;
};

let parts: PointerEventParts | null = null;

/** Whether the console has said that the code was left out. */
let warned = false;

export const setPointerEventParts = (
  newParts: PointerEventParts | null,
): void => {
  parts = newParts;
  warned = false;
};

/**
 * The code that makes pointer events, or null without it: then a listener
 * for one hears nothing, and the console says so once. Only a name the app
 * builds at runtime gets there, since one written out brings the code in.
 *
 * @param name - The event listened for.
 */
export const pointerEventParts = (name: string): PointerEventParts | null => {
  if (!parts && !warned) {
    warned = true;
    console.warn(
      `[angular-lynx] Something listens for ${name}, but the build includes pointer events only when a module names one, and none did, so the listener won't run. Write the event's name out, or call ɵenablePointerEvents() from @blotch/angular-lynx before listening for it.`,
    );
  }
  return parts;
};
