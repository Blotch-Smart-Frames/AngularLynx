import type { ElementRef } from '../types/lynx';

/**
 * How many Lynx events are running on Lynx for Web right now: one, or more
 * when an event's code makes another happen.
 */
let runningEvents = 0;

/** What waits for the running events to finish, in order. */
let waiting: (() => void)[] | null = null;

/** A handler as `__AddEvent` takes it: undefined takes one off. */
type Handler = Record<string, unknown>;

/**
 * The timer that ends the task in which native Lynx handed main-thread code
 * an event (see runNativeEvent): set from the first event of the task until
 * the task is over.
 */
let eventTask: ReturnType<typeof setTimeout> | undefined;

/**
 * The handler changes made in that task, which wait for it to end (see
 * replaceNativeEvent), in the order they were made, and the handlers they
 * change: by element, each nativeKey.
 */
let replacing: {
  readonly changes: (() => void)[];
  readonly handlers: Map<ElementRef, Set<string>>;
} | null = null;

/**
 * Which of an element's handlers `__AddEvent` changes: Lynx keeps one per
 * event name in each of two tables, the `global-bindEvent` handlers and the
 * rest (AttributeHolder's `global_bind_events_` and `static_events_`), and a
 * handler replaces the one of its name in its table.
 */
const nativeKey = (eventType: string, eventName: string): string =>
  `${eventType === 'global-bindEvent' ? 'global' : 'element'}:${eventName}`;

/**
 * Runs `run`, which handles a Lynx event: Lynx for Web's runWorklet (see
 * global-callbacks.ts), the one way an event reaches main-thread code. Only
 * the web counts them (see addNativeEvent).
 */
export const runLynxEvent = <T>(run: () => T): T => {
  runningEvents++;
  try {
    return run();
  } finally {
    runningEvents--;
  }
};

/**
 * Runs `run`, which handles an event native Lynx hands main-thread code: its
 * runWorklet on iOS and Android (see global-callbacks.ts). A handler that
 * code replaces waits for the end of the task (see replaceNativeEvent).
 *
 * The task, not the call: Lynx calls runWorklet once for each handler on
 * the event's path, and between two calls runs the microtasks the first
 * queued, which is where a listener's `@if` usually closes (see
 * scheduleSettleFlush). A count of the calls running was 0 there, and one
 * flush as the last call returned came before Lynx's next call, with the
 * freed handler (see investigations/lynx-vs-web-differences.md).
 */
export const runNativeEvent = <T>(run: () => T): T => {
  eventTask ??= setTimeout(endEventTask, 0);
  return run();
};

/**
 * Ends the task native Lynx handed an event in, and makes the handler
 * changes it left waiting, in order (see replaceNativeEvent).
 */
const endEventTask = (): void => {
  clearTimeout(eventTask);
  eventTask = undefined;
  // Taken first: a change one of them makes is made at once.
  const waitingChanges = replacing;
  replacing = null;
  for (const change of waitingChanges?.changes ?? []) change();
};

/**
 * `__AddEvent`, which gives an element a handler for an event or replaces
 * it: now, or on Lynx for Web, once the Lynx event that's running has
 * finished.
 *
 * Lynx for Web keeps every element's handlers in one WebAssembly object,
 * which it holds while it runs an event's handler. A handler added or
 * removed meanwhile changes that object, which Rust doesn't allow: web-core
 * throws "recursive use of an object detected which would lead to unsafe
 * aliasing in rust", and drops the error. Angular's `@defer (on
 * interaction)` takes its `click` listener off the trigger as it fires, from
 * that listener, so the throw stopped it before the block rendered (issue
 * #459). The same happened to anything that starts or stops listening from
 * a tap: an IntersectionObserver or ResizeObserver observing an element, or
 * a listener that removes itself.
 *
 * The element's listeners change at once, so a listener removed doesn't run
 * again; only its native handler waits, for a microtask, which runs once
 * web-core's handling of the event has returned. A change made after the
 * event but before then, from a microtask the event's code queued earlier,
 * waits behind the others, so they still reach web-core in the order they
 * were made: an older removal can't undo it.
 *
 * iOS and Android add a handler at once: one for an event the element has
 * no handler for frees nothing. A change to a handler that's waiting to be
 * replaced (see replaceNativeEvent) waits behind it.
 */
