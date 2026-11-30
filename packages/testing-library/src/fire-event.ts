/**
 * fireEvent — dispatches Lynx events through the dual-thread pipeline.
 *
 * Lynx events are registered via __AddEvent with a key of "<type>:<name>"
 * (e.g. "bindEvent:tap"). The event handler stored on the element calls
 * lynxCoreInject.tt.publishEvent(handlerSign, eventData) which routes the
 * event to the background thread (not used by AngularLynx, which runs on
 * the main thread).
 *
 * For AngularLynx, the (event) bindings in templates are wired by
 * LynxRenderer.listen() which calls __AddEvent internally. The named helpers
 * (fireEvent.tap, …) run those handlers on the main thread along the path
 * Lynx sends the event (see deliver()).
 */

import {
  createEvent,
  fireEvent as domFireEvent,
  getConfig,
} from '@testing-library/dom';

/**
 * Init keys that aren't copied onto the event: the standard EventInit ones,
 * which are read-only on a constructed event, and `target`, which Testing
 * Library's createEvent sets on the element (`{ target: { value } }`).
 */
const EVENT_INIT_KEYS = new Set([
  'bubbles',
  'cancelable',
  'composed',
  'target',
]);

/**
 * The events the named helpers fire. Those with `bubbles: true` travel Lynx's
 * event response chain, from the element up to the page, so a tap on a row
 * inside a pressable card reaches the card's handler. The rest reach only
 * the element they happened on, as Lynx sends an element's own events
 * (scroll, input, layout, …).
 *
 * The touch events bubble on every platform, as React Lynx's testing library
 * has them. Mouse, wheel and key events bubble too, where Lynx sends them:
 * its desktop engine dispatches them with TouchEventHandler::HandleBubbleEvent
 * (all but mouseenter and mouseleave) and Lynx for Web with the DOM event's
 * own bubbling. iOS and Android don't send them.
 */
export const eventMap = {
  // Touch / gesture
  tap: { defaultInit: { bubbles: true } },
  longtap: { defaultInit: { bubbles: true } },
  touchstart: { defaultInit: { bubbles: true } },
  touchmove: { defaultInit: { bubbles: true } },
  touchcancel: { defaultInit: { bubbles: true } },
  touchend: { defaultInit: { bubbles: true } },
  longpress: { defaultInit: { bubbles: true } },
  // Keyboard
  keydown: { defaultInit: { bubbles: true } },
  keyup: { defaultInit: { bubbles: true } },
  // Mouse
  mousedown: { defaultInit: { bubbles: true } },
  mouseup: { defaultInit: { bubbles: true } },
  mousemove: { defaultInit: { bubbles: true } },
  mouseclick: { defaultInit: { bubbles: true } },
  mousedblclick: { defaultInit: { bubbles: true } },
  mouselongpress: { defaultInit: { bubbles: true } },
  wheel: { defaultInit: { bubbles: true } },
  // The pointer moving onto and off an element. They stay on it, as on the
  // web: Lynx's desktop engine sends them outside HandleBubbleEvent, and Lynx
  // for Web forwards the DOM's mouseenter and mouseleave, which don't bubble.
  // A component clears a pressed state on mouseleave.
  mouseenter: { defaultInit: {} },
  mouseleave: { defaultInit: {} },
  // Scroll / viewport
  scroll: { defaultInit: {} },
  scrollend: { defaultInit: {} },
  scrolltoupper: { defaultInit: {} },
  scrolltolower: { defaultInit: {} },
  contentsizechanged: { defaultInit: {} },
  scrolltoupperedge: { defaultInit: {} },
  scrolltoloweredge: { defaultInit: {} },
  scrolltonormalstate: { defaultInit: {} },
  // Exposure: an element coming into view, inside its scroll containers and
  // the screen, and leaving it. What `[lynxExposure]` and the runtime's
  // IntersectionObserver listen for.
  uiappear: { defaultInit: {} },
  uidisappear: { defaultInit: {} },
  // Form / focus
  focus: { defaultInit: {} },
  blur: { defaultInit: {} },
  input: { defaultInit: {} },
  confirm: { defaultInit: {} },
  // An <input> or <textarea> with focus reporting the keyboard's height as it
  // shows, changes size and hides (`detail.height`, 0 once it's gone).
  keyboardheightchange: { defaultInit: {} },
  // Accessibility: a screen reader running one of the element's
  // `accessibility-actions`, named in `detail.name`.
  accessibilityaction: { defaultInit: {} },
  // Overlays: Android's back button asking an <overlay> to close.
  requestclose: { defaultInit: {} },
  // Layout / loading. `load` is an <image>, <svg>, <frame> or <webview>
  // reporting its content arrived, and `error` an <image>, <video>,
  // <webview> or <overlay> reporting it didn't. A device sends both to the
  // element alone, with what happened in `detail` (an image's size, say).
  layoutchange: { defaultInit: {} },
  load: { defaultInit: {} },
  error: { defaultInit: {} },
  bgload: { defaultInit: {} },
  bgerror: { defaultInit: {} },
  // Transition / animation
  transitionstart: { defaultInit: {} },
  transitionend: { defaultInit: {} },
  transitioncancel: { defaultInit: {} },
  animationend: { defaultInit: {} },
};

