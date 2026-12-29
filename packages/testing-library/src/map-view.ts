import { fireEvent } from './fire-event.js';

/** What the runtime asks about `<map-view>`, named as the shells name it. */
const MODULE = 'AngularLynxMap';

/**
 * Has the environment's main thread answer for the shells' map module as an
 * app with angular.json's `map` does, so the runtime makes a `<map-view>`
 * element rather than the empty view of a host without one. Other modules
 * answer as they did.
 *
 * It runs each time the environment injects the main thread's globals,
 * which give it a new `lynx`.
 */
export const answerMapOnMainThread = (threadGlobals: {
  lynx?: { module?: (name: string) => unknown };
}): void => {
  const { lynx } = threadGlobals;
  if (!lynx) return;
  const otherModule = lynx.module;
  lynx.module = (name: string) =>
    name === MODULE
      ? {
          invoke: (method: string) =>
            method === 'element' ? { available: true } : undefined,
        }
      : otherModule?.(name);
};

/**
 * Taps the marker with this `id` on a `<map-view>`, as a finger or a screen
 * reader does: the map's `(bindmarkertap)` hears it. It fails if the map's
 * `markers` have none with that `id`, as a person couldn't tap it either.
 *
 * @param map - The `<map-view>`.
 * @param id - The marker's `id`.
 */
export const tapMapMarker = (map: Element, id: string): void => {
  // The environment keeps an attribute that isn't text as JSON.
  const markers = JSON.parse(map.getAttribute('markers') ?? '[]') as {
    readonly id: string;
  }[];
  if (!markers.some((marker) => marker.id === id)) {
    const ids = markers.map((marker) => marker.id);
    throw new Error(
      `tapMapMarker() found no marker '${id}' on the map. ${
        ids.length > 0 ? `It has: ${ids.join(', ')}.` : 'It has none.'
      }`,
    );
  }
  fireEvent(
    map,
    new CustomEvent('bindEvent:markertap', { detail: { id }, bubbles: false }),
  );
};
