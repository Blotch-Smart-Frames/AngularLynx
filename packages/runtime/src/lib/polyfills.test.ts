import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The polyfills only install when the guarded browser/timer global is absent, so
 * each test deletes the relevant global (they exist in Node/jsdom), re-imports
 * the module fresh, and asserts the shim was installed. Globals accumulate on
 * globalThis across imports within a file, which is fine — every test deletes
 * its own target immediately before importing.
 */
const importFresh = async (): Promise<void> => {
  vi.resetModules();
  await import('./polyfills');
};

describe('polyfills', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('web secure-context diagnostic', () => {
    it('logs an error when running on web in an insecure context', async () => {
      vi.stubGlobal('__WEB__', true);
      vi.stubGlobal('isSecureContext', false);
      vi.stubGlobal('lynx', undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await importFresh();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('not running in a secure context'),
      );
      error.mockRestore();
    });

    it('stays silent when on web in a secure context', async () => {
      vi.stubGlobal('__WEB__', true);
      vi.stubGlobal('isSecureContext', true);
      vi.stubGlobal('lynx', undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await importFresh();
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });
  });

  describe('URL and URLSearchParams', () => {
    // The install guard itself is tested in url/index.test.ts with a stand-in
    // global: stubbing out the real URL breaks Vitest's module loader.
    it('keeps the platform implementation where one exists', async () => {
      const NativeURL = globalThis.URL;
      const NativeURLSearchParams = globalThis.URLSearchParams;
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect(globalThis.URL).toBe(NativeURL);
      expect(globalThis.URLSearchParams).toBe(NativeURLSearchParams);
    });
  });

  describe('atob, btoa and DOMException', () => {
    // The install guards themselves are tested in network/index.test.ts with
    // a stand-in global. Node has all three, so each test removes them.
    it.each([
      ['main', true],
      ['background', false],
    ])('installs them on the %s thread', async (_thread, mainThread) => {
      vi.stubGlobal('__MAIN_THREAD__', mainThread);
      vi.stubGlobal('atob', undefined);
      vi.stubGlobal('btoa', undefined);
      vi.stubGlobal('DOMException', undefined);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect(atob(btoa('Hello'))).toBe('Hello');
      expect(() => atob('a')).toThrow(DOMException);
    });

    it("keeps the platform's own", async () => {
      const nativeAtob = globalThis.atob;
      vi.stubGlobal('__MAIN_THREAD__', false);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect(globalThis.atob).toBe(nativeAtob);
    });
  });

  describe('network APIs', () => {
    // The install guards themselves are tested in network/index.test.ts and
    // network/blob.test.ts with a stand-in global. Node's URL has object
    // URLs, so a URL without them shows whether they were installed.
    const BODY_APIS = ['TextEncoder', 'TextDecoder', 'ReadableStream', 'Blob'];
    const urlWithoutObjectURLs = (): typeof URL => {
      const Url = class extends URL {};
      for (const name of ['createObjectURL', 'revokeObjectURL']) {
        Object.defineProperty(Url, name, { value: undefined, writable: true });
      }
      return Url;
    };

    it('gives URL object URLs on the main thread', async () => {
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('URL', urlWithoutObjectURLs());
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect(URL.createObjectURL).toBeTypeOf('function');
      expect(URL.revokeObjectURL).toBeTypeOf('function');
    });

    it('leaves the background thread alone', async () => {
      vi.stubGlobal('__MAIN_THREAD__', false);
      vi.stubGlobal('URL', urlWithoutObjectURLs());
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect(URL.createObjectURL).toBeUndefined();
    });

    it('leaves fetch, XMLHttpRequest, IntersectionObserver and the body APIs to the modules that name them', async () => {
      // The build plugin calls their enable functions there (network/enable.ts).
      vi.stubGlobal('__MAIN_THREAD__', true);
      for (const name of BODY_APIS) vi.stubGlobal(name, undefined);
      vi.stubGlobal('fetch', undefined);
      vi.stubGlobal('XMLHttpRequest', undefined);
      vi.stubGlobal('IntersectionObserver', undefined);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect((globalThis as any).fetch).toBeUndefined();
      expect((globalThis as any).XMLHttpRequest).toBeUndefined();
      expect((globalThis as any).IntersectionObserver).toBeUndefined();
      for (const name of BODY_APIS) {
        expect((globalThis as any)[name]).toBeUndefined();
      }
    });
  });

  // queueMicrotask, navigator, window, and the background thread's document
  // and listener methods are the build plugin's (polyfills.test.ts there).
  // The main thread's document and listeners replace its stand-ins.
  describe('document', () => {
    // The one elements' ownerDocument and DOCUMENT are (see global-events).
    it('is the document stand-in on the main thread', async () => {
      delete (globalThis as any).document;
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      const { globalEvents } = await import('./global-events');
      expect((globalThis as any).document).toBe(globalEvents().document);
      delete (globalThis as any).document;
    });

    it("leaves the background thread's to the build plugin", async () => {
      delete (globalThis as any).document;
      vi.stubGlobal('__MAIN_THREAD__', false);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      expect((globalThis as any).document).toBeUndefined();
    });
  });

  describe('addEventListener/removeEventListener', () => {
    // window: listeners, and the screen's events (see global-events).
    it("are the window stand-in's on the main thread", async () => {
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', undefined);
      await importFresh();
      const { globalEvents } = await import('./global-events');
      const listener = (): void => {};
      globalThis.addEventListener('resize', listener);
      expect(globalEvents().window.hasListeners('resize')).toBe(true);
      globalThis.removeEventListener('resize', listener);
      expect(globalEvents().window.hasListeners('resize')).toBe(false);
    });
  });

  describe('timers', () => {
    it('maps timer/raf APIs from the lynx global when setTimeout is missing', async () => {
      const lynxTimers = {
        setTimeout: vi.fn(),
        setInterval: vi.fn(),
        clearTimeout: vi.fn(),
        clearInterval: vi.fn(),
        requestAnimationFrame: vi.fn(),
        cancelAnimationFrame: vi.fn(),
      };
      // Also clear requestIdleCallback so the block below reinstalls it cleanly.
      delete (globalThis as any).requestIdleCallback;
      delete (globalThis as any).cancelIdleCallback;
      // stubGlobal saves the real setTimeout and unstubAllGlobals restores it.
      vi.stubGlobal('setTimeout', undefined);
      vi.stubGlobal('lynx', lynxTimers);
      await importFresh();

      expect(globalThis.setTimeout).toBe(lynxTimers.setTimeout);
      expect(globalThis.setInterval).toBe(lynxTimers.setInterval);
      globalThis.clearTimeout(4 as unknown as ReturnType<typeof setTimeout>);
      globalThis.clearInterval(5 as unknown as ReturnType<typeof setInterval>);
      expect(lynxTimers.clearTimeout).toHaveBeenCalledWith(4);
      expect(lynxTimers.clearInterval).toHaveBeenCalledWith(5);
      expect((globalThis as any).requestAnimationFrame).toBe(
        lynxTimers.requestAnimationFrame,
      );
      (globalThis as any).cancelAnimationFrame(7);
      expect(lynxTimers.cancelAnimationFrame).toHaveBeenCalledWith(7);
    });

    it('ignores a cancelAnimationFrame handle that isn’t a number, as a browser does', async () => {
      // Lynx's own throws for one: three.js stops a loop that never started
      // with `null` each time a renderer is disposed.
      const cancel = vi.fn((handle: unknown) => {
        if (typeof handle !== 'number')
          throw new Error('param 0 should be Number');
      });
      vi.stubGlobal('cancelAnimationFrame', cancel);
      await importFresh();

      expect(() =>
        (globalThis as any).cancelAnimationFrame(null),
      ).not.toThrow();
      expect(() =>
        (globalThis as any).cancelAnimationFrame(undefined),
      ).not.toThrow();
      expect(cancel).not.toHaveBeenCalled();
      (globalThis as any).cancelAnimationFrame(3);
      expect(cancel).toHaveBeenCalledWith(3);
    });

    it('leaves cancelAnimationFrame out where there is none', async () => {
      vi.stubGlobal('cancelAnimationFrame', undefined);
      vi.stubGlobal('lynx', undefined);
      await importFresh();

      expect((globalThis as any).cancelAnimationFrame).toBeUndefined();
    });

    it('falls back to lynx.clearTimeInterval when clearInterval is absent', async () => {
      const lynxTimers = {
        setTimeout: vi.fn(),
        setInterval: vi.fn(),
        clearTimeout: vi.fn(),
        clearTimeInterval: vi.fn(),
      };
      vi.stubGlobal('setTimeout', undefined);
      vi.stubGlobal('lynx', lynxTimers);
      await importFresh();
      globalThis.clearInterval(6 as unknown as ReturnType<typeof setInterval>);
      expect(lynxTimers.clearTimeInterval).toHaveBeenCalledWith(6);
    });

    it('ignores clearing an undefined or null timer, as a browser does', async () => {
      /**
       * Lynx's own throw for one: a component clears a timer it may not have
       * started yet before starting one.
       */
      const strict = () =>
        vi.fn((handle: unknown) => {
          if (typeof handle !== 'number')
            throw new Error('ClearTimeout param 0 should be Number');
        });
      const clearTimeoutSpy = strict();
      const clearIntervalSpy = strict();
      vi.stubGlobal('clearTimeout', clearTimeoutSpy);
      vi.stubGlobal('clearInterval', clearIntervalSpy);
      vi.stubGlobal('lynx', undefined);
      await importFresh();

      for (const name of ['clearTimeout', 'clearInterval'] as const) {
        const clear = (globalThis as any)[name] as (handle?: unknown) => void;
        expect(() => clear(undefined)).not.toThrow();
        expect(() => clear(null)).not.toThrow();
        expect(() => clear()).not.toThrow();
      }
      expect(clearTimeoutSpy).not.toHaveBeenCalled();
      expect(clearIntervalSpy).not.toHaveBeenCalled();
      globalThis.clearTimeout(8 as unknown as ReturnType<typeof setTimeout>);
      globalThis.clearInterval(9 as unknown as ReturnType<typeof setInterval>);
      expect(clearTimeoutSpy).toHaveBeenCalledWith(8);
      expect(clearIntervalSpy).toHaveBeenCalledWith(9);
    });

    it('leaves clearTimeout and clearInterval out where there are none', async () => {
      vi.stubGlobal('clearTimeout', undefined);
      vi.stubGlobal('clearInterval', undefined);
      vi.stubGlobal('setTimeout', () => 0);
      vi.stubGlobal('lynx', undefined);
      await importFresh();

      expect(globalThis.clearTimeout).toBeUndefined();
      expect(globalThis.clearInterval).toBeUndefined();
    });
  });

  describe('unhandled rejections', () => {
    const REJECTIONS_HEARD = Symbol.for(
      '@blotch/angular-lynx/unhandled-rejections',
    );

    const forget = () => {
      delete (Error.prototype as any)[REJECTIONS_HEARD];
      delete (Error.prototype as any)[Symbol.toPrimitive];
      delete (Error.prototype as any).__error_code__;
      delete (Promise.prototype as any).prototype;
    };

    beforeEach(forget);
    afterEach(forget);

    // Lynx's main thread fires no `unhandledrejection` event, so the runtime
    // hears of the rejections another way (see unhandled-rejections.ts).
    it("listens for the main thread's", async () => {
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', undefined);
      vi.stubGlobal('document', undefined);
      await importFresh();
      expect(REJECTIONS_HEARD in Error.prototype).toBe(true);
    });

    it.each([
      ['the background thread', false, undefined],
      ['a browser, which fires the event', true, { nodeType: 9 }],
    ])('leaves %s alone', async (_name, isMainThread, document) => {
      vi.stubGlobal('__MAIN_THREAD__', isMainThread);
      vi.stubGlobal('lynx', undefined);
      vi.stubGlobal('document', document);
      await importFresh();
      expect(REJECTIONS_HEARD in Error.prototype).toBe(false);
    });
  });

  describe("timers' uncaught errors", () => {
    const TIMERS_INSTALLED = Symbol.for(
      '@blotch/angular-lynx/timer-error-reporting',
    );

    /**
     * A timer that keeps its callback for the test to run.
     */
    const keepingTimer = () => {
      const callbacks: Array<() => unknown> = [];
      const schedule = vi.fn((callback: () => unknown) => {
        callbacks.push(callback);
        return callbacks.length;
      });
      return { schedule, callbacks };
    };

    afterEach(() => {
      delete (globalThis as any)[TIMERS_INSTALLED];
      delete (globalThis as any).__lynxLastError;
    });

    // Lynx's engine reports them natively and tells no JavaScript, so the
    // window, and Angular's provideBrowserGlobalErrorListeners(), hears of
    // them only this way (see uncaught-errors.ts).
    it("reports what a main-thread timer's callback throws", async () => {
      const timer = keepingTimer();
      delete (globalThis as any)[TIMERS_INSTALLED];
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', undefined);
      vi.stubGlobal('document', undefined);
      vi.stubGlobal('setTimeout', timer.schedule);
      await importFresh();

      globalThis.setTimeout(() => {
        throw new Error('thrown in a timer');
      }, 0);

      expect(() => timer.callbacks[0]()).not.toThrow();
      expect((globalThis as any).__lynxLastError).toContain(
        'Error: thrown in a timer',
      );
    });

    it("leaves a browser's timers to it, whose window reports their errors", async () => {
      const timer = keepingTimer();
      delete (globalThis as any)[TIMERS_INSTALLED];
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', undefined);
      vi.stubGlobal('document', { nodeType: 9 });
      vi.stubGlobal('setTimeout', timer.schedule);
      await importFresh();

      expect(globalThis.setTimeout).toBe(timer.schedule);
    });

    it("leaves the background thread's timers alone", async () => {
      const timer = keepingTimer();
      delete (globalThis as any)[TIMERS_INSTALLED];
      vi.stubGlobal('__MAIN_THREAD__', false);
      vi.stubGlobal('lynx', undefined);
      vi.stubGlobal('setTimeout', timer.schedule);
      await importFresh();

      expect(globalThis.setTimeout).toBe(timer.schedule);
    });
  });

  describe('requestIdleCallback/cancelIdleCallback', () => {
    it('installs a matched pair that hands the callback an IdleDeadline', async () => {
      delete (globalThis as any).requestIdleCallback;
      delete (globalThis as any).cancelIdleCallback;
      // Run the scheduled callback synchronously so the deadline arrow executes.
      const setTimeoutSpy = vi.fn((cb: () => void) => {
        cb();
        return 123 as unknown as ReturnType<typeof setTimeout>;
      });
      const clearTimeoutSpy = vi.fn();
      vi.stubGlobal('setTimeout', setTimeoutSpy);
      vi.stubGlobal('clearTimeout', clearTimeoutSpy);
      vi.stubGlobal('lynx', undefined);
      await importFresh();

      let deadline: {
        didTimeout: boolean;
        timeRemaining: () => number;
      } | null = null;
      const id = (globalThis as any).requestIdleCallback(
        (d: { didTimeout: boolean; timeRemaining: () => number }) => {
          deadline = d;
        },
      );
      expect(deadline).not.toBeNull();
      expect(deadline!.didTimeout).toBe(false);
      expect(deadline!.timeRemaining()).toBe(50);

      (globalThis as any).cancelIdleCallback(id);
      expect(clearTimeoutSpy).toHaveBeenCalledWith(123);
    });
  });
});
