import type { ElementRef } from '../types/lynx';

/** The UI method that moves a screen reader to an element. */
export const REQUEST_FOCUS = 'requestAccessibilityFocus';

/** How many modals want to know where the reader was sent last. */
let watchers = 0;

let last: { readonly element: ElementRef; readonly order: number } | null =
  null;

let requests = 0;

/**
 * @internal Keeps the last request from now on (see lastFocusRequest), and
 * returns what stops it. While nothing watches, no element is kept.
 */
export const watchFocusRequests = (): (() => void) => {
  watchers++;
  return () => {
    if (--watchers === 0) last = null;
  };
};

/**
 * @internal Notes a UI method called on `element`, if it's the one that moves
 * a screen reader. Every way the app has of calling it comes through here.
 */
export const noteFocusRequest = (
  element: ElementRef,
  methodName: string,
): void => {
  if (methodName !== REQUEST_FOCUS || watchers === 0) return;
  last = { element, order: ++requests };
};

/** @internal How many requests there have been, to tell which came after. */
export const focusRequestCount = (): number => requests;

/** @internal The last request while anything watched (see above). */
export const lastFocusRequest = () => last;
