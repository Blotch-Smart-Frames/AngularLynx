import {
  createEnvironmentInjector,
  DOCUMENT,
  type EnvironmentInjector,
  ErrorHandler,
  Injector,
  NgZone,
  provideBrowserGlobalErrorListeners,
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
  ɵNoopNgZone as NoopNgZone,
} from '@angular/core';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { of } from 'rxjs';
import { LynxErrorHandler } from './error-handler/lynx-error-handler';
import {
  LynxErrorEvent,
  LynxPromiseRejectionEvent,
} from './global-events/event';
import { GlobalEvents } from './global-events/global-events';
import { installGlobalWindow } from './global-events/window';
import {
  BROWSER_TIMERS_INSTALLED,
  type BrowserTimer,
  type BrowserTimersTarget,
  installBrowserTimers,
  isReportingUncaughtError,
  recordLastError,
  reportToNative,
  reportUncaughtError,
  reportUnhandledError,
  reportUnhandledRejection,
} from './uncaught-errors';

/**
 * Lynx's main-thread global, with the polyfills' no-op listeners, made the
 * window of a hub of its own as polyfills.ts makes it: Node's global, which
 * has no DOM document, as Lynx's has none.
 */
const installLynxWindow = (): void => {
  const target = globalThis as unknown as Record<string | symbol, any>;
  target['addEventListener'] = () => {};
  target['removeEventListener'] = () => {};
  installGlobalWindow(
    target,
    new GlobalEvents(target, () => ({ sync: vi.fn() })),
  );
};

/**
 * A timer function as Lynx's main thread has one: it keeps the callback, and
 * the test runs it as the engine would. Typed as the timers the target holds,
 * so a test can't hand installBrowserTimers something that isn't one.
 */
const fakeTimer = () => {
  const callbacks: Array<(...args: unknown[]) => unknown> = [];
  const schedule = vi.fn<BrowserTimer>((callback) => {
    callbacks.push(callback as (...args: unknown[]) => unknown);
    return callbacks.length;
  });
  return { schedule, callbacks };
};

const report = vi.fn();

beforeEach(() => {
  (globalThis as any)._ReportError = report;
  (globalThis as any).__lynxLastError = '';
});

afterEach(() => {
  report.mockReset();
  delete (globalThis as any)._ReportError;
  delete (globalThis as any).__lynxLastError;
  vi.unstubAllGlobals();
});

describe('recordLastError', () => {
  it('saves the name, message and stack', () => {
    const err = new Error('boom');
    recordLastError(err);
    expect((globalThis as any).__lynxLastError).toBe(
      `Error: boom\n${err.stack}`,
    );
  });

  it('saves no stack when the error has none', () => {
    const err = new Error('no stack');
    err.stack = undefined;
    recordLastError(err);
    expect((globalThis as any).__lynxLastError).toBe('Error: no stack\n');
  });
});

describe('reportToNative', () => {
  it('reports the error to Lynx with errorCode 1101', () => {
    const err = new Error('report me');
    reportToNative(err);
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });

  it('does nothing without _ReportError', () => {
    delete (globalThis as any)._ReportError;
    expect(() => reportToNative(new Error('no reporter'))).not.toThrow();
  });
});

describe('reportUnhandledError', () => {
  it('saves the error and reports it to Lynx', () => {
    const err = new Error('nobody took it');
    reportUnhandledError(err);
    expect((globalThis as any).__lynxLastError).toContain(
      'Error: nobody took it',
    );
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });
});

