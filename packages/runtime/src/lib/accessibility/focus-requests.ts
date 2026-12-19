import type { ElementRef } from '../types/lynx';

/** The UI method that moves a screen reader to an element. */
export const REQUEST_FOCUS = 'requestAccessibilityFocus';

/**
 * For the calls whose answer says nothing of the reader.
 */
const ignoreAnswer = (): void => {};

/** How many modals want to know where the reader was sent last. */
let watchers = 0;

type FocusRequest = { readonly element: ElementRef; readonly order: number };

/** The requests since a modal opened, but for those native refused. */
let requests: FocusRequest[] = [];

let count = 0;

/**
 * @internal Keeps the requests from now on (see lastFocusRequest), and
 * returns what stops it. While nothing watches, no element is kept.
 */
export const watchFocusRequests = (): (() => void) => {
  watchers++;
  return () => {
    if (--watchers === 0) requests = [];
  };
};

/**
 * @internal Notes a UI method called on `element`, if it's the one that moves
 * a screen reader. Every way the app has of calling it comes through here.
 * Returns what to tell native's answer, a code that's 0 when it did it: Android
 * refuses an element no reader stops on, and the reader stays where it was.
 * Until the answer comes the request counts, as it's on its way.
 */
export const noteFocusRequest = (
  element: ElementRef,
  methodName: string,
): ((code: number | undefined) => void) => {
  if (methodName !== REQUEST_FOCUS || watchers === 0) return ignoreAnswer;
  const request = { element, order: ++count };
  requests.push(request);
  return (code) => {
    if (code) requests = requests.filter((other) => other !== request);
  };
};

/** @internal How many requests there have been, to tell which came after. */
export const focusRequestCount = (): number => count;

/** @internal The last request while anything watched (see above). */
export const lastFocusRequest = (): FocusRequest | undefined => requests.at(-1);
