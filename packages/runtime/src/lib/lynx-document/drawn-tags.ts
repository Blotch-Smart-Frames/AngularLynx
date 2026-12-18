import { LYNX_ELEMENT_TAGS } from './element-tags';
import { WEB_TAG_ELEMENTS } from './web-tags';

/**
 * The Lynx element `createElement()` draws a tag as: the element itself for
 * one of Lynx's (`view`, `scroll-view`), the element an HTML tag stands for
 * (`div` a `<view>`, `p` a `<text>`, `img` an `<image>`, see web-tags.ts),
 * and undefined for any other tag, which the runtime draws as a plain
 * `<view>` in its place.
 *
 * Undefined is right for a component's host (`<app-card>`), which is that
 * view, but a tag without a hyphen that falls back is usually a mistake: an
 * HTML element Lynx has no element for (`<dialog>`, `<table>`), an SVG
 * child (`<path>`) or a misspelled tag. The runtime warns about those as it
 * creates them, and the build plugin reports them from this list. Tags the
 * app registers (`registerHostElement`, `registerNativeElement`) aren't here:
 * they have hyphens.
 *
 * @param tag - A template's tag, as Angular passes it to `createElement()`.
 * @returns The Lynx element, or undefined for a tag drawn as a plain view.
 */
export const lynxElementOf = (tag: string): string | undefined =>
  LYNX_ELEMENT_TAGS.has(tag) ? tag : WEB_TAG_ELEMENTS.get(tag);

/**
 * The tags `createElement()` draws as a Lynx element (see lynxElementOf):
 * Lynx's own and the HTML tags the runtime maps. Every other tag is drawn
 * as a plain `<view>`.
 *
 * The package also has the list as `@blotch/angular-lynx/drawn-tags.json`,
 * each tag with its element, for tools that run in Node, which can't load
 * the runtime: the build plugin reports from it.
 */
export const LYNX_DRAWN_TAGS: ReadonlySet<string> = new Set([
  ...LYNX_ELEMENT_TAGS,
  ...WEB_TAG_ELEMENTS.keys(),
]);
