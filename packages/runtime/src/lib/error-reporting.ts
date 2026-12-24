/**
 * On-device crash diagnostics.
 *
 * There is no console on the Lynx device, so we capture the last unhandled
 * error/rejection into a global (`__lynxLastError`) that Angular components can
 * surface via a `<text>` element, and report it to Lynx. LynxErrorHandler
 * covers the errors that reach Angular's `ErrorHandler`; this covers those
 * that don't, the way a browser's console does: errors and rejections that
 * nothing caught, and that no listener of the window's `error` or
 * `unhandledrejection` event took. Angular's
 * `provideBrowserGlobalErrorListeners()` takes them, for the app's
 * `ErrorHandler`.
 *
 * Lynx's main thread fires neither event, and calls neither handler below:
 * the runtime reports what its timers' callbacks throw, and the promises
 * nothing handles, itself (see uncaught-errors.ts and
 * unhandled-rejections.ts).
 *
 * Split out of runtime.ts so the handlers can be unit-tested on their own,
 * and so the diagnostic seed runs before any other runtime side effect.
 */

import { rejectionError, reportUnhandledError } from './uncaught-errors';

export { reportToNative } from './uncaught-errors';

// Seed the diagnostic slot so a read before the first crash returns '' rather
// than undefined (components render it directly into <text>).
(globalThis as any).__lynxLastError = '';

/**
 * Whether this host fires `error` and `unhandledrejection` events at the
 * global itself: a browser's window (the web preview's main thread, and
 * jsdom in tests) or worker (the web preview's background thread).
 */
const firesErrorEvents = (target: Record<string, any>): boolean =>
  typeof target['addEventListener'] === 'function' &&
  (typeof target['document']?.nodeType === 'number' ||
    (typeof target['WorkerGlobalScope'] === 'function' &&
      target instanceof target['WorkerGlobalScope']));

const host = globalThis as Record<string, any>;

if (firesErrorEvents(host)) {
  /**
   * Listened for rather than set as `onerror`, which a browser calls without
   * the event: the event says whether a listener added after this one took
   * the error. Angular's does, and hands it to the app's ErrorHandler, which
   * reports it to Lynx itself (LynxErrorHandler), so it's reported here only
   * when nothing took it. That's known in the next task: a browser runs the
   * microtasks after each listener of an `unhandledrejection` event, so in
   * one the later listeners hadn't run, and each rejection Angular's took was
   * reported as unhandled too.
   */
  const reportUnlessTaken =
    (error: (event: any) => Error) =>
    (event: any): void => {
      setTimeout(() => {
        if (!event.defaultPrevented) reportUnhandledError(error(event));
      }, 0);
    };
  host['addEventListener'](
    'error',
    reportUnlessTaken(
      (event: ErrorEvent) => event.error ?? new Error(String(event.message)),
    ),
  );
  host['addEventListener'](
    'unhandledrejection',
    reportUnlessTaken((event: PromiseRejectionEvent) =>
      rejectionError(event.reason),
    ),
  );
} else {
  // A host without the events may call these handlers instead. Only
  // installed when the host hasn't set its own, which we must not clobber.
  if (typeof host['onerror'] !== 'function') {
    host['onerror'] = (
      msg: string | Event,
      _src?: string,
      _line?: number,
      _col?: number,
      err?: Error,
    ) => {
      reportUnhandledError(err ?? new Error(String(msg)));
    };
  }
  if (typeof host['onunhandledrejection'] !== 'function') {
    host['onunhandledrejection'] = (event: PromiseRejectionEvent) => {
      reportUnhandledError(rejectionError(event?.reason));
    };
  }
}
