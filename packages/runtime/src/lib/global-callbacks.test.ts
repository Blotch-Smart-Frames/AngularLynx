import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as GlobalCallbacksModule from './global-callbacks';

/**
 * Fake Lynx JSContext capturing registered listeners + dispatched events, so
 * the cross-thread RPC handlers can be driven directly.
 */
const makeFakeJSContext = () => {
  const listeners: Record<string, (event: { data: string }) => void> = {};
  const dispatched: Array<{ type: string; data: string }> = [];
  return {
    ctx: {
      addEventListener: (
        type: string,
        fn: (event: { data: string }) => void,
      ): void => {
        listeners[type] = fn;
      },
      dispatchEvent: (event: { type: string; data: string }): void => {
        dispatched.push(event);
      },
    },
    listeners,
    dispatched,
  };
};

/**
 * Sends a cross-thread call request to `listener` and returns the parsed
 * reply of type `replyType`, waiting for it when the function is async.
 */
const call = async (
  fake: ReturnType<typeof makeFakeJSContext>,
  request: string,
  replyType: string,
  wkltId: string,
  params: unknown[],
): Promise<Record<string, unknown>> => {
  fake.listeners[request]({
    data: JSON.stringify({
      worklet: { _wkltId: wkltId },
      params,
      resolveId: 9,
    }),
  });
  const reply = await vi.waitFor(() => {
    const event = fake.dispatched.find((e) => e.type === replyType);
    if (!event) throw new Error('no reply yet');
    return event;
  });
  return JSON.parse(reply.data);
};

/**
 * Fresh-import global-callbacks with the given thread + lynx globals in place.
 * __MAIN_THREAD__ and lynx are read at module-load time, so they must be stubbed
 * before the import runs.
 */
const load = async (opts: {
  mainThread: boolean;
  lynx?: unknown;
}): Promise<typeof GlobalCallbacksModule> => {
  vi.resetModules();
  vi.stubGlobal('__MAIN_THREAD__', opts.mainThread);
  vi.stubGlobal('lynx', opts.lynx);
  return import('./global-callbacks');
};

