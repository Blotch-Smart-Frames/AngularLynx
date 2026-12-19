import type { LynxElement } from '../lynx-element';
import { isWithin } from './tree';

/**
 * The events a person activates a control with. A screen reader's double-tap
 * reaches Lynx as a tap: Android's accessibility delegate sends one to the
 * focused element (`CustomAccessibilityDelegateCompat.fireActionClick`), and
 * VoiceOver makes a touch on it. `accessibilityaction` is one of the
 * element's own actions, chosen from the reader's menu.
 */
const ACTIVATIONS = new Set(['tap', 'longpress', 'accessibilityaction']);

/**
 * How long after an activation what opens still counts as its doing, in ms:
 * the few seconds a browser's transient activation lasts, which answers the
 * same question. It covers a request the app waits for before it opens a
 * dialog. Past it, the user may have moved on from the control.
 */
const ACTIVATION_LASTS = 5000;

type Activation = {
  /**
   * The elements it was dispatched to, one or more of them around the
   * others. Weak, as an element can go while it's the last one tapped.
   */
  readonly elements: WeakRef<LynxElement>[];
  /** What the event landed on: the same for each element it bubbles to. */
  readonly target: unknown;
  readonly at: number;
  /** Whether every element on the event's path has heard it. */
  over: boolean;
};

let last: Activation | null = null;

/**
 * @internal Notes that `element` has a listener for an event that activates a
 * control (see ACTIVATIONS), as the event is dispatched to it. The page isn't
 * a control, and a `global-bind` listener hears taps anywhere.
 */
export const noteActivation = (
  element: LynxElement,
  listener: { readonly eventType: string; readonly eventName: string },
  event: { readonly target?: { readonly uid?: unknown } } | undefined,
): void => {
  if (
    !ACTIVATIONS.has(listener.eventName) ||
    listener.eventType === 'global-bindEvent' ||
    element.isRootPageElement
  ) {
    return;
  }
  // Native gives each element an event object of its own, but the same uid.
  const target = event?.target?.uid ?? event?.target;
  if (!last || last.over || last.target !== target) {
    const activation: Activation = {
      elements: [],
      target,
      at: Date.now(),
      over: false,
    };
    last = activation;
    // The elements hear it one after another, before a timer runs (see
    // propagation.ts), and the next event on the same target is another.
    setTimeout(() => void (activation.over = true), 0);
  }
  if (!last.elements.some((noted) => noted.deref() === element)) {
    last.elements.push(new WeakRef(element));
  }
};

/**
 * @internal The control the user activated just now, if there's one (see
 * ACTIVATION_LASTS). Of the elements one event went through, it's the
 * innermost: a card that also listens for taps isn't what its button's tap
 * activated. That's worked out here, when a modal opens, as it reads the
 * tree, which every tap would otherwise pay for.
 */
export const recentActivation = (): LynxElement | undefined => {
  if (!last || Date.now() - last.at >= ACTIVATION_LASTS) return undefined;
  return last.elements
    .map((noted) => noted.deref())
    .filter((element) => element !== undefined)
    .reduce<LynxElement | undefined>(
      (inner, element) =>
        !inner || isWithin(inner, element.element) ? element : inner,
      undefined,
    );
};