describe('reportUncaughtError', () => {
  it('reports the error to Lynx where there is no window to tell', () => {
    const err = new Error('no window');
    reportUncaughtError(err);
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });

  it("tells the window's error listeners, then reports what none took", () => {
    const dispatched: LynxErrorEvent[] = [];
    vi.stubGlobal('dispatchEvent', (event: LynxErrorEvent) => {
      expect(isReportingUncaughtError()).toBe(true);
      dispatched.push(event);
      return true;
    });
    const err = new Error('heard');

    reportUncaughtError(err);

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toBeInstanceOf(LynxErrorEvent);
    expect(dispatched[0]).toMatchObject({
      type: 'error',
      cancelable: true,
      message: 'heard',
      error: err,
    });
    expect(isReportingUncaughtError()).toBe(false);
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });

  it('leaves to the listener an error whose event it canceled', () => {
    vi.stubGlobal('dispatchEvent', (event: LynxErrorEvent) => {
      event.preventDefault();
      return false;
    });
    reportUncaughtError(new Error('taken'));
    expect(report).not.toHaveBeenCalled();
    expect((globalThis as any).__lynxLastError).toBe('');
  });

  it('keeps what was thrown as the event’s error, and an Error of it for Lynx', () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    reportUncaughtError('a string');
    expect(dispatchEvent.mock.calls[0][0]).toMatchObject({
      message: 'a string',
      error: 'a string',
    });
    const [reported] = report.mock.calls[0];
    expect(reported).toBeInstanceOf(Error);
    expect(reported.message).toBe('a string');
    expect(reported.cause).toBe('a string');
  });

  it('reports one met while telling the window without another event', () => {
    const inner = new Error('inner');
    const dispatchEvent = vi.fn(() => reportUncaughtError(inner));
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    reportUncaughtError(new Error('outer'));
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(inner, { errorCode: 1101 });
  });

  it('stops dispatching when a dispatch throws', () => {
    vi.stubGlobal('dispatchEvent', () => {
      throw new Error('broken window');
    });
    expect(() => reportUncaughtError(new Error('lost'))).toThrow(
      'broken window',
    );
    expect(isReportingUncaughtError()).toBe(false);
  });
});

describe('reportUnhandledRejection', () => {
  it("tells the window's listeners, then reports what none took", () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    const err = new Error('rejected');
    const promise = Promise.resolve();

    reportUnhandledRejection(err, promise, false);

    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const [event] = dispatchEvent.mock.calls[0];
    expect(event).toBeInstanceOf(LynxPromiseRejectionEvent);
    expect(event).toMatchObject({ type: 'unhandledrejection', reason: err });
    expect(event.promise).toBe(promise);
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });

  it.each([
    ['an Error', new Error('rejected')],
    ['a string', 'rejected'],
    ['undefined', undefined],
  ])(
    'reaches ErrorHandler without a second report to Lynx, for %s',
    (_name, reason) => {
      vi.stubGlobal('dispatchEvent', (event: LynxPromiseRejectionEvent) => {
        // As Angular's provideBrowserGlobalErrorListeners() does.
        new LynxErrorHandler().handleError(event.reason);
        event.preventDefault();
      });
      reportUnhandledRejection(reason, undefined, true);
      expect((globalThis as any).__lynxLastError).toContain(
        reason instanceof Error ? 'rejected' : String(reason),
      );
      expect(report).not.toHaveBeenCalled();

      reportUnhandledRejection(reason, undefined, false);
      expect(report).toHaveBeenCalledTimes(1);
    },
  );

  it('still reports another error met while telling the window', () => {
    const inner = new Error('inner');
    vi.stubGlobal('dispatchEvent', (event: LynxPromiseRejectionEvent) => {
      reportUncaughtError(inner);
      event.preventDefault();
    });
    reportUnhandledRejection(new Error('outer'), undefined, true);
    expect(report.mock.calls.map(([err]) => err)).toEqual([inner]);
  });

  it('reports a reason that has no text', () => {
    reportUnhandledRejection(Object.create(null), undefined, false);
    expect(report.mock.calls[0][0].message).toBe(
      'Unhandled rejection: [object Object]',
    );
  });
});

