import type { ElementRef } from '../types/lynx';

/** The UI method that moves a screen reader to an element. */
export const REQUEST_FOCUS = 'requestAccessibilityFocus';

/**
 * The last time the reader was sent somewhere: the element's id, so it isn't
 * kept, and whether native moved the reader there, once it has said.
 */
let last: { readonly id: number; readonly moved: Promise<boolean> } | undefined;

/**
 * @internal Notes a UI method called on `element`, if it's the one that moves
 * a screen reader. Every way the main thread has of calling it comes through
 * here. Returns what to tell the code native answers with, 0 when it moved:
 * Android refuses an element no reader stops on.
 */
export const noteFocusRequest = (
  element: ElementRef,
  methodName: string,
): ((code: number | undefined) => void) | undefined => {
  if (methodName !== REQUEST_FOCUS) return undefined;
  let answer: ((code: number | undefined) => void) | undefined;
  const moved = new Promise<boolean>((resolve) => {
    answer = (code) => resolve(!code);
  });
  last = { id: __GetElementUniqueID(element), moved };
  return answer;
};

/** @internal Where the reader was last sent, since forgetFocusRequest(). */
export const lastFocusRequest = () => last;

/** @internal Forgets where it was sent before, as a modal opens. */
export const forgetFocusRequest = (): void => void (last = undefined);