export const addNativeEvent = (
  element: ElementRef,
  eventType: string,
  eventName: string,
  handler: Handler | undefined,
): void => {
  if (!__WEB__) {
    if (
      replacing?.handlers.get(element)?.has(nativeKey(eventType, eventName))
    ) {
      replaceNativeEvent(element, eventType, eventName, handler);
    } else {
      __AddEvent(element, eventType, eventName, handler);
    }
    return;
  }
  if (runningEvents === 0 && !waiting) {
    __AddEvent(element, eventType, eventName, handler);
    return;
  }
  if (!waiting) {
    waiting = [];
    queueMicrotask(addWaitingEvents);
  }
  waiting.push(() => __AddEvent(element, eventType, eventName, handler));
};

const addWaitingEvents = (): void => {
  // Taken first: adding one doesn't run an event, but a new list keeps any
  // that's queued meanwhile for a microtask of its own.
  const queued = waiting!;
  waiting = null;
  for (const add of queued) add();
};

/**
 * `__AddEvent` for an event the element has a handler for already, which it
 * replaces or takes off (see removeNativeHandler): on Lynx for Web as
 * addNativeEvent; on iOS and Android at once, or, in a task in which Lynx
 * handed main-thread code an event (see runNativeEvent), once that task has
 * ended.
 *
 * Native Lynx keeps an element's handlers as `std::unique_ptr`s, and
 * `__AddEvent` frees the one it replaces. While it hands a touch or custom
 * event to the elements on its path (TouchEventHandler's
 * HandleEventOperations), Lynx holds raw pointers to the handlers it found
 * on every one of them, and runs main-thread code for them one by one:
 * Angular's listener for the first, then the next. Code the first runs (an
 * `@if` it closes, in a tick run by a microtask before Lynx moves on, see
 * scheduleSettleFlush) can take the handlers off the elements it removes, so
 * Lynx then read a freed handler: a SIGSEGV on Lynx's engine thread, in
 * `lepus::Value::Value(std::string const&)` as it sent the freed handler's
 * name on, when a tap on a dialog's option set the color scheme and closed
 * the dialog, whose panel had a `catchtap`. Lynx hands the whole event over
 * in one task, and a timer comes after it, so the handler is freed there.
 * Until then it calls the listeners the element has (see LynxElement's
 * #dispatch): a listener removed is not one of them.
 */
export const replaceNativeEvent = (
  element: ElementRef,
  eventType: string,
  eventName: string,
  handler: Handler | undefined,
): void => {
  if (__WEB__) {
    addNativeEvent(element, eventType, eventName, handler);
    return;
  }
  // Outside an event nothing holds the handler. The testing library's
  // elements free nothing either (and an app's test that looks at the
  // handlers sees them change, as it always has).
  if (
    eventTask === undefined ||
    (globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv
  ) {
    __AddEvent(element, eventType, eventName, handler);
    return;
  }
  replacing ??= { changes: [], handlers: new Map() };
  let handlers = replacing.handlers.get(element);
  if (!handlers) {
    handlers = new Set();
    replacing.handlers.set(element, handlers);
  }
  handlers.add(nativeKey(eventType, eventName));
  replacing.changes.push(() =>
    __AddEvent(element, eventType, eventName, handler),
  );
};

/**
 * @internal Ends the task native Lynx handed an event in now (see
 * runNativeEvent), so a test sees the handler changes it left waiting, and
 * none is left for the next.
 */
export const endEventTaskForTesting = (): void => {
  endEventTask();
};