describe('installBrowserTimers', () => {
  it('reports what a callback throws as an uncaught error', () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    const timers = {
      setTimeout: fakeTimer(),
      setInterval: fakeTimer(),
      requestAnimationFrame: fakeTimer(),
    };
    const target: BrowserTimersTarget = {
      setTimeout: timers.setTimeout.schedule,
      setInterval: timers.setInterval.schedule,
      requestAnimationFrame: timers.requestAnimationFrame.schedule,
    };
    installBrowserTimers(target);

    for (const name of Object.keys(timers) as Array<keyof typeof timers>) {
      const err = new Error(name);
      const callback = () => {
        throw err;
      };
      // requestAnimationFrame takes no delay.
      if (name === 'requestAnimationFrame') target[name]!(callback);
      else target[name]!(callback, 5);
      // The engine runs the callback and sees nothing thrown.
      expect(timers[name].callbacks[0]()).toBeUndefined();
      expect(dispatchEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ error: err }),
      );
    }
  });

  it('passes the arguments after the delay to the callback, as a browser does', () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = { setTimeout: timer.schedule };
    installBrowserTimers(target);
    const callback = vi.fn(() => 'done');

    expect(target.setTimeout!(callback, 10, 'a', 'b')).toBe(1);

    expect(timer.schedule).toHaveBeenCalledWith(expect.any(Function), 10);
    // Lynx's own pass the callback an empty object.
    expect(timer.callbacks[0]({})).toBe('done');
    expect(callback).toHaveBeenCalledWith('a', 'b');
  });

  // Lynx's throw for a delay that isn't a number, and RxJS reports a
  // subscriber's error with setTimeout(handler, undefined).
  it('gives Lynx a delay of 0 for one that is missing, not a number, or negative', () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = {
      setTimeout: timer.schedule,
      setInterval: timer.schedule,
    };
    installBrowserTimers(target);

    target.setTimeout!(() => {}, undefined);
    target.setTimeout!(() => {});
    target.setTimeout!(() => {}, 'soon');
    target.setInterval!(() => {}, -5);
    target.setTimeout!(() => {}, Infinity);
    target.setTimeout!(() => {}, '25');

    expect(timer.schedule.mock.calls.map((call) => call[1])).toEqual([
      0, 0, 0, 0, 0, 25,
    ]);
  });

  // Lynx's native timers fire at once for a delay with a fraction (750.5
  // waited 2 ms on Android), where a browser converts it as a WebIDL long.
  it('gives Lynx a whole number of milliseconds for a delay with a fraction', () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = {
      setTimeout: timer.schedule,
      setInterval: timer.schedule,
    };
    installBrowserTimers(target);

    target.setTimeout!(() => {}, 750.5);
    target.setInterval!(() => {}, 300.25);
    target.setTimeout!(() => {}, 0.9);
    target.setTimeout!(() => {}, '12.7');

    expect(timer.schedule.mock.calls.map((call) => call[1])).toEqual([
      750, 300, 0, 12,
    ]);
  });

  it('passes on a callback that is not a function', () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = {
      setTimeout: timer.schedule,
      requestAnimationFrame: timer.schedule,
    };
    installBrowserTimers(target);
    target.setTimeout!('code', 0);
    target.requestAnimationFrame!('code');
    expect(timer.schedule).toHaveBeenNthCalledWith(1, 'code', 0);
    expect(timer.schedule).toHaveBeenNthCalledWith(2, 'code');
  });

  it("passes requestAnimationFrame's callback the frame's time", () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = {
      requestAnimationFrame: timer.schedule,
    };
    installBrowserTimers(target);
    const callback = vi.fn();
    target.requestAnimationFrame!(callback);
    timer.callbacks[0](16.7);
    expect(callback).toHaveBeenCalledWith(16.7);
  });

  it('wraps each timer once, and skips one the global lacks', () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = { setTimeout: timer.schedule };
    installBrowserTimers(target);
    const wrapped = target.setTimeout;
    installBrowserTimers(target);
    expect(target.setTimeout).toBe(wrapped);
    expect(target.setInterval).toBeUndefined();
  });
});

