/**
 * `stopPropagation()` and `stopImmediatePropagation()` for the events a
 * LynxElement's listeners hear (see its #dispatch), with the DOM's meaning: a
 * listener that calls one keeps the event from the listeners of the elements
 * above, so `(click)="remove(); $event.stopPropagation()"` on a row's button
 * doesn't also run the row's `(click)`.
 *
 * Lynx's event objects have neither method, and every listener runs on the
 * main thread, so the stop has two halves:
 *
 * - **Natively**, the element's handler returns the bits of Lynx's
 *   `EventResult` (see eventResultBits in lynx-element.ts): 1 stops the
 *   event's propagation, 2 stops it immediately.
 *   `TouchEventHandler::HandleEventOperations` in Lynx's
 *   `core/renderer/events/touch_event_handler.cc` reads them from a worklet
 *   handler's result, which every LynxElement handler is, and skips the
 *   handlers of every other element. ReactLynx's main-thread scripts stop an
 *   event the same way (`addEventMethodsIfNeeded` in its worklet runtime).
 * - **On Lynx for Web**, web-core ignores what a handler returns, but it
 *   hands every element on the event's path the same event object
 *   (`dispatch_event_by_path` in web-core's `event_apis.rs`), so the element
 *   that stopped it is kept here, and the elements after it hear nothing.
 *
 * Both methods are one function each, not new ones per event: touchmove and
 * scroll come on every frame. They find their event through `this`, as a
 * DOM event's do, and their element through the dispatch that's running.
 */

/** Lynx's `EventResult::kStopPropagationBit`. */
export const STOP_PROPAGATION = 1;

/** Lynx's `EventResult::kStopImmediatePropagationBit`. */
export const STOP_IMMEDIATE_PROPAGATION = 2;

/** The listeners of one element that are running for an event. */
export type Dispatch = {
  readonly element: object;
  readonly event: unknown;
  /** The EventResult bits its listeners asked for so far. */
  bits: number;
  /** The dispatch it interrupted, since a listener can make another run. */
  readonly interrupted: Dispatch | null;
};

/** The dispatch running now, or null between events. */
let dispatching: Dispatch | null = null;

/** What lastStopped is when no event was stopped: an object no event is. */
const NONE_STOPPED: { readonly event: unknown; readonly element: object } = {
  event: {},
  element: {},
};

/**
 * The last event a listener stopped, and its element: on Lynx for Web the
 * elements after it on the event's path get the same object, one after
 * another, before anything else runs. One is enough, and no map is keyed
 * by an event object. It's let go on the next timer, once the path is done,
 * so a screen destroyed after it isn't kept.
 */
let lastStopped = NONE_STOPPED;

/** Whether a timer to let go of lastStopped is set. */
let releasing = false;

/**
 * Lets go of lastStopped on the next timer: every element on the event's
 * path has heard it by then, synchronously, as web-core dispatches it.
 */
const releaseLater = (): void => {
  if (releasing) return;
  releasing = true;
  setTimeout(() => {
    releasing = false;
    lastStopped = NONE_STOPPED;
  }, 0);
};

/**
 * Keeps the stop `bits` a listener asked for on `event`. Called for any
 * other event than the running dispatch's, as from a timer or after an
 * `await`, it does nothing, as a DOM event's does once its dispatch is over.
 */
const record = (event: unknown, bits: number): void => {
  const running = dispatching;
  if (!running || running.event !== event) return;
  running.bits |= bits;
  lastStopped = { event, element: running.element };
  releaseLater();
};

/**
 * The `stopPropagation()` a Lynx event gets.
 */
const stopPropagation = function (this: unknown): void {
  record(this, STOP_PROPAGATION);
};

/**
 * The `stopImmediatePropagation()` a Lynx event gets. It stops the
 * propagation too, as the DOM's does.
 */
const stopImmediatePropagation = function (this: unknown): void {
  record(this, STOP_PROPAGATION | STOP_IMMEDIATE_PROPAGATION);
};

/**
 * The `preventDefault()` a Lynx event without one gets: Lynx has no default
 * action to prevent, but Angular's listener wrapper calls it whenever a
 * listener returns `false`.
 */
const preventDefault = (): void => {};

/**
 * `method` for an event that already has `own`: it calls both. Not expected
 * of Lynx's own events, but an event an app made itself may have them.
 */
const alongside = (
  own: (...args: unknown[]) => unknown,
  method: (this: unknown) => void,
): ((this: unknown) => void) => {
  const both = function (this: unknown): void {
    own.call(this);
    method.call(this);
  };
  ours.add(both);
  return both;
};

/**
 * The propagation methods given out here, so an event that comes back with
 * one, as web-core's does for each element on its path, isn't given another.
 */
const ours = new WeakSet<object>([stopPropagation, stopImmediatePropagation]);

/**
 * `method`, or `method` alongside the event's own `current` (see alongside).
 */
const methodFor = (
  current: unknown,
  method: (this: unknown) => void,
): unknown => {
  if (typeof current !== 'function') return method;
  return ours.has(current)
    ? current
    : alongside(current as () => unknown, method);
};

/**
 * Gives `event` the DOM's `stopPropagation()`, `stopImmediatePropagation()`
 * and `preventDefault()`. Angular's templates and its listener wrapper call
 * them on every event, and Lynx's lack them, so `$event.stopPropagation()`
 * once threw "not a function". An event that already has a method keeps it:
 * a propagation method of its own runs before the one here.
 */
export const addEventMethods = (event: Record<string, unknown>): void => {
  event['stopPropagation'] = methodFor(
    event['stopPropagation'],
    stopPropagation,
  );
  event['stopImmediatePropagation'] = methodFor(
    event['stopImmediatePropagation'],
    stopImmediatePropagation,
  );
  if (typeof event['preventDefault'] !== 'function') {
    event['preventDefault'] = preventDefault;
  }
};

/**
 * Starts the dispatch of `event` to `element`'s listeners: a propagation
 * method called meanwhile stops it at `element`, in the bits of the
 * dispatch returned.
 */
export const beginDispatch = (element: object, event: unknown): Dispatch => {
  dispatching = { element, event, bits: 0, interrupted: dispatching };
  return dispatching;
};

/**
 * The listeners `dispatch` was for have run.
 */
export const endDispatch = (dispatch: Dispatch): void => {
  dispatching = dispatch.interrupted;
};

/**
 * Whether a listener of another element stopped `event` before it reached
 * `element`: on Lynx for Web, the elements after it on the event's path
 * get the same object.
 */
export const stoppedBefore = (event: unknown, element: object): boolean =>
  lastStopped.event === event && lastStopped.element !== element;
