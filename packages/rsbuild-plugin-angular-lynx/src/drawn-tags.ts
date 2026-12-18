// The runtime's drawn-tags.json, which the bundler copies into this
// package's own output when it builds it: the plugin keeps no hand-written
// copy of the runtime's tag tables, and the published package doesn't import
// the runtime for them.
import drawnTags from '@blotch/angular-lynx/drawn-tags.json';

/**
 * Each tag the runtime draws as a Lynx element, with that element:
 * `@blotch/angular-lynx/drawn-tags.json` as this release of the runtime
 * writes it (its LYNX_DRAWN_TAGS and lynxElementOf). The build's report of
 * the tags drawn as a plain `<view>` reads the file from the runtime the app
 * resolves instead (readLynxDrawnTags), so it reports exactly what the app's
 * runtime falls back on; the lists below describe how the runtime marks and
 * renders elements, which the plugin's output must match as built.
 */
const DRAWN_TAGS: readonly (readonly [string, string])[] =
  Object.entries(drawnTags);

/**
 * The tags the runtime creates a Lynx element of the same name for (the
 * runtime's `LYNX_ELEMENT_TAGS`): the drawn tags that are their own element.
 * Lynx's CSS matches a type selector naming one of them against the element
 * itself; every other tag gets its tag's class (see type-selectors.ts).
 */
export const LYNX_ELEMENT_TAGS: ReadonlySet<string> = new Set(
  DRAWN_TAGS.filter(([tag, element]) => tag === element).map(([tag]) => tag),
);

/**
 * The HTML tags the runtime renders as a Lynx element of another name (the
 * runtime's `WEB_TAG_ELEMENTS`): a `<div>` is a `<view>`, a `<span>` a
 * `<text>` and an `<img>` an `<image>`. These are the drawn tags that aren't
 * their own element.
 */
export const WEB_TAG_ELEMENTS: ReadonlyMap<string, string> = new Map(
  DRAWN_TAGS.filter(([tag, element]) => tag !== element),
);