type EventName = keyof typeof eventMap;
type EventHandler = (elem: Element, init?: Record<string, unknown>) => boolean;
type FireEvent = ((elem: Element, event: Event) => boolean) & {
  [K in EventName]: EventHandler;
};

/**
 * The kinds of handler Lynx runs on the way down the response chain to the
 * target (capture) and on the way back up (bubble). An element has at most
 * one handler per event name, of any kind (see the runtime's
 * combinedEventType), so the order within a phase only matters to a test
 * that registers more.
 */
const CAPTURE_PHASE = ['capture-bindEvent', 'capture-catchEvent'];
const BUBBLE_PHASE = ['bindEvent', 'catchEvent'];

/**
 * The handler __AddEvent registered on `element` for the event `type:name`,
 * if any. The testing environment keeps an element's handlers in an
 * `eventMap` keyed that way, each also listening for the DOM event of that
 * name (setup.ts's __GetEvents reads the same map).
 */
const handlerOf = (
  element: Element,
  type: string,
  name: string,
): ((event: Event) => void) | undefined =>
  (element as { eventMap?: Record<string, (event: Event) => void> }).eventMap?.[
    `${type}:${name}`
  ];

/**
 * The event a handler of `type` receives: the `<type>:<name>` DOM event that
 * reaches it when fired on its own, with the Lynx properties and the test's
 * init on it. Standard EventInit keys are read-only on constructed events,
 * so they're passed to the constructor and not assigned.
 */
const createLynxEvent = (
  elem: Element,
  type: string,
  name: string,
  init: Record<string, unknown>,
): Event => {
  const eventInit = { eventType: type, eventName: name, ...init };
  const event = createEvent(`${type}:${name}`, elem, eventInit);
  Object.assign(
    event,
    Object.fromEntries(
      Object.entries(eventInit).filter(([k]) => !EVENT_INIT_KEYS.has(k)),
    ),
  );
  // The element the event happened on, by its unique id, as a device names
  // it: the runtime finds a touch's element by it, for the target of the
  // pointer events `document:` listeners get. A DOM event's own `target` is
  // a getter, which the testing environment doesn't copy to the handler, so
  // it's shadowed.
  Object.defineProperty(event, 'target', {
    value: { uid: (globalThis as any).__GetElementUniqueID(elem) },
    enumerable: true,
    configurable: true,
  });
  return event;
};

/** A runWorklet: the testing environment's, or a reader of it. */
type Worklet = (...args: unknown[]) => unknown;

