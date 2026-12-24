import { setPointerEventParts } from './optional-pointer-events';
import { pointerEventFor, PointerEventSource } from './pointer-events';

/**
 * @internal Brings in pointer events, with the mouse events that say a
 * pointer is over an element (see optional-pointer-events.ts). The build
 * calls it at the top of every main-thread module that names one, as a
 * template's `(pointerdown)` does, or that defers on hover, which listens
 * for `mouseenter`. Calling it again changes nothing.
 *
 * On Lynx for Web an element's listeners go to its DOM element, which has the
 * browser's own pointer events, so there it does nothing and the build drops
 * the runtime's.
 */
export const ɵenablePointerEvents = (): void => {
  if (__WEB__) return;
  setPointerEventParts({
    source: (host) => new PointerEventSource(host),
    event: pointerEventFor,
  });
};