describe("with Angular's provideBrowserGlobalErrorListeners()", () => {
  let injector: EnvironmentInjector;
  const handleError = vi.fn();

  // Once: the window's listener methods are the hub's from then on.
  beforeAll(installLynxWindow);

  beforeEach(() => {
    injector = createEnvironmentInjector(
      [
        // The app's root injector, where the listeners' token is provided.
        { provide: INJECTOR_SCOPE, useValue: 'root' },
        { provide: NgZone, useClass: NoopNgZone },
        // As provideRenderer()'s: its defaultView is the window.
        { provide: DOCUMENT, useValue: { defaultView: globalThis } },
        { provide: ErrorHandler, useValue: { handleError } },
        provideBrowserGlobalErrorListeners(),
      ],
      Injector.create({ providers: [] }) as EnvironmentInjector,
    );
  });

  afterEach(() => {
    if (!injector.destroyed) injector.destroy();
    handleError.mockReset();
  });

  it("hands what a main-thread timer's callback throws to ErrorHandler, and doesn't report it again", () => {
    const timer = fakeTimer();
    const target: BrowserTimersTarget = { setTimeout: timer.schedule };
    installBrowserTimers(target);
    const err = new Error('thrown in a subscriber');

    // How RxJS reports an error a subscriber throws.
    target.setTimeout!(() => {
      throw err;
    });
    timer.callbacks[0]();

    expect(handleError).toHaveBeenCalledWith(err);
    expect(report).not.toHaveBeenCalled();
  });

  it("hands an RxJS subscriber's error to ErrorHandler through Lynx's setTimeout", () => {
    // As Lynx's main-thread setTimeout: it throws for a delay that isn't a
    // number, which RxJS passes when it reports a subscriber's error.
    const callbacks: Array<(...args: unknown[]) => unknown> = [];
    const lynxSetTimeout = vi.fn(
      (callback: (...args: unknown[]) => unknown, ...rest: unknown[]) => {
        if (rest.length > 0 && typeof rest[0] !== 'number') {
          throw new TypeError('SetTimeout param 1 should be Number');
        }
        callbacks.push(callback);
        return callbacks.length;
      },
    );
    vi.stubGlobal('setTimeout', lynxSetTimeout);
    // Node's global, which the polyfills don't install on: its declared
    // timers are a browser's, narrower than the wrapper's.
    const target = globalThis as unknown as BrowserTimersTarget;
    delete target[BROWSER_TIMERS_INSTALLED];
    installBrowserTimers(target);
    try {
      const err = new Error('thrown in a subscriber');

      expect(() =>
        of(1).subscribe(() => {
          throw err;
        }),
      ).not.toThrow();
      callbacks[0]({});

      expect(handleError).toHaveBeenCalledWith(err);
      expect(report).not.toHaveBeenCalled();
    } finally {
      delete target[BROWSER_TIMERS_INSTALLED];
    }
  });

  it('reports an error ErrorHandler throws without telling it again', async () => {
    const thrown = new Error('ErrorHandler broke');
    handleError.mockImplementation(() => {
      throw thrown;
    });

    reportUncaughtError(new Error('first'));

    expect(handleError).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(thrown, { errorCode: 1101 });
  });

  it('reports something not an Error that a listener throws as one', () => {
    const listener = () => {
      throw 'a string';
    };
    globalThis.addEventListener('error', listener);
    try {
      reportUncaughtError(new Error('first'));
    } finally {
      globalThis.removeEventListener('error', listener);
    }
    const [reported] = report.mock.calls[0];
    expect(reported).toBeInstanceOf(Error);
    expect(reported.message).toBe('a string');
  });

  it('reports what nothing listens for once the app is gone', () => {
    injector.destroy();
    const err = new Error('after the app');
    reportUncaughtError(err);
    expect(handleError).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
  });
});
