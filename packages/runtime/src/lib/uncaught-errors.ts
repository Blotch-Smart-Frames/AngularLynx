import { LynxErrorEvent } from './global-events/event';

/**
 * Errors nothing caught, and what happens to them.
 *
 * In a browser, an exception that escapes a task, such as a timer's callback,
 * is "reported": the window hears an `error` event and, unless a listener
 * cancels it, the console logs it. Angular's
 * `provideBrowserGlobalErrorListeners()`, which `ng new` puts in every app's
 * config, listens for it on `inject(DOCUMENT).defaultView`, hands the error to
 * the app's `ErrorHandler` and cancels the event. That's how an error thrown
 * in an RxJS subscriber reaches `ErrorHandler`: RxJS throws it again from a
 * `setTimeout`.
 *
 * Lynx's main thread (its Lepus engine) fires no such event, and calls no
 * `globalThis.onerror` either: an exception that escapes a call into
 * JavaScript goes straight to the host's error reporting (`QuickContext::
 * InternalCall` calls `ReportErrorWithMsg` in Lynx core). So the runtime
 * catches what the main thread's timers' callbacks throw itself
 * (installBrowserTimers) and reports it as a browser does
 * (reportUncaughtError), on the window that `DOCUMENT`'s `defaultView` is
 * (global-events/window.ts).
 */

/**
 * Keeps the on-device debug string up to date. There's no console on a
 * device, so components can show this global in a `<text>`.
 */
export const recordLastError = (err: Error): void => {
  (globalThis as any).__lynxLastError =
    `${err.name}: ${err.message}\n${err.stack ?? ''}`;
};

/**
 * Forwards an error to Lynx's native error reporting where it exists.
 * errorCode 1101 = ErrCode::LYNX_ERROR_CODE_LEPUS (React Lynx's convention).
 * Does nothing off-device, where `_ReportError` is absent.
 */
export const reportToNative = (err: Error): void => {
  if (typeof _ReportError === 'function') {
    _ReportError(err, { errorCode: 1101 });
  }
};

/**
 * What happens to an error that nothing handled, which a browser logs to its
 * console: it's saved for on-screen diagnostics and reported to Lynx.
 */
export const reportUnhandledError = (err: Error): void => {
  recordLastError(err);
  reportToNative(err);
};

/** Whether reportUncaughtError is dispatching its `error` event. */
let dispatching = false;

/**
 * Whether the window's `error` event for an uncaught error is being
 * dispatched. A listener that throws during it has its error reported
 * without another event (see event-target.ts): a browser does the same, or an
 * `ErrorHandler` that throws would report errors forever.
 */
export const isReportingUncaughtError = (): boolean => dispatching;

/**
 * Reports an error that nothing caught, as a browser does: the window hears a
 * cancelable `error` event and, unless a listener cancels it, the error is
 * saved and reported to Lynx (reportUnhandledError). Angular's listener
 * cancels it once the app's `ErrorHandler` has it, and `LynxErrorHandler`
 * reports it to Lynx itself, so it reaches Lynx once either way.
 */
export const reportUncaughtError = (error: unknown): void => {
  const err =
    error instanceof Error ? error : new Error(String(error), { cause: error });
  const target = globalThis as unknown as {
    dispatchEvent?: (event: LynxErrorEvent) => unknown;
  };
  if (dispatching || typeof target.dispatchEvent !== 'function') {
    reportUnhandledError(err);
    return;
  }
  const event = new LynxErrorEvent('error', {
    cancelable: true,
    message: err.message,
    error,
  });
  dispatching = true;
  try {
    target.dispatchEvent(event);
  } finally {
    dispatching = false;
  }
  if (!event.defaultPrevented) reportUnhandledError(err);
};

/** Marks a global whose timers report their errors, so it's done once. */
export const BROWSER_TIMERS_INSTALLED = Symbol.for(
  '@blotch/angular-lynx/timer-error-reporting',
);

type Callback = (...args: unknown[]) => unknown;

/**
 * `setTimeout` or `setInterval` as installBrowserTimers finds and leaves it.
 * Every argument is `unknown` because the wrapper takes what a browser's
 * timers take, which is anything: a string for code, a delay that isn't a
 * number (RxJS's `undefined`), and the callback's own arguments after it.
 */
export type BrowserTimer = (
  callback: unknown,
  delay?: unknown,
  ...args: unknown[]
) => unknown;

/** `requestAnimationFrame` as installBrowserTimers finds and leaves it. */
export type BrowserFrameRequest = (callback: unknown) => unknown;

/**
 * The global whose timers installBrowserTimers wraps: Lynx's main-thread
 * `globalThis`, or a test's stand-in for it. Each timer is optional because
 * a global may lack one, and the wrapper skips it then.
 */
export type BrowserTimersTarget = {
  setTimeout?: BrowserTimer;
  setInterval?: BrowserTimer;
  requestAnimationFrame?: BrowserFrameRequest;
  [BROWSER_TIMERS_INSTALLED]?: boolean;
};

/**
 * `callback`, reporting what it throws as an uncaught error rather than
 * letting it reach Lynx unseen.
 */
const reportingErrorsOf =
  (callback: Callback) =>
  (...args: unknown[]): unknown => {
    try {
      return callback(...args);
    } catch (error) {
      reportUncaughtError(error);
      return undefined;
    }
  };

/**
 * A timer's delay as a browser takes it: a number of milliseconds, with
 * anything else, or a negative one, as 0. Lynx's main-thread timers throw
 * for a delay that isn't a number ("param 1 should be Number",
 * renderer_functions.cc in Lynx core), and RxJS passes `undefined`: it
 * reports an error a subscriber throws with `setTimeout(handler, timeout)`,
 * with no timeout. That call threw inside the subscriber, so the error never
 * reached the window, and code after the subscription didn't run.
 *
 * A fraction is dropped, as a browser's WebIDL `long` conversion does: Lynx's
 * timers fire at once for a delay with one (750.5 waited 2 ms on Android, 0
 * on iOS), so a backoff with jitter retried hundreds of times a second.
 */
const delayOf = (delay: unknown): number => {
  const ms = Number(delay);
  return Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 0;
};

/**
 * `setTimeout` or `setInterval` as a browser has it: any delay, the
 * arguments after it passed to the callback (Lynx's pass the callback an
 * empty object), and what the callback throws reported as an uncaught error.
 */
const browserTimer =
  (schedule: BrowserTimer): BrowserTimer =>
  (callback, delay, ...args) =>
    // Called bare, as before: a browser's timers throw when `this` isn't
    // the window, and Lynx's ignore it.
    typeof callback === 'function'
      ? schedule(
          reportingErrorsOf(() => (callback as Callback)(...args)),
          delayOf(delay),
        )
      : schedule(callback, delay, ...args);

/**
 * Makes `target`'s timers behave as a browser's (browserTimer), and what the
 * callbacks of them and of `requestAnimationFrame` throw reach the window as
 * an `error` event (reportUncaughtError). For Lynx's main thread only: a
 * browser, the web preview's included, fires the event itself.
 */
export const installBrowserTimers = (target: BrowserTimersTarget): void => {
  if (target[BROWSER_TIMERS_INSTALLED]) return;
  target[BROWSER_TIMERS_INSTALLED] = true;
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const schedule = target[name];
    if (typeof schedule === 'function') target[name] = browserTimer(schedule);
  }
  const requestFrame = target.requestAnimationFrame;
  if (typeof requestFrame === 'function') {
    target.requestAnimationFrame = (callback) =>
      requestFrame(
        typeof callback === 'function'
          ? reportingErrorsOf(callback as Callback)
          : callback,
      );
  }
};
