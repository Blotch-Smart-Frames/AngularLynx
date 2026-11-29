import { LYNX_ELEMENT_TAGS } from './element-tags';
import { hostElementOf } from './host-elements';

/**
 * The tags the host draws itself: a `LynxUI` it registered under the name,
 * such as an embedding app's `<map-view>`.
 */
const nativeElements = new Set<string>();

/**
 * A custom element's name: lowercase, starting with a letter, with a hyphen
 * anywhere after it, as HTML allows (`native--switch`, `native-`).
 * The hyphen keeps it apart from Lynx's own tags without one (`view`,
 * `image`) and from the HTML tags the runtime maps (`div`, `span`), which
 * `createElement()` turns into another element before it would look here.
 * Of the characters HTML allows, it takes letters, digits and hyphens only,
 * so the tag's `_ngtag-` class and a CSS type selector naming it need no
 * escaping.
 */
const ELEMENT_NAME = /^[a-z][a-z0-9-]*-[a-z0-9-]*$/;

/**
 * Has the runtime create each tag as the native element the host registered
 * under that name, a `LynxUI` of its own, rather than as a `<view>`. Call it
 * once, next to the element's directive, or in `main.ts`:
 *
 * ```ts
 * registerNativeElement('native-switch');
 * ```
 *
 * Without it, the runtime draws a tag it doesn't know as a `<view>`: every
 * component's host goes through the same `createElement()`, and on Android an
 * element nothing is registered for stops the elements after it from
 * rendering. So registering a tag is a promise that the host has an element
 * of that name: an app built with `ng build --platform` has its native
 * plugins' elements (`nativePlugins`), and another host (Lynx Explorer) may
 * not have them. On Lynx for
 * Web the tag becomes an HTML element of that name, as Lynx for Web makes any
 * tag it has no element of its own for: a plain inline element that shows
 * its children, unless the app defines a custom element of that name for the
 * web preview.
 *
 * The registry is keyed by tag, as `registerHostElement`'s is, because that's
 * all `createElement()` gets.
 *
 * @throws For a name without a hyphen, a Lynx element the runtime creates
 *   itself, or a component's tag `registerHostElement()` registered: in each
 *   case `createElement()` would never reach the registration.
 */
export const registerNativeElement = (...tags: readonly string[]): void => {
  for (const tag of tags) {
    if (!ELEMENT_NAME.test(tag)) {
      throw new Error(
        `registerNativeElement: "${tag}" isn't a custom element's name, such as 'native-switch': lowercase, with a hyphen.`,
      );
    }
    // Their own creators run before the registry is read.
    if (LYNX_ELEMENT_TAGS.has(tag)) {
      throw new Error(
        `registerNativeElement: <${tag}> is a Lynx element the runtime creates itself.`,
      );
    }
    // createElement() makes the registered host element instead.
    if (hostElementOf(tag) !== tag) {
      throw new Error(
        `registerNativeElement: <${tag}> is a component's host, which registerHostElement() made a <${hostElementOf(tag)}>.`,
      );
    }
    nativeElements.add(tag);
  }
};

/** Whether {@link registerNativeElement} registered the tag. */
export const isNativeElement = (tag: string): boolean =>
  nativeElements.has(tag);