/** Each reader runHandler puts in runWorklet's place, to the one it calls. */
const readers = new WeakMap<Worklet, Worklet | undefined>();

/** Lynx's `EventResult::kStopPropagationBit`. */
const STOP_PROPAGATION = 1;

/** Lynx's `EventResult::kStopImmediatePropagationBit`. */
const STOP_IMMEDIATE_PROPAGATION = 2;

/**
 * Runs `handler` with `event`, and returns the bits of Lynx's `EventResult`
 * its worklet returned, which a device reads to stop the event
 * (`TouchEventHandler::HandleEventOperations`): a listener's
 * `$event.stopPropagation()` sets them. The testing environment's handler
 * drops what its worklet returns, so it's read from runWorklet as it
 * returns.
 */
const runHandler = (handler: (event: Event) => void, event: Event): number => {
  const store = globalThis as { runWorklet?: Worklet };
  const run = store.runWorklet;
  // The testing environment's own runWorklet, under any reader an enclosing
  // fireEvent put there: a fireEvent inside a listener reads its own event's
  // bits, which the enclosing one's mustn't take for its listener's.
  const base = run && (readers.get(run) ?? run);
  let bits = 0;
  const reader: Worklet = (...args) => {
    const result = base?.(...args);
    const returned = (result as { eventReturnResult?: unknown } | null)
      ?.eventReturnResult;
    if (typeof returned === 'number') bits |= returned;
    return result;
  };
  readers.set(reader, base);
  store.runWorklet = reader;
  try {
    handler(event);
  } finally {
    store.runWorklet = run;
  }
  return bits;
};

/**
 * Every element in `target`'s tree with a `global-bind` handler for `name`:
 * Lynx runs one for an event on any element of the page.
 */
const globalHandlersOf = (target: Element, name: string): Element[] => {
  let root = target;
  while (root.parentElement) root = root.parentElement;
  return [root, ...root.querySelectorAll('*')].filter((element) =>
    handlerOf(element, 'global-bindEvent', name),
  );
};

/**
 * Runs the handlers for the event `name` fired at `target`, as Lynx's
 * TouchEventHandler::HandleEventInternal does on a device. First every
 * `global-bind` handler for it, on any element: they're what the runtime's
 * `document` and `window` hear the screen's events with, so a `document:` or
 * `window:` listener runs. An event that
 * bubbles goes down from the page to the target, running `capture-bind` and
 * `capture-catch` handlers, then back up, running `bind` and `catch` ones. A
 * `catch` handler of either phase runs and stops the event there, and so
 * does a handler whose listener called `stopPropagation()`, as Lynx reads
 * the bits it returns; after `stopImmediatePropagation()` no other handler
 * runs. Any other event runs the target's own `bind` or `catch` handler and
 * nothing more.
 *
 * It calls the handlers rather than dispatching one DOM event, because the
 * testing environment listens for a separate DOM event per kind
 * (`bindEvent:tap`, `catchEvent:tap`, …): a bubbling `bindEvent:tap` would
 * pass a `(catchtap)` ancestor by, and reach the handlers above it, where a
 * device stops. Returns false if a handler canceled its event, as
 * dispatchEvent does.
 */
