import type { ElementRef } from '../../types/lynx';

/**
 * The shell's module that answers for `<map-view>` (`MapModule`). The native
 * builder keeps it, and the element beside it, only in an app whose
 * angular.json sets `map`.
 */
const MAP_MODULE = 'AngularLynxMap';

/**
 * Whether this host has the native map. Lynx gives a host without the module
 * (Lynx Explorer, an app built without `map`) no module, or one whose calls
 * answer nothing. Asked for each map rather than once: maps are few, and the
 * testing library takes the module away and back between tests.
 */
const shellHasMap = (): boolean => {
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return false;
  try {
    const module = (
      lynxGlobal.module as (
        name: string,
      ) => { invoke?: (method: string) => unknown } | undefined
    )(MAP_MODULE);
    const answer = module?.invoke?.('element') as
      | { available?: unknown }
      | null
      | undefined;
    return answer?.available === true;
  } catch {
    return false;
  }
};

/**
 * `<map-view>`: Lynx has none, so the native element is the shell's
 * (`MapView` on iOS, `MapUI` on Android). A host without it, such as Lynx
 * Explorer or the web preview, gets an empty view of the same size: on
 * Android an element nothing is registered for stops the elements after it
 * rendering.
 */
export const createMapViewElement = (pageId: number): ElementRef =>
  !__WEB__ && shellHasMap()
    ? __CreateElement('map-view', pageId)
    : __CreateView(pageId);