describe('global-callbacks', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as any).runOnBackground;
    delete (globalThis as any).runWorklet;
    delete (globalThis as any).ssrEncode;
    delete (globalThis as any).ssrHydrate;
    delete (globalThis as any).__LYNX_IS_HYDRATING__;
    delete (globalThis as any).__LYNX_HYDRATE_PAGE__;
    delete (globalThis as any).__LYNX_HYDRATE_QUEUE__;
    delete (globalThis as any).__LYNX_ANGULAR_HOT_BUILD__;
    delete (globalThis as any).__LYNX_ANGULAR_ADMIT_CALL__;
  });

  describe('lifecycle callbacks', () => {
    beforeEach(async () => {
      await load({ mainThread: false });
    });

    it('renderPage resolves pageReady', async () => {
      const mod = await import('./global-callbacks');
      let fired = false;
      void mod.pageReady.then(() => {
        fired = true;
      });
      await Promise.resolve();
      expect(fired).toBe(false);

      (globalThis as any).renderPage();
      await Promise.resolve();
      expect(fired).toBe(true);
    });

    // The engine calls renderPage once per page; a hot update bootstraps the
    // app again later and must not wait for another.
    it('pageReady stays resolved for a later await', async () => {
      const mod = await import('./global-callbacks');
      (globalThis as any).renderPage();
      await expect(mod.pageReady).resolves.toBeUndefined();
    });

    it('updatePage does not throw without a lynx global', () => {
      expect(() => (globalThis as any).updatePage({ a: 1 })).not.toThrow();
    });

    it('updateGlobalProps does not throw without a lynx global', () => {
      expect(() =>
        (globalThis as any).updateGlobalProps({ theme: 'Dark' }),
      ).not.toThrow();
    });

    it('processData returns the data unchanged by default', () => {
      // The engine passes this return value on to renderPage, so a default
      // that returned undefined would drop the InitData.
      const data = { userId: 'abc' };
      expect((globalThis as any).processData(data)).toBe(data);
    });
  });

  describe('InitData', () => {
    it('renderPage stores its data as lynx.__initData', async () => {
      const lynx: Record<string, unknown> = {};
      await load({ mainThread: true, lynx });

      (globalThis as any).renderPage({ userId: 'abc' });

      expect(lynx['__initData']).toEqual({ userId: 'abc' });
    });

    it('renderPage stores an empty object when it gets no data', async () => {
      const lynx: Record<string, unknown> = {};
      await load({ mainThread: true, lynx });

      (globalThis as any).renderPage();

      expect(lynx['__initData']).toEqual({});
    });

    it('renderPage stores the data before firing pageReady', async () => {
      const lynx: Record<string, unknown> = {};
      const mod = await load({ mainThread: true, lynx });
      let seen: unknown;
      const ready = mod.pageReady.then(() => {
        seen = lynx['__initData'];
      });

      (globalThis as any).renderPage({ userId: 'abc' });
      await ready;

      expect(seen).toEqual({ userId: 'abc' });
    });

    it('seeds lynx.__initData from the loadCard params on the background thread', async () => {
      const lynx: Record<string, unknown> = {
        getApp: () => ({
          _params: {
            initData: { userId: 'abc', theme: 'light' },
            updateData: { theme: 'dark' },
          },
        }),
      };

      await load({ mainThread: false, lynx });

      // updateData arrived after initData, so its keys win.
      expect(lynx['__initData']).toEqual({ userId: 'abc', theme: 'dark' });
    });

    it('seeds an empty object when the app has no params', async () => {
      const lynx: Record<string, unknown> = {
        getApp: () => ({ _params: null }),
      };

      await load({ mainThread: false, lynx });

      expect(lynx['__initData']).toEqual({});
    });

    it('leaves lynx.__initData alone when lynx has no getApp', async () => {
      const lynx: Record<string, unknown> = { __initData: { userId: 'abc' } };

      await load({ mainThread: false, lynx });

      expect(lynx['__initData']).toEqual({ userId: 'abc' });
    });

    it('does not read the loadCard params on the main thread', async () => {
      const getApp = vi.fn();

      await load({ mainThread: true, lynx: { getApp } });

      expect(getApp).not.toHaveBeenCalled();
    });
  });

  describe('host updates on the main thread', () => {
    it('updatePage merges the update into lynx.__initData', async () => {
      const lynx: Record<string, unknown> = { __initData: { userId: 'abc' } };
      await load({ mainThread: true, lynx });

      (globalThis as any).updatePage({ theme: 'dark' });

      expect(lynx['__initData']).toEqual({ userId: 'abc', theme: 'dark' });
    });

    it('updatePage replaces lynx.__initData when the host resets it', async () => {
      const lynx: Record<string, unknown> = { __initData: { userId: 'abc' } };
      await load({ mainThread: true, lynx });

      (globalThis as any).updatePage(
        { theme: 'dark' },
        { resetPageData: true },
      );

      expect(lynx['__initData']).toEqual({ theme: 'dark' });
    });

    it('updatePage publishes the merged InitData', async () => {
      await load({ mainThread: true, lynx: {} });
      const { initDataUpdates } = await import('./data-flow/host-updates');
      const published: unknown[] = [];
      initDataUpdates.subscribe((d) => published.push(d));

      (globalThis as any).updatePage({ userId: 'abc' });

      expect(published).toEqual([{ userId: 'abc' }]);
    });

    it('updateGlobalProps merges the update into lynx.__globalProps', async () => {
      const lynx: Record<string, unknown> = {
        __globalProps: { theme: 'Light', appLocale: 'en-US' },
      };
      await load({ mainThread: true, lynx });

      (globalThis as any).updateGlobalProps({ theme: 'Dark' });

      expect(lynx['__globalProps']).toEqual({
        theme: 'Dark',
        appLocale: 'en-US',
      });
    });

    it('listens for __UpdateGlobalProps on the engine context, the only way web-core delivers it', async () => {
      let listener: (event: { data?: unknown[] }) => void = () => {};
      const addEventListener = vi.fn(
        (_type: string, fn: typeof listener) => (listener = fn),
      );
      const lynx: Record<string, unknown> = {
        getEngine: () => ({ addEventListener }),
      };
      await load({ mainThread: true, lynx });

      listener({ data: [{ theme: 'Dark' }] });

      expect(addEventListener).toHaveBeenCalledWith(
        '__UpdateGlobalProps',
        expect.any(Function),
      );
      expect(lynx['__globalProps']).toEqual({ theme: 'Dark' });
    });

    it('treats an __UpdateGlobalProps event without data as no change', async () => {
      let listener: (event: { data?: unknown[] }) => void = () => {};
      const lynx: Record<string, unknown> = {
        __globalProps: { theme: 'Light' },
        getEngine: () => ({
          addEventListener: (_type: string, fn: typeof listener) =>
            (listener = fn),
        }),
      };
      await load({ mainThread: true, lynx });

      listener({});

      expect(lynx['__globalProps']).toEqual({ theme: 'Light' });
    });

    it('does not listen on the engine context on the background thread', async () => {
      const getEngine = vi.fn();

      await load({ mainThread: false, lynx: { getEngine } });

      expect(getEngine).not.toHaveBeenCalled();
    });
  });

  describe('host updates on the background thread', () => {
    const loadBackground = async (lynx: Record<string, unknown> = {}) => {
      const app: Record<string, any> = { _params: { initData: {} } };
      const emit = vi.fn();
      Object.assign(lynx, {
        getApp: () => app,
        getJSModule: () => ({ emit }),
      });
      await load({ mainThread: false, lynx });
      return { app, emit, lynx };
    };

    it('updateCardData merges the update into lynx.__initData', async () => {
      const { app, lynx } = await loadBackground();
      lynx['__initData'] = { userId: 'abc' };

      app['updateCardData']({ theme: 'dark' });

      expect(lynx['__initData']).toEqual({ userId: 'abc', theme: 'dark' });
    });

    it('updateCardData replaces lynx.__initData on a reset', async () => {
      const { app, lynx } = await loadBackground();
      lynx['__initData'] = { userId: 'abc' };

      app['updateCardData']({ theme: 'dark' }, { type: 1 });

      expect(lynx['__initData']).toEqual({ theme: 'dark' });
    });

    it('updateCardData drops the performance timing flag', async () => {
      const { app, lynx } = await loadBackground();

      app['updateCardData']({ theme: 'dark', __lynx_timing_flag: 'x' });

      expect(lynx['__initData']).toEqual({ theme: 'dark' });
    });

    it('updateCardData emits onDataChanged with the update', async () => {
      const { app, emit } = await loadBackground();

      app['updateCardData']({ theme: 'dark' });

      expect(emit).toHaveBeenCalledWith('onDataChanged', [{ theme: 'dark' }]);
    });

    it('updateCardData treats a missing update as no change', async () => {
      const { app, lynx } = await loadBackground();
      lynx['__initData'] = { userId: 'abc' };

      app['updateCardData']();

      expect(lynx['__initData']).toEqual({ userId: 'abc' });
    });

    it('updateGlobalProps emits onGlobalPropsChanged with the merged props', async () => {
      const { app, emit, lynx } = await loadBackground({
        __globalProps: { appLocale: 'en-US' },
      });

      app['updateGlobalProps']({ theme: 'Dark' });

      expect(lynx['__globalProps']).toEqual({
        appLocale: 'en-US',
        theme: 'Dark',
      });
      expect(emit).toHaveBeenCalledWith('onGlobalPropsChanged', [
        { appLocale: 'en-US', theme: 'Dark' },
      ]);
    });

    it('applies updates when lynx has no GlobalEventEmitter', async () => {
      const app: Record<string, any> = { _params: null };
      const lynx: Record<string, unknown> = { getApp: () => app };
      await load({ mainThread: false, lynx });

      app['updateGlobalProps']({ theme: 'Dark' });

      expect(lynx['__globalProps']).toEqual({ theme: 'Dark' });
    });
  });

  describe('worklet registration + invocation', () => {
    beforeEach(async () => {
      await load({ mainThread: true });
    });

    it('registerWorklet stores a fn that runWorklet can invoke by _wkltId', () => {
      const fn = vi.fn().mockReturnValue('result');
      globalThis.registerWorklet('type', 'my-id', fn);
      const result = (globalThis as any).runWorklet({ _wkltId: 'my-id' }, [
        'arg1',
      ]);
      expect(fn).toHaveBeenCalledWith('arg1');
      expect(result).toBe('result');
    });

    // Lynx calls runWorklet on the main thread only. Installed on the
    // background thread too, it kept MainThreadElement and LynxAnimation in
    // that thread's script (issue #717).
    it('leaves runWorklet off the background thread', async () => {
      delete (globalThis as any).runWorklet;
      await load({ mainThread: false });

      expect((globalThis as any).runWorklet).toBeUndefined();
    });

    it('exposes __workletRefMap as the shared main-thread ref map', () => {
      expect(globalThis.__workletRefMap).toBeTypeOf('object');
    });

    it('runWorklet invokes a direct function (legacy path)', () => {
      const fn = vi.fn().mockReturnValue(42);
      const result = (globalThis as any).runWorklet(fn, ['a', 'b']);
      expect(fn).toHaveBeenCalledWith('a', 'b');
      expect(result).toBe(42);
    });

    // On Lynx for Web, a handler added or removed while an event runs waits
    // for it to finish: web-core throws for a change meanwhile (#459).
    it('runWorklet makes the web wait for the event before changing handlers', async () => {
      const { addNativeEvent } =
        await import('./lynx-element/event-registration');
      globalThis.__AddEvent = vi.fn();
      vi.stubGlobal('__WEB__', true);
      const element = {} as never;
      const result = (globalThis as any).runWorklet(() => {
        addNativeEvent(element, 'bindEvent', 'tap', undefined);
        return 'handled';
      }, []);
      expect(result).toBe('handled');
      expect(__AddEvent).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(__AddEvent).toHaveBeenCalledWith(
        element,
        'bindEvent',
        'tap',
        undefined,
      );

      vi.stubGlobal('__WEB__', false);
      (globalThis as any).runWorklet(() => {
        addNativeEvent(element, 'bindEvent', 'scroll', undefined);
      }, []);
      expect(__AddEvent).toHaveBeenCalledTimes(2);
    });

    // Native Lynx holds the handlers on an event's path while it calls
    // runWorklet for each, and runs the microtasks one queued before the
    // next: a handler replaced there, as an `@if` closed by a tick takes its
    // elements' off, waits for the task to end, or Lynx reads it freed.
    it('runWorklet makes iOS and Android replace a handler after the task', async () => {
      vi.useFakeTimers();
      try {
        const { replaceNativeEvent } =
          await import('./lynx-element/event-registration');
        globalThis.__AddEvent = vi.fn();
        vi.stubGlobal('__WEB__', false);
        const element = {} as never;
        const result = (globalThis as any).runWorklet(() => {
          queueMicrotask(() =>
            replaceNativeEvent(element, 'catchEvent', 'tap', undefined),
          );
          return 'handled';
        }, []);
        expect(result).toBe('handled');
        await Promise.resolve();
        expect(__AddEvent).not.toHaveBeenCalled();

        vi.runAllTimers();
        expect(__AddEvent).toHaveBeenCalledExactlyOnceWith(
          element,
          'catchEvent',
          'tap',
          undefined,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('runWorklet unwraps a { _fn } gesture handle', () => {
      const fn = vi.fn().mockReturnValue('gestured');
      const result = (globalThis as any).runWorklet({ _fn: fn }, ['evt']);
      expect(fn).toHaveBeenCalledWith('evt');
      expect(result).toBe('gestured');
    });

    it('runWorklet transforms params before calling a registered worklet', () => {
      const received: unknown[] = [];
      globalThis.registerWorklet('type', 'transform', (...args: unknown[]) => {
        received.push(...args);
      });
      const ref = { current: 'el' };
      globalThis.__workletRefMap[5] = ref;
      (globalThis as any).runWorklet({ _wkltId: 'transform' }, [{ _wvid: 5 }]);
      expect(received[0]).toBe(ref);
    });

    it('runWorklet does nothing when the _wkltId is not registered', () => {
      expect(() =>
        (globalThis as any).runWorklet({ _wkltId: 'missing' }, []),
      ).not.toThrow();
    });

    it('runWorklet returns undefined for a non-matching context object', () => {
      expect((globalThis as any).runWorklet({}, [])).toBeUndefined();
    });

    it('warns in dev mode when a worklet _wkltId is not registered', async () => {
      await load({ mainThread: true });
      vi.stubGlobal('__DEV__', true);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      (globalThis as any).runWorklet({ _wkltId: 'ghost' }, []);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Worklet not found: ghost'),
      );
      warn.mockRestore();
    });
  });

  describe('SSR callback registration', () => {
    it('registers ssrEncode/ssrHydrate on the main thread when __ENABLE_SSR__ is enabled', async () => {
      delete (globalThis as any).ssrEncode;
      delete (globalThis as any).ssrHydrate;
      vi.stubGlobal('__ENABLE_SSR__', true);
      await load({ mainThread: true });
      expect((globalThis as any).ssrEncode).toBeTypeOf('function');
      expect((globalThis as any).ssrHydrate).toBeTypeOf('function');
    });

    // The engine calls both on the main thread's VM only, where the element
    // tree is. Installed on the background thread too, they kept the
    // runtime's element layer in its script for nothing (issue #742).
    it('does not register SSR callbacks on the background thread', async () => {
      delete (globalThis as any).ssrEncode;
      delete (globalThis as any).ssrHydrate;
      vi.stubGlobal('__ENABLE_SSR__', true);
      await load({ mainThread: false });
      expect((globalThis as any).ssrEncode).toBeUndefined();
      expect((globalThis as any).ssrHydrate).toBeUndefined();
    });

    it('does not register SSR callbacks when __ENABLE_SSR__ is disabled', async () => {
      delete (globalThis as any).ssrEncode;
      delete (globalThis as any).ssrHydrate;
      vi.stubGlobal('__ENABLE_SSR__', false);
      await load({ mainThread: false });
      expect((globalThis as any).ssrEncode).toBeUndefined();
    });
  });

  describe('the in-place worklet global', () => {
    beforeEach(async () => {
      await load({ mainThread: false });
    });

    it('__lynxRunMainThreadWorklet runs a registered worklet in-place', () => {
      const fn = vi.fn().mockReturnValue('ran');
      globalThis.registerWorklet('main-thread', 'direct', fn);
      const result = globalThis.__lynxRunMainThreadWorklet('direct', ['x']);
      expect(fn).toHaveBeenCalledWith('x');
      expect(result).toBe('ran');
    });

    it('__lynxRunMainThreadWorklet throws when the worklet is not found', () => {
      expect(() => globalThis.__lynxRunMainThreadWorklet('nope', [])).toThrow(
        /Main-thread worklet not found: nope/,
      );
    });

    it("runs worklets, and names a missing one, without the background thread's bookkeeping in an app's bundle", async () => {
      // The build drops it from the main-thread script (issue #707).
      vi.stubGlobal('__LYNX_TESTING_ENV__', false);
      await load({ mainThread: true });
      globalThis.registerWorklet('main-thread', 'direct', () => 'ran');
      expect(globalThis.__lynxRunMainThreadWorklet('direct', [])).toBe('ran');
      expect(() => globalThis.__lynxRunMainThreadWorklet('nope', [])).toThrow(
        '[angular-lynx] Main-thread worklet not found: nope.',
      );
    });
  });

  describe('main-thread cross-thread RPC', () => {
    it('resolves a pending runOnBackground promise on BgFunctionCallRet', async () => {
      const fake = makeFakeJSContext();
      await load({ mainThread: true, lynx: { getJSContext: () => fake.ctx } });

      const promise = (globalThis as any).runOnBackground(
        { _wkltId: 'bg' },
        'arg',
      );
      // The request was dispatched to the background thread.
      const req = fake.dispatched.find(
        (e) => e.type === 'Lynx.Worklet.runOnBackground',
      )!;
      const { resolveId } = JSON.parse(req.data);

      fake.listeners['Lynx.Worklet.BgFunctionCallRet']({
        data: JSON.stringify({ resolveId, returnValue: 'done' }),
      });

      await expect(promise).resolves.toBe('done');
    });

    // Issue #1592: the background thread holds a call from a build it has
    // replaced until the main thread applies the same hot update.
    it('stamps each call with the build this thread runs, in a build with hot updates', async () => {
      const fake = makeFakeJSContext();
      await load({ mainThread: true, lynx: { getJSContext: () => fake.ctx } });
      let build = 'first';
      (globalThis as any).__LYNX_ANGULAR_HOT_BUILD__ = () => build;

      void (globalThis as any).runOnBackground({ _wkltId: 'bg' });
      build = 'second';
      void (globalThis as any).runOnBackground({ _wkltId: 'bg' });
      delete (globalThis as any).__LYNX_ANGULAR_HOT_BUILD__;
      void (globalThis as any).runOnBackground({ _wkltId: 'bg' });

      const builds = fake.dispatched
        .filter((e) => e.type === 'Lynx.Worklet.runOnBackground')
        .map((e) => JSON.parse(e.data).build);
      expect(builds).toEqual(['first', 'second', undefined]);
    });

    it('rejects a pending runOnBackground promise when the response has an error', async () => {
      const fake = makeFakeJSContext();
      await load({ mainThread: true, lynx: { getJSContext: () => fake.ctx } });

      const promise = (globalThis as any).runOnBackground({ _wkltId: 'bg' });
      const req = fake.dispatched.find(
        (e) => e.type === 'Lynx.Worklet.runOnBackground',
      )!;
      const { resolveId } = JSON.parse(req.data);

      fake.listeners['Lynx.Worklet.BgFunctionCallRet']({
        data: JSON.stringify({ resolveId, error: 'bg failed' }),
      });

      await expect(promise).rejects.toThrow('bg failed');
    });

    it('ignores a BgFunctionCallRet with no matching pending resolver', async () => {
      const fake = makeFakeJSContext();
      await load({ mainThread: true, lynx: { getJSContext: () => fake.ctx } });
      expect(() =>
        fake.listeners['Lynx.Worklet.BgFunctionCallRet']({
          data: JSON.stringify({ resolveId: 999, returnValue: 'x' }),
        }),
      ).not.toThrow();
    });

    it('rejects runOnBackground when dispatchEvent throws', async () => {
      const throwingCtx = {
        addEventListener: () => {},
        dispatchEvent: () => {
          throw new Error('dispatch failed');
        },
      };
      await load({
        mainThread: true,
        lynx: { getJSContext: () => throwingCtx },
      });
      await expect(
        (globalThis as any).runOnBackground({ _wkltId: 'bg' }),
      ).rejects.toThrow('dispatch failed');
    });

    it('swallows a getJSContext that throws during listener setup', async () => {
      await expect(
        load({
          mainThread: true,
          lynx: {
            getJSContext: () => {
              throw new Error('no context');
            },
          },
        }),
      ).resolves.toBeDefined();
      // runOnBackground is still registered even though listeners failed to bind.
      expect((globalThis as any).runOnBackground).toBeTypeOf('function');
    });

    it('registers no listeners when lynx has no getJSContext', async () => {
      await expect(load({ mainThread: true, lynx: {} })).resolves.toBeDefined();
    });
  });

  // The testing library's environment emulates both threads in one realm,
  // and loads the runtime once, on its main thread (issue #467).
  describe('runOnBackground in the testing environment', () => {
    /**
     * Wires the environment's contexts as it does: the main thread's
     * getJSContext() delivers to the background thread's getCoreContext(),
     * and back.
     */
    const loadInEnvironment = async (backgroundRealm?: {
      owns(id: string): boolean;
      call(data: string): void;
    }) => {
      const main = makeFakeJSContext();
      const background = makeFakeJSContext();
      main.ctx.dispatchEvent = (event) =>
        background.listeners[event.type]?.({ data: event.data });
      background.ctx.dispatchEvent = (event) =>
        main.listeners[event.type]?.({ data: event.data });
      vi.stubGlobal('lynxTestingEnv', {
        backgroundThread: {
          globalThis: { lynx: { getCoreContext: () => background.ctx } },
        },
        backgroundRealm,
      });
      await load({ mainThread: true, lynx: { getJSContext: () => main.ctx } });
      return { main, background };
    };

    it("runs the function on the environment's background thread", async () => {
      const { background } = await loadInEnvironment();
      globalThis.registerWorklet('background', 'double', (n: number) => n * 2);

      await expect(
        (globalThis as any).runOnBackground({ _wkltId: 'double' }, 21),
      ).resolves.toBe(42);
      expect(Object.keys(background.listeners)).toContain(
        'Lynx.Worklet.runOnBackground',
      );
    });

    // ng test's background realm, which loads the app's background modules
    // with only the background thread's globals (issue #1276).
    it('hands the background realm the calls to its functions, and runs the others here', async () => {
      const calls: string[] = [];
      const { background } = await loadInEnvironment({
        owns: (id) => id.startsWith('realm:'),
        call: (data) => {
          calls.push(data);
          const { resolveId } = JSON.parse(data);
          // The realm answers on the background thread, as a device does.
          background.ctx.dispatchEvent({
            type: 'Lynx.Worklet.BgFunctionCallRet',
            data: JSON.stringify({ resolveId, returnValue: 'from the realm' }),
          });
        },
      });
      globalThis.registerWorklet('background', 'realm:0', () => 'from here');
      globalThis.registerWorklet('background', 'spec', () => 'from here');

      await expect(
        (globalThis as any).runOnBackground({ _wkltId: 'realm:0' }, 1),
      ).resolves.toBe('from the realm');
      await expect(
        (globalThis as any).runOnBackground({ _wkltId: 'spec' }),
      ).resolves.toBe('from here');
      expect(calls.map((data) => JSON.parse(data))).toEqual([
        expect.objectContaining({
          worklet: { _wkltId: 'realm:0' },
          params: [1],
        }),
      ]);
    });

    it('listens on each context once', async () => {
      const { main, background } = await loadInEnvironment();
      const added = vi.fn();
      for (const ctx of [main.ctx, background.ctx]) {
        const addEventListener = ctx.addEventListener;
        ctx.addEventListener = (type, fn) => {
          added(type);
          addEventListener(type, fn);
        };
      }
      globalThis.registerWorklet('background', 'one', () => 1);

      await (globalThis as any).runOnBackground({ _wkltId: 'one' });
      await (globalThis as any).runOnBackground({ _wkltId: 'one' });

      // The main thread's context listened as the module loaded.
      expect(added.mock.calls).toEqual([['Lynx.Worklet.runOnBackground']]);
    });

    it("doesn't answer in place in an app's bundle, where the build says it never runs in one", async () => {
      // So the background thread's half isn't in the main-thread script.
      vi.stubGlobal('__LYNX_TESTING_ENV__', false);
      const { background } = await loadInEnvironment();
      globalThis.registerWorklet('background', 'double', (n: number) => n * 2);

      void (globalThis as any).runOnBackground({ _wkltId: 'double' }, 21);

      expect(background.listeners).toEqual({});
    });
  });

  describe('background-thread cross-thread RPC', () => {
    // Regression: the background thread hears the main thread on
    // getCoreContext(). Listening on getJSContext() (its own context) meant
    // native runOnBackground() requests from Angular event handlers, which run
    // on the main thread, never arrived.
    it('listens on getCoreContext, not getJSContext', async () => {
      const core = makeFakeJSContext();
      const js = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => core.ctx, getJSContext: () => js.ctx },
      });

      // The modules it loads listen there too, such as the relay in
      // background-call.ts.
      expect(Object.keys(core.listeners)).toContain(
        'Lynx.Worklet.runOnBackground',
      );
      expect(js.listeners).toEqual({});
    });

    it('registers no listeners when lynx has no getCoreContext', async () => {
      await expect(
        load({ mainThread: false, lynx: {} }),
      ).resolves.toBeDefined();
    });

    it('executes runOnBackground requests from the main thread and replies', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });

      const worklet = vi.fn().mockReturnValue('bg-result');
      globalThis.registerWorklet('background', 'bg-fn', worklet);

      fake.listeners['Lynx.Worklet.runOnBackground']({
        data: JSON.stringify({
          worklet: { _wkltId: 'bg-fn' },
          params: ['a'],
          resolveId: 3,
        }),
      });

      expect(worklet).toHaveBeenCalledWith('a');
      const ret = fake.dispatched.find(
        (e) => e.type === 'Lynx.Worklet.BgFunctionCallRet',
      )!;
      expect(JSON.parse(ret.data)).toMatchObject({
        resolveId: 3,
        returnValue: 'bg-result',
      });
    });

    describe('in a build with hot updates (issue #1592)', () => {
      const request = (build?: string) => ({
        data: JSON.stringify({
          worklet: { _wkltId: 'bg-fn' },
          params: ['a'],
          resolveId: 5,
          build,
        }),
      });

      it('asks the hot update client whether a call may run, with its build', async () => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const worklet = vi.fn().mockReturnValue('bg-result');
        globalThis.registerWorklet('background', 'bg-fn', worklet);
        const held: Array<() => void> = [];
        const admit = vi.fn((_build: string, run: () => void) => {
          held.push(run);
        });
        (globalThis as any).__LYNX_ANGULAR_ADMIT_CALL__ = admit;

        fake.listeners['Lynx.Worklet.runOnBackground'](request('old'));

        // Held: nothing runs or replies until the client lets it.
        expect(admit).toHaveBeenCalledWith(
          'old',
          expect.any(Function),
          expect.any(Function),
        );
        expect(worklet).not.toHaveBeenCalled();
        expect(fake.dispatched).toEqual([]);

        held[0]();
        expect(worklet).toHaveBeenCalledWith('a');
        expect(JSON.parse(fake.dispatched[0].data)).toMatchObject({
          resolveId: 5,
          returnValue: 'bg-result',
        });
      });

      it("replies with the client's error for a call it refuses, without running it", async () => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const worklet = vi.fn();
        globalThis.registerWorklet('background', 'bg-fn', worklet);
        (globalThis as any).__LYNX_ANGULAR_ADMIT_CALL__ = (
          _build: string,
          _run: () => void,
          refuse: (reason: string) => void,
        ) => refuse('reloading');

        fake.listeners['Lynx.Worklet.runOnBackground'](request('old'));

        expect(worklet).not.toHaveBeenCalled();
        expect(fake.dispatched).toEqual([
          {
            type: 'Lynx.Worklet.BgFunctionCallRet',
            data: JSON.stringify({ resolveId: 5, error: 'reloading' }),
          },
        ]);
      });

      it('runs a call that carries no build at once', async () => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const worklet = vi.fn();
        globalThis.registerWorklet('background', 'bg-fn', worklet);
        const admit = vi.fn();
        (globalThis as any).__LYNX_ANGULAR_ADMIT_CALL__ = admit;

        fake.listeners['Lynx.Worklet.runOnBackground'](request());

        expect(admit).not.toHaveBeenCalled();
        expect(worklet).toHaveBeenCalledWith('a');
      });
    });

    it("runs the call itself in an app's bundle, which never runs in ng test's background realm", async () => {
      vi.stubGlobal('__LYNX_TESTING_ENV__', false);
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const worklet = vi.fn().mockReturnValue('bg-result');
      globalThis.registerWorklet('background', 'bg-fn', worklet);

      fake.listeners['Lynx.Worklet.runOnBackground']({
        data: JSON.stringify({
          worklet: { _wkltId: 'bg-fn' },
          params: ['a'],
          resolveId: 4,
        }),
      });

      expect(worklet).toHaveBeenCalledWith('a');
    });

    it('captures a thrown worklet error in the runOnBackground reply', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });

      globalThis.registerWorklet('background', 'bg-boom', () => {
        throw new Error('bg boom');
      });

      fake.listeners['Lynx.Worklet.runOnBackground']({
        data: JSON.stringify({
          worklet: { _wkltId: 'bg-boom' },
          params: [],
          resolveId: 4,
        }),
      });

      const ret = fake.dispatched.find(
        (e) => e.type === 'Lynx.Worklet.BgFunctionCallRet',
      )!;
      expect(JSON.parse(ret.data).error).toContain('bg boom');
    });

    // Regression: an async background function, such as one that awaits
    // fetch(), used to resolve to {} for the caller, and its rejection went
    // unhandled.
    it('awaits an async background function and replies with its result', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      globalThis.registerWorklet('background', 'fetches', async (n: number) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { doubled: n * 2 };
      });

      expect(
        await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'fetches',
          [21],
        ),
      ).toEqual({ resolveId: 9, returnValue: { doubled: 42 } });
    });

    it("sends an async background function's rejection back as the error", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      globalThis.registerWorklet('background', 'rejects', async () => {
        throw new Error('offline');
      });

      expect(
        await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'rejects',
          [],
        ),
      ).toEqual({ resolveId: 9, error: 'offline' });
    });

    it("hands a MainThreadRef the main thread passed to the function as the background thread's ref", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      // A module-level ref, with the ID the build gives it: the only kind the
      // background thread has a copy of.
      const ref = { current: 'bg-copy' };
      globalThis.__workletRefMap['a1b2c3d4e5:0'] = ref;
      const fn = vi.fn();
      globalThis.registerWorklet('background', 'bg-ref', fn);

      await call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        'bg-ref',
        [{ _wvid: 'a1b2c3d4e5:0' }, { elementRefptr: 1 }],
      );

      expect(fn.mock.calls[0]![0]).toBe(ref);
      // Element handles stay plain: MainThreadElement is main-thread only.
      expect(fn.mock.calls[0]![1]).toEqual({ elementRefptr: 1 });
    });

    it('replies with an error for a background function this thread never registered', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const reply = await call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        'missing-bg',
        [],
      );

      expect(reply['error']).toContain(
        'Background function not found: missing-bg',
      );
    });

    // Issue #1169: the ID is a hash, so the error names the file the
    // background entry loaded it from, and that the file failed to load.
    it('names the file of a background function whose module failed to load', async () => {
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules } = await import('./background-modules');
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/b.ts',
          () => Promise.reject(new Error('__CreateView is not defined')),
        ],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const reply = await call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );

      expect(reply['error']).toContain(
        "Background function not found: 3f9a1c2b7d:0. It's defined in src/app/b.ts, which failed to load on the background thread (Error: __CreateView is not defined)",
      );
      consoleError.mockRestore();
    });

    // The background entry's modules load in microtasks, and a call from
    // the main thread can arrive before them.
    it('answers a call that arrives before the module defining its function has loaded', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules } = await import('./background-modules');
      let finishLoading!: () => void;
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/b.ts',
          () =>
            new Promise<void>((resolve) => {
              finishLoading = () => {
                (globalThis as any).registerWorklet(
                  'background',
                  '3f9a1c2b7d:0',
                  (text: string) => `${text} back`,
                );
                resolve();
              };
            }),
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        ['hi'],
      );
      finishLoading();

      expect((await reply)['returnValue']).toBe('hi back');
    });

    // Issue #1494: an entry that calls bootstrapApplication() without
    // awaiting it, then awaits something else, declares its function after
    // the bootstrap released the calls that waited for it.
    it("answers a call to a function the app's entry declares after its bootstrap", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      let declare!: () => void;
      ɵloadBackgroundModules([
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>((resolve) => {
              markAppEntryBootstrapped();
              declare = () => {
                (globalThis as any).registerWorklet(
                  'background',
                  'mmmmmmmmmm:0',
                  () => 'pong',
                );
                resolve();
              };
            }),
          true,
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        'mmmmmmmmmm:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      declare();

      expect((await reply)['returnValue']).toBe('pong');
    });

    // Issue #1578: a module that imports an entry that awaits its bootstrap
    // never runs on the background thread, as its code waits for the entry's.
    // Calls to every other module's functions waited for it for good.
    it('answers a call to another module once the entry bootstraps, though a module that imports the entry never loads', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/counter.ts',
          async () => {
            globalThis.registerWorklet(
              'background',
              '3f9a1c2b7d:0',
              () => 'counted',
            );
          },
        ],
        // Imports src/main.ts, so it waits for the entry, which never ends.
        ['5e6f7a8b9c', 'src/app/uses-main.ts', () => new Promise(() => {})],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );

      expect((await reply)['returnValue']).toBe('counted');
    });

    // A module that awaits something of its own at top level may define a
    // function above the await that reads what it sets up below.
    it("answers a call to a function of a module still loading once the entry bootstraps, after the module's setup below an await", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      let setUp!: () => void;
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/settings.ts',
          async () => {
            let settings: { value: string } | undefined;
            globalThis.registerWorklet(
              'background',
              '3f9a1c2b7d:0',
              () => settings!.value,
            );
            await new Promise<void>((resolve) => (setUp = resolve));
            settings = { value: 'set up' };
          },
        ],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      setUp();

      expect((await reply)['returnValue']).toBe('set up');
    });

    // A hot update can run the function's module again while a call waits,
    // and the module can register the function again before it has set up.
    // Issue #1592: the round a call starts over in can be a hot update's that
    // the main thread hasn't applied yet.
    it.each([
      ['runs it once the gate lets it', 'release', { returnValue: 'second' }],
      [
        "replies with the gate's error, without running it, when the gate refuses it",
        'refuse',
        { error: 'reloading' },
      ],
    ] as const)(
      'asks the hot update gate again before a call starts over in a new round, and %s',
      async (_name, outcome, expected) => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
          await import('./background-modules');
        const entry = () =>
          new Promise<void>(() => {
            markAppEntryBootstrapped();
          });
        const ran: string[] = [];
        const settingsModule = (value: string) => {
          let setUp!: () => void;
          const load = async () => {
            globalThis.registerWorklet('background', '3f9a1c2b7d:0', () => {
              ran.push(value);
              return value;
            });
            await new Promise<void>((resolve) => (setUp = resolve));
          };
          return { load, setUp: () => setUp() };
        };
        // The gate admits the call as it arrives, and holds it after that.
        const held: Array<{
          build: string;
          run: () => void;
          refuse: (reason: string) => void;
        }> = [];
        let admitted = false;
        (globalThis as any).__LYNX_ANGULAR_ADMIT_CALL__ = (
          build: string,
          run: () => void,
          refuse: (reason: string) => void,
        ) => {
          if (admitted) {
            held.push({ build, run, refuse });
            return;
          }
          admitted = true;
          run();
        };
        const first = settingsModule('first');
        ɵloadBackgroundModules([
          ['3f9a1c2b7d', 'src/app/settings.ts', first.load],
          ['mmmmmmmmmm', 'src/main.ts', entry, true],
        ]);
        fake.listeners['Lynx.Worklet.runOnBackground']({
          data: JSON.stringify({
            worklet: { _wkltId: '3f9a1c2b7d:0' },
            params: [],
            resolveId: 9,
            build: 'old',
          }),
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        const second = settingsModule('second');

        // A hot update starts the next round while the call waits.
        first.setUp();
        ɵloadBackgroundModules([
          ['3f9a1c2b7d', 'src/app/settings.ts', second.load],
          ['mmmmmmmmmm', 'src/main.ts', entry, true],
        ]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        second.setUp();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(held.map((call) => call.build)).toEqual(['old']);
        expect(ran).toEqual([]);
        expect(fake.dispatched).toEqual([]);

        if (outcome === 'release') held[0].run();
        else held[0].refuse('reloading');
        const reply = await vi.waitFor(() => {
          const event = fake.dispatched.find(
            (e) => e.type === 'Lynx.Worklet.BgFunctionCallRet',
          );
          if (!event) throw new Error('no reply yet');
          return JSON.parse(event.data);
        });
        expect(reply).toEqual({ resolveId: 9, ...expected });
        expect(ran).toEqual(outcome === 'release' ? ['second'] : []);
      },
    );

    it("waits again for the function's module when a hot update runs it again during the call's wait", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      const entry = () =>
        new Promise<void>(() => {
          markAppEntryBootstrapped();
        });
      /**
       * The module, which registers its function, then sets up `value`.
       */
      const settingsModule = (value: string) => {
        let setUp!: () => void;
        const load = async () => {
          let settings: { value: string } | undefined;
          globalThis.registerWorklet(
            'background',
            '3f9a1c2b7d:0',
            () => settings!.value,
          );
          await new Promise<void>((resolve) => (setUp = resolve));
          settings = { value };
        };
        return { load, setUp: () => setUp() };
      };
      const first = settingsModule('first');
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', first.load],
        ['mmmmmmmmmm', 'src/main.ts', entry, true],
      ]);
      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = settingsModule('second');

      // The first run finishes as the update starts the next round.
      first.setUp();
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', second.load],
        ['mmmmmmmmmm', 'src/main.ts', entry, true],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      second.setUp();

      expect((await reply)['returnValue']).toBe('second');
    });

    // An update that replaces the entry too starts a round in which a module
    // still loading has no wait of its own until the new entry bootstraps.
    it("waits for a replaced entry to bootstrap when a hot update runs the function's module again during the call's wait", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const {
        ɵloadBackgroundModules,
        ɵnoteAppEntryReplaced,
        markAppEntryBootstrapped,
      } = await import('./background-modules');
      /**
       * The module, which registers its function, then sets up `value`.
       */
      const settingsModule = (value: string) => {
        let setUp!: () => void;
        const load = async () => {
          let settings: { value: string } | undefined;
          globalThis.registerWorklet(
            'background',
            '3f9a1c2b7d:0',
            () => settings!.value,
          );
          await new Promise<void>((resolve) => (setUp = resolve));
          settings = { value };
        };
        return { load, setUp: () => setUp() };
      };
      const first = settingsModule('first');
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', first.load],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);
      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = settingsModule('second');

      // The update replaces the entry too, which hasn't bootstrapped again
      // when the first run finishes.
      ɵnoteAppEntryReplaced();
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', second.load],
        ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
      ]);
      first.setUp();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fake.dispatched).toEqual([]);
      second.setUp();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fake.dispatched).toEqual([]);
      markAppEntryBootstrapped();

      expect((await reply)['returnValue']).toBe('second');
    });

    // The function's module can finish loading in the new round before the
    // replaced entry bootstraps: that round still holds new calls, and so
    // the call that waited.
    it("waits for a replaced entry to bootstrap though the function's module has loaded in the update's round", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const {
        ɵloadBackgroundModules,
        ɵnoteAppEntryReplaced,
        markAppEntryBootstrapped,
      } = await import('./background-modules');
      /**
       * The module, which registers its function, then sets up `value`.
       */
      const settingsModule = (value: string) => {
        let setUp!: () => void;
        const load = async () => {
          let settings: { value: string } | undefined;
          globalThis.registerWorklet(
            'background',
            '3f9a1c2b7d:0',
            () => settings!.value,
          );
          await new Promise<void>((resolve) => (setUp = resolve));
          settings = { value };
        };
        return { load, setUp: () => setUp() };
      };
      const first = settingsModule('first');
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', first.load],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);
      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        '3f9a1c2b7d:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = settingsModule('second');
      ɵnoteAppEntryReplaced();
      ɵloadBackgroundModules([
        ['3f9a1c2b7d', 'src/app/settings.ts', second.load],
        ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      second.setUp();
      await new Promise((resolve) => setTimeout(resolve, 0));
      first.setUp();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fake.dispatched).toEqual([]);
      markAppEntryBootstrapped();

      expect((await reply)['returnValue']).toBe('second');
    });

    // The old round's wait can run out after a newer round has defined the
    // function: the newer round answers the call.
    it("answers from the update's round when the call's wait in the old round times out", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      const entry = () =>
        new Promise<void>(() => {
          markAppEntryBootstrapped();
        });
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/settings.ts',
          () =>
            new Promise<void>(() => {
              globalThis.registerWorklet(
                'background',
                '3f9a1c2b7d:0',
                () => 'first',
              );
            }),
        ],
        ['mmmmmmmmmm', 'src/main.ts', entry, true],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.useFakeTimers();
      try {
        const reply = call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [],
        );
        await vi.advanceTimersByTimeAsync(0);
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/settings.ts',
            async () => {
              globalThis.registerWorklet(
                'background',
                '3f9a1c2b7d:0',
                () => 'second',
              );
            },
          ],
          ['mmmmmmmmmm', 'src/main.ts', entry, true],
        ]);
        await vi.advanceTimersByTimeAsync(10_000);

        expect((await reply)['returnValue']).toBe('second');
      } finally {
        vi.useRealTimers();
      }
    });

    // The ref's wait ends at the limit without an error, with its module
    // still loading in the round the call waited for: that's no newer round
    // to wait for again, so the call fails, naming the ref.
    it('fails, naming the ref, when a module still loading never creates a ref the call is passed', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      ɵloadBackgroundModules([
        [
          '3f9a1c2b7d',
          'src/app/counter.ts',
          async () => {
            globalThis.registerWorklet(
              'background',
              '3f9a1c2b7d:0',
              () => 'ran',
            );
          },
        ],
        // Imports src/main.ts, so it waits for the entry, which never ends.
        ['5e6f7a8b9c', 'src/app/uses-main.ts', () => new Promise(() => {})],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.useFakeTimers();
      try {
        const reply = call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [{ _wvid: '5e6f7a8b9c:0' }],
        );
        await vi.advanceTimersByTimeAsync(10_000);
        // Not a second wait.
        await vi.advanceTimersByTimeAsync(10_000);

        expect((await reply)['error']).toMatch(
          /^\[angular-lynx\] MainThreadRef not found on the background thread: 5e6f7a8b9c:0\. It's defined in src\/app\/uses-main\.ts/,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('says why a function in a module that imports the entry never came, after the timeout', async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      ɵloadBackgroundModules([
        ['5e6f7a8b9c', 'src/app/uses-main.ts', () => new Promise(() => {})],
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
            }),
          true,
        ],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.useFakeTimers();
      try {
        const reply = call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '5e6f7a8b9c:0',
          [],
        );
        await vi.advanceTimersByTimeAsync(10_000);

        expect((await reply)['error']).toMatch(
          /^\[angular-lynx\] Background function not found: 5e6f7a8b9c:0\. It's defined in src\/app\/uses-main\.ts, .*A module that imports the app's entry/,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    // A held call runs once the code defining the function has run on: the
    // function may read what the statements below its definition create.
    it("answers a held call to a function that reads a binding the app's entry declares below it", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      let declare!: () => void;
      ɵloadBackgroundModules([
        [
          'mmmmmmmmmm',
          'src/main.ts',
          // The entry never finishes loading: the definition alone runs it.
          () =>
            new Promise<void>(() => {
              markAppEntryBootstrapped();
              declare = () => {
                (globalThis as any).registerWorklet(
                  'background',
                  'mmmmmmmmmm:0',
                  () => settings.value,
                );
                const settings = { value: 'pong' };
              };
            }),
          true,
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        'mmmmmmmmmm:0',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      declare();

      expect((await reply)['returnValue']).toBe('pong');
    });

    it("says a function the app's entry never declares, once the entry has loaded", async () => {
      const fake = makeFakeJSContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => fake.ctx },
      });
      const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
        await import('./background-modules');
      let finishLoading!: () => void;
      ɵloadBackgroundModules([
        [
          'mmmmmmmmmm',
          'src/main.ts',
          () =>
            new Promise<void>((resolve) => {
              markAppEntryBootstrapped();
              finishLoading = resolve;
            }),
          true,
        ],
      ]);

      const reply = call(
        fake,
        'Lynx.Worklet.runOnBackground',
        'Lynx.Worklet.BgFunctionCallRet',
        'mmmmmmmmmm:1',
        [],
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      finishLoading();

      expect((await reply)['error']).toBe(
        "[angular-lynx] Background function not found: mmmmmmmmmm:1. It's defined in src/main.ts.",
      );
    });

    // Issue #1522: a call can find its function before the app's entry has
    // created a MainThreadRef it's passed, such as one created below a later
    // `await`. It ran with the ref's { _wvid } marker, so a write to the
    // ref's `current` changed nothing and the call still reported success.
    // Issue #1591: the values a module defines share their IDs with those
    // of the run a hot update replaced, which a call ran when the module's
    // new code failed to load, or which overwrote the new values when the
    // old run resumed from a top-level `await`.
    describe("a hot update that replaces a module's run", () => {
      /**
       * A run of a module, as webpack's `import.meta.webpackHot` is one.
       * `replace()` does what webpack's hot update runtime does to it when an
       * update replaces the module: it runs the dispose handlers, then marks
       * it inactive.
       */
      const moduleRun = () => {
        const handlers: Array<() => void> = [];
        const run = {
          active: true,
          dispose: (handler: () => void) => {
            handlers.push(handler);
          },
        };
        return {
          run,
          replace: () => {
            for (const handler of handlers) handler();
            run.active = false;
          },
        };
      };

      const loadBackground = async () => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        return {
          fake,
          ...(await import('./background-modules')),
          ...(await import('./main-thread/background-fn')),
          ...(await import('./main-thread/main-thread-ref')),
        };
      };

      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

      it("fails a call to a function of the replaced run when the module's new code fails to load", async () => {
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { fake, ɵloadBackgroundModules, backgroundFn } =
          await loadBackground();
        const first = moduleRun();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              backgroundFn(() => 'old', '3f9a1c2b7d:0', first.run);
            },
          ],
        ]);
        await settle();

        first.replace();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            () => Promise.reject(new Error('__CreateView is not defined')),
          ],
        ]);
        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [],
        );

        expect(reply['returnValue']).toBeUndefined();
        expect(reply['error']).toContain(
          "Background function not found: 3f9a1c2b7d:0. It's defined in src/app/b.ts, which failed to load on the background thread (Error: __CreateView is not defined)",
        );
        consoleError.mockRestore();
      });

      it("fails a call passed a ref of the replaced run when the module's new code fails to load", async () => {
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { fake, ɵloadBackgroundModules, MainThreadRef } =
          await loadBackground();
        globalThis.registerWorklet('background', 'fn', () => 'ran');
        const first = moduleRun();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              new MainThreadRef('old', '3f9a1c2b7d:0', first.run);
            },
          ],
        ]);
        await settle();

        first.replace();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            () => Promise.reject(new Error('__CreateView is not defined')),
          ],
        ]);
        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'fn',
          [{ _wvid: '3f9a1c2b7d:0' }],
        );

        expect(reply['error']).toContain(
          "MainThreadRef not found on the background thread: 3f9a1c2b7d:0. It's defined in src/app/b.ts, which failed to load on the background thread",
        );
        consoleError.mockRestore();
      });

      // On the first load, a function a module registers before it throws
      // stays, as it does on a device: only a replaced run's values go.
      it('runs a function the replacement registered before it threw', async () => {
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const { fake, ɵloadBackgroundModules, backgroundFn } =
          await loadBackground();
        const first = moduleRun();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              backgroundFn(() => 'old', '3f9a1c2b7d:0', first.run);
            },
          ],
        ]);
        await settle();

        first.replace();
        const second = moduleRun();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              backgroundFn(() => 'new', '3f9a1c2b7d:0', second.run);
              throw new Error('__CreateView is not defined');
            },
          ],
        ]);
        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [],
        );

        expect(reply['returnValue']).toBe('new');
        consoleError.mockRestore();
      });

      it('keeps the values of a module the update left alone', async () => {
        const { fake, ɵloadBackgroundModules, backgroundFn } =
          await loadBackground();
        const kept = moduleRun();
        const loadKept = async () => {
          backgroundFn(() => 'kept', '3f9a1c2b7d:0', kept.run);
        };
        ɵloadBackgroundModules([['3f9a1c2b7d', 'src/app/b.ts', loadKept]]);
        await settle();

        // The update's round gets the module's first load back, which
        // doesn't run its code again.
        const loaded = Promise.resolve();
        ɵloadBackgroundModules([['3f9a1c2b7d', 'src/app/b.ts', () => loaded]]);
        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [],
        );

        expect(reply['returnValue']).toBe('kept');
      });

      it('keeps the function of the run that replaced a run paused at a top-level await, when the paused run resumes', async () => {
        const { fake, ɵloadBackgroundModules, backgroundFn, MainThreadRef } =
          await loadBackground();
        const first = moduleRun();
        let resume!: () => void;
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              await new Promise<void>((resolve) => (resume = resolve));
              backgroundFn(
                (ref: { current: string }) => `old ${ref.current}`,
                '3f9a1c2b7d:0',
                first.run,
              );
              new MainThreadRef('old ref', '3f9a1c2b7d:1', first.run);
            },
          ],
        ]);
        await settle();

        first.replace();
        const second = moduleRun();
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/b.ts',
            async () => {
              backgroundFn(
                (ref: { current: string }) => `new ${ref.current}`,
                '3f9a1c2b7d:0',
                second.run,
              );
              new MainThreadRef('new ref', '3f9a1c2b7d:1', second.run);
            },
          ],
        ]);
        await settle();
        resume();
        await settle();
        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          '3f9a1c2b7d:0',
          [{ _wvid: '3f9a1c2b7d:1' }],
        );

        expect(reply['returnValue']).toBe('new new ref');
      });

      it("holds calls until the updated entry bootstraps, when the entry's replaced run bootstraps first", async () => {
        const {
          fake,
          ɵloadBackgroundModules,
          ɵnoteAppEntryReplaced,
          backgroundFn,
          markAppEntryBootstrapped,
        } = await loadBackground();
        globalThis.registerWorklet('background', 'fn', () => 'ran');
        const first = moduleRun();
        let resumeFirst!: () => void;
        ɵloadBackgroundModules([
          [
            'mmmmmmmmmm',
            'src/main.ts',
            async () => {
              await new Promise<void>((resolve) => (resumeFirst = resolve));
              markAppEntryBootstrapped(first.run);
              await new Promise(() => {});
            },
            true,
          ],
        ]);
        await settle();

        ɵnoteAppEntryReplaced();
        first.replace();
        const second = moduleRun();
        let bootstrapSecond!: () => void;
        ɵloadBackgroundModules([
          [
            'mmmmmmmmmm',
            'src/main.ts',
            async () => {
              backgroundFn(() => 'new', 'mmmmmmmmmm:0', second.run);
              await new Promise<void>((resolve) => (bootstrapSecond = resolve));
              markAppEntryBootstrapped(second.run);
              await new Promise(() => {});
            },
            true,
          ],
        ]);
        const reply = call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'fn',
          [],
        );
        resumeFirst();
        await settle();
        expect(fake.dispatched).toEqual([]);
        bootstrapSecond();

        expect((await reply)['returnValue']).toBe('ran');
      });
    });

    describe('a MainThreadRef the call is passed', () => {
      /**
       * Loads an entry that bootstraps, defines `mmmmmmmmmm:0`, which writes
       * to the ref it's passed and answers with what it got, and creates the
       * ref `mmmmmmmmmm:1` when the test calls `createRef()`.
       */
      const loadEntry = async (opts: { finishes: boolean }) => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
          await import('./background-modules');
        const { MainThreadRef } = await import('./main-thread/main-thread-ref');
        let createRef!: () => void;
        let finish!: () => void;
        let ref: InstanceType<typeof MainThreadRef<string>> | undefined;
        ɵloadBackgroundModules([
          [
            'mmmmmmmmmm',
            'src/main.ts',
            () =>
              new Promise<void>((resolve) => {
                markAppEntryBootstrapped();
                (globalThis as any).registerWorklet(
                  'background',
                  'mmmmmmmmmm:0',
                  (passed: { current: string }) => {
                    passed.current = 'written';
                    return passed instanceof MainThreadRef;
                  },
                );
                createRef = () => {
                  ref = new MainThreadRef('initial', 'mmmmmmmmmm:1');
                };
                finish = opts.finishes ? resolve : () => {};
              }),
            true,
          ],
        ]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        return {
          fake,
          createRef: () => createRef(),
          finish: () => finish(),
          ref: () => ref,
        };
      };

      const callWithRef = (fake: ReturnType<typeof makeFakeJSContext>) =>
        call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'mmmmmmmmmm:0',
          [{ _wvid: 'mmmmmmmmmm:1' }],
        );

      it("waits for a ref the app's entry creates after the function", async () => {
        const entry = await loadEntry({ finishes: false });

        const reply = callWithRef(entry.fake);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(entry.fake.dispatched).toEqual([]);
        entry.createRef();

        expect((await reply)['returnValue']).toBe(true);
        expect(entry.ref()?.current).toBe('written');
      });

      it("fails, naming the ref, when the app's entry loads without creating it", async () => {
        const entry = await loadEntry({ finishes: true });

        const reply = callWithRef(entry.fake);
        await new Promise((resolve) => setTimeout(resolve, 0));
        entry.finish();

        expect((await reply)['error']).toBe(
          "[angular-lynx] MainThreadRef not found on the background thread: mmmmmmmmmm:1. It's defined in src/main.ts.",
        );
      });

      it("fails, naming the ref, when the app's entry hasn't created it after the wait", async () => {
        const entry = await loadEntry({ finishes: false });
        vi.useFakeTimers();
        try {
          const reply = callWithRef(entry.fake);
          await vi.advanceTimersByTimeAsync(10_000);

          const { error } = await reply;
          expect(error).toContain(
            "[angular-lynx] MainThreadRef not found on the background thread: mmmmmmmmmm:1. It's defined in src/main.ts, which hadn't defined it",
          );
          expect(error).toContain(
            'create background functions and MainThreadRefs above the bootstrapApplication() call',
          );
        } finally {
          vi.useRealTimers();
        }
      });

      it('fails, naming the file, when the module creating the ref failed to load', async () => {
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const { ɵloadBackgroundModules } = await import('./background-modules');
        (globalThis as any).registerWorklet(
          'background',
          'bg-uses-ref',
          vi.fn(),
        );
        ɵloadBackgroundModules([
          [
            '3f9a1c2b7d',
            'src/app/refs.ts',
            () => Promise.reject(new Error('__CreateView is not defined')),
          ],
        ]);

        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'bg-uses-ref',
          [[{ nested: { _wvid: '3f9a1c2b7d:2' } }]],
        );

        expect(reply['error']).toBe(
          "[angular-lynx] MainThreadRef not found on the background thread: 3f9a1c2b7d:2. It's defined in src/app/refs.ts, which failed to load on the background thread (Error: __CreateView is not defined): see the error logged when the app started.",
        );
        consoleError.mockRestore();
      });

      // The function and its refs share one wait: a ref the entry never
      // creates doesn't get a timeout of its own after the function comes.
      it('fails a call whose function came late within the one timeout, not a second one for the ref', async () => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        const { ɵloadBackgroundModules, markAppEntryBootstrapped } =
          await import('./background-modules');
        ɵloadBackgroundModules([
          [
            'mmmmmmmmmm',
            'src/main.ts',
            () =>
              new Promise<void>(() => {
                markAppEntryBootstrapped();
              }),
            true,
          ],
        ]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        vi.useFakeTimers();
        try {
          const reply = callWithRef(fake);
          await vi.advanceTimersByTimeAsync(9_000);
          (globalThis as any).registerWorklet(
            'background',
            'mmmmmmmmmm:0',
            () => 'ran',
          );
          await vi.advanceTimersByTimeAsync(1_000);

          expect(fake.dispatched).toHaveLength(1);
          expect((await reply)['error']).toContain(
            'MainThreadRef not found on the background thread: mmmmmmmmmm:1.',
          );
        } finally {
          vi.useRealTimers();
        }
      });

      // A hot update runs the entry again, registering a new function under
      // the same ID: the held call runs the one there once its refs are.
      it('runs the function registered when its refs are ready, not the one it found first', async () => {
        const entry = await loadEntry({ finishes: false });

        const reply = callWithRef(entry.fake);
        await new Promise((resolve) => setTimeout(resolve, 0));
        (globalThis as any).registerWorklet(
          'background',
          'mmmmmmmmmm:0',
          () => 'updated',
        );
        entry.createRef();

        expect((await reply)['returnValue']).toBe('updated');
      });

      // A function nothing will define fails at once, as without refs,
      // rather than after the wait for a ref the entry may still create.
      it("fails a call to a missing function at once, without waiting for a ref the app's entry hasn't created", async () => {
        const entry = await loadEntry({ finishes: false });

        const reply = await call(
          entry.fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'missing-bg',
          [{ _wvid: 'mmmmmmmmmm:1' }],
        );

        expect(reply['error']).toBe(
          '[angular-lynx] Background function not found: missing-bg.',
        );
      });

      // Arguments too deep to scan fail the call before any wait starts, so
      // the function's wait can't reject later with nothing listening.
      it('answers a call whose arguments are too deep to read, and leaves no wait behind', async () => {
        const entry = await loadEntry({ finishes: true });
        const depth = 200_000;

        entry.fake.listeners['Lynx.Worklet.runOnBackground']({
          data:
            '{"worklet":{"_wkltId":"mmmmmmmmmm:5"},"resolveId":9,"params":[' +
            '['.repeat(depth) +
            ']'.repeat(depth) +
            ']}',
        });
        entry.finish();
        await new Promise((resolve) => setTimeout(resolve, 0));

        const [reply] = entry.fake.dispatched;
        expect(JSON.parse(reply!.data)['error']).toMatch(/call stack/i);
      });

      it("doesn't hold a call for a ref that already exists", async () => {
        const entry = await loadEntry({ finishes: false });
        entry.createRef();

        expect((await callWithRef(entry.fake))['returnValue']).toBe(true);
        expect(entry.ref()?.current).toBe('written');
      });
    });

    // Issue #1587: a ref created outside module level, such as in a
    // component, takes a number and exists only on the main thread. A call
    // passed one ran with its { _wvid } marker, or with whatever unrelated
    // ref the background thread had numbered the same.
    describe('a MainThreadRef created outside module level', () => {
      const numberedRefError =
        '[angular-lynx] MainThreadRef not found on the background thread: 0. ' +
        'Only the main thread has it: the build gives a ref an ID both ' +
        'threads share only where createMainThreadRef() or new ' +
        'MainThreadRef() is called by name at module level, so a ref created ' +
        'in a component or a service, or through an alias of either, has ' +
        'none. Create it that way, next to the functions that use it.';

      const loadWith = async (fn: (...args: unknown[]) => unknown) => {
        const fake = makeFakeJSContext();
        await load({
          mainThread: false,
          lynx: { getCoreContext: () => fake.ctx },
        });
        (globalThis as any).registerWorklet('background', 'bg-numbered', fn);
        return fake;
      };

      it('fails the call, naming the ref, instead of running it with the marker', async () => {
        const fn = vi.fn();
        const fake = await loadWith(fn);

        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'bg-numbered',
          ['a', { nested: [{ _wvid: 0 }] }],
        );

        expect(reply['error']).toBe(numberedRefError);
        expect(fn).not.toHaveBeenCalled();
      });

      it("doesn't run it with the background thread's own ref numbered the same", async () => {
        const fn = vi.fn();
        const fake = await loadWith(fn);
        const { MainThreadRef } = await import('./main-thread/main-thread-ref');
        // The background thread's own first numbered ref takes 0 too.
        const unrelated = new MainThreadRef('background-only');
        expect(unrelated._wvid).toBe(0);

        const reply = await call(
          fake,
          'Lynx.Worklet.runOnBackground',
          'Lynx.Worklet.BgFunctionCallRet',
          'bg-numbered',
          [{ _wvid: 0 }],
        );

        expect(reply['error']).toBe(numberedRefError);
        expect(fn).not.toHaveBeenCalled();
      });

      // No module the background thread is still loading can create it, so
      // the call isn't held for them first.
      it('fails the call at once while a module is still loading', async () => {
        const fn = vi.fn();
        const fake = await loadWith(fn);
        const { ɵloadBackgroundModules } = await import('./background-modules');
        ɵloadBackgroundModules([
          ['5a6b7c8d9e', 'src/app/slow.ts', () => new Promise<void>(() => {})],
        ]);

        fake.listeners['Lynx.Worklet.runOnBackground']({
          data: JSON.stringify({
            worklet: { _wkltId: 'bg-numbered' },
            params: [{ _wvid: 0 }],
            resolveId: 9,
          }),
        });

        const [reply] = fake.dispatched;
        expect(JSON.parse(reply!.data)['error']).toBe(numberedRefError);
        expect(fn).not.toHaveBeenCalled();
      });
    });

    it('swallows a getCoreContext that throws during background listener setup', async () => {
      await expect(
        load({
          mainThread: false,
          lynx: {
            getCoreContext: () => {
              throw new Error('no ctx');
            },
          },
        }),
      ).resolves.toBeDefined();
    });
  });
});