const deliver = (
  target: Element,
  name: string,
  init: Record<string, unknown>,
): boolean => {
  // The error Testing Library gives a query that found nothing, rather than
  // a TypeError from reading its parent.
  if (!target) {
    throw new Error(
      `Unable to fire a "${name}" event - please provide a DOM element.`,
    );
  }
  const chain = [target];
  if (init['bubbles']) {
    for (let el = target.parentElement; el; el = el.parentElement) {
      chain.push(el);
    }
  }
  let notCanceled = true;
  /**
   * Runs each element's handlers of `types` in turn. Returns true once a
   * catch handler, or a listener's stopPropagation(), stops the event.
   */
  const runPhase = (elements: Element[], types: string[]): boolean => {
    for (const element of elements) {
      let caught = false;
      for (const type of types) {
        const handler = handlerOf(element, type, name);
        if (!handler) continue;
        const event = createLynxEvent(target, type, name, init);
        const bits = runHandler(handler, event);
        notCanceled &&= !event.defaultPrevented;
        if (bits & STOP_IMMEDIATE_PROPAGATION) return true;
        caught ||= type.endsWith('catchEvent') || !!(bits & STOP_PROPAGATION);
      }
      if (caught) return true;
    }
    return false;
  };
  // Lynx runs them first, so one that stops the event stops it for every
  // element (see native-source.ts in the runtime).
  const stoppedGlobally = globalHandlersOf(target, name).some((element) => {
    const event = createLynxEvent(target, 'global-bindEvent', name, init);
    const bits = runHandler(
      handlerOf(element, 'global-bindEvent', name)!,
      event,
    );
    notCanceled &&= !event.defaultPrevented;
    return bits !== 0;
  });
  if (stoppedGlobally) return notCanceled;
  // Lynx has no capture phase for the events that stay on their target.
  const captured =
    !!init['bubbles'] && runPhase([...chain].reverse(), CAPTURE_PHASE);
  if (!captured) runPhase(chain, BUBBLE_PHASE);
  return notCanceled;
};

/**
 * Makes the `detail` an event inherits, as a CustomEvent's is a getter on its
 * prototype, a property of the event itself. The testing environment hands a
 * handler `Object.assign({}, event)`, which copies only own properties, so a
 * `new CustomEvent('bindEvent:load', { detail })` would otherwise run the
 * handler with no `detail` at all. A named helper's init is already copied
 * onto its event (see createLynxEvent).
 */
const keepDetail = (event: Event): Event => {
  if ('detail' in event && !Object.hasOwn(event, 'detail')) {
    Object.defineProperty(event, 'detail', {
      value: (event as CustomEvent).detail,
      enumerable: true,
      configurable: true,
    });
  }
  return event;
};

/**
 * Puts the text an `input` event reports in its field, where a device's field
 * has it as it sends the event: the user typed it there. So `input.value`
 * reads it after, as the bound value does, and the runtime, which doesn't set
 * a field to the text it shows already (see LynxElement's setProperty),
 * leaves it there when the binding hands it back.
 */
const typeInto = (
  elem: Element,
  name: string,
  init: Record<string, unknown>,
): void => {
  const value = (init['detail'] as { value?: unknown } | undefined)?.value;
  if (
    name === 'input' &&
    typeof value === 'string' &&
    // A missing element is reported by the delivery that follows.
    /^(input|textarea)$/i.test(String(elem?.tagName))
  ) {
    (elem as HTMLInputElement | HTMLTextAreaElement).value = value;
  }
};

export const fireEvent: FireEvent = ((elem: Element, event: Event) => {
  return domFireEvent(elem, keepDetail(event));
}) as FireEvent;

for (const key of Object.keys(eventMap) as EventName[]) {
  fireEvent[key] = (elem: Element, init?: Record<string, unknown>): boolean => {
    const { eventType, ...rest } = init ?? {};
    typeInto(elem, key, rest);
    if (eventType === undefined) {
      const eventInit = { ...eventMap[key].defaultInit, ...rest };
      // Run through Testing Library's eventWrapper, as its fireEvent runs a
      // dispatch, for a test that configures one.
      let notCanceled = true;
      getConfig().eventWrapper(() => {
        notCanceled = deliver(elem, key, eventInit);
      });
      return notCanceled;
    }

    // An explicit eventType fires the one `<eventType>:<name>` DOM event at
    // elem: it reaches elem's handler of that kind, or a listener the test
    // added for it, and goes no further unless init asks it to bubble.
    const event = createLynxEvent(elem, String(eventType), key, {
      ...eventMap[key].defaultInit,
      bubbles: false,
      ...rest,
    });
    return domFireEvent(elem, event);
  };
}
