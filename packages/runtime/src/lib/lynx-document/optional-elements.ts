import type { LynxListElement } from '../lynx-element/lynx-list-element';
import type { ElementRef } from '../types/lynx';

/**
 * The elements whose code only some apps need: `<list>`, a virtualized list
 * driven by the engine's callbacks (lynx-list-element.ts), and
 * `<apple-sign-in-button>`, which the runtime draws with its logo where the
 * shell has no native button (create-apple-sign-in-button-element.ts).
 *
 * `ɵenableList()` and `ɵenableAppleSignInButton()` set them (see
 * enable-elements.ts), and the build calls each at the top of every module
 * that names the tag, as a template's `<list>` or `<apple-sign-in-button>`
 * does. Until then they're null, so neither is in the main-thread script of
 * an app that never shows one: PrimJS reads that script whole as it loads it
 * (#707).
 */
export type ListElementFactory = (pageId: number) => LynxListElement;

/** The drawn Apple button's halves: making it, and drawing its attributes. */
export type AppleSignInButtonParts = {
  readonly create: (pageId: number) => ElementRef;
  readonly update: (
    element: ElementRef,
    attributes: ReadonlyMap<string, unknown> | null,
  ) => void;
};

let listElementFactory: ListElementFactory | null = null;
let appleSignInButtonParts: AppleSignInButtonParts | null = null;

/** The tags the build left out that an app made anyway, each warned once. */
const warned = new Set<string>();

/**
 * Says once that `tag` was made without its code, and how to bring it in.
 * Only a tag the app builds at runtime gets here, since a template's tag
 * names itself.
 */
const warnLeftOut = (tag: string, enable: string): void => {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(
    `[angular-lynx] A <${tag}> was made, but the build includes it only when a module names '${tag}', and none did, so it's a plain view. Write the tag out in a template, or call ${enable}() from @blotch/angular-lynx before making it.`,
  );
};

export const setListElementFactory = (
  factory: ListElementFactory | null,
): void => {
  listElementFactory = factory;
};

export const setAppleSignInButtonParts = (
  parts: AppleSignInButtonParts | null,
): void => {
  appleSignInButtonParts = parts;
};

/**
 * The `<list>` element for a page, or null without the list's code: then
 * the document makes a plain view in its place, and says so once.
 */
export const listElementFor = (pageId: number): LynxListElement | null => {
  if (listElementFactory) return listElementFactory(pageId);
  warnLeftOut('list', 'ɵenableList');
  return null;
};

/**
 * The drawn Apple button's halves, or null without them. `warn` says so
 * once, for the call that makes the element; the update a plain view gets
 * afterwards has nothing to draw.
 */
export const appleSignInButton = (
  warn = false,
): AppleSignInButtonParts | null => {
  if (!appleSignInButtonParts && warn) {
    warnLeftOut('apple-sign-in-button', 'ɵenableAppleSignInButton');
  }
  return appleSignInButtonParts;
};

/** @internal For tests: forget the warnings, so each tag warns again. */
export const resetOptionalElementWarningsForTesting = (): void => {
  warned.clear();
};
