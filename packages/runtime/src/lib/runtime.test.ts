// The runtime imports LynxLocationStrategy, a partially compiled injectable.
import '@angular/compiler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  bootstrapApplication as BootstrapApplicationFn,
  ɵstartBackgroundThread as StartBackgroundThreadFn,
} from './runtime';

/**
 * vi.hoisted creates the mock function before any imports run, so the same
 * reference survives vi.resetModules() calls in beforeEach.
 */
const { mockNgBootstrap } = vi.hoisted(() => ({
  mockNgBootstrap: vi.fn(),
}));

// Angular's own bootstrap, which the runtime calls with its providers (see
// bootstrap-providers.ts).
vi.mock('@angular/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ɵinternalCreateApplication: mockNgBootstrap,
}));

describe('runtime bootstrapApplication', () => {
  let bootstrapApplication: typeof BootstrapApplicationFn;
  let ɵstartBackgroundThread: typeof StartBackgroundThreadFn;
  let mockAppRef: {
    destroy: ReturnType<typeof vi.fn>;
    injector: { get: ReturnType<typeof vi.fn> };
  };

  beforeEach(async () => {
    // An injector without the splash screen's services, as a test app's may
    // have no root scope.
    mockAppRef = { destroy: vi.fn(), injector: { get: vi.fn(() => null) } };
    mockNgBootstrap.mockReset();
    mockNgBootstrap.mockResolvedValue(mockAppRef);

    // __MAIN_THREAD__ must be set before the module runs so module-level
    // if (__MAIN_THREAD__) blocks are evaluated with a defined value. Angular
    // only boots on the main thread.
    vi.stubGlobal('__MAIN_THREAD__', true);
    // bootstrapApplication installs `lynx.loadLazyBundle` on the Lynx global,
    // which doesn't exist in Node, so give it an empty host object.
    vi.stubGlobal('lynx', {});

    delete (globalThis as any).__LYNX_ANGULAR_APP_REF__;
    delete (globalThis as any).__lynxLastError;

    // Re-import to get a fresh module with a fresh pageReady promise and
    // empty worklet map. Pattern mirrors lazy-bundle.test.ts.
    vi.resetModules();
    const mod = await import('./runtime');
    bootstrapApplication = mod.bootstrapApplication;
    ɵstartBackgroundThread = mod.ɵstartBackgroundThread;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as any).__LYNX_ANGULAR_APP_REF__;
    delete (globalThis as any).__lynxLastError;
  });

  /**
   * Bootstraps on the main thread: starts bootstrapApplication(), then plays
   * the Lynx engine calling renderPage(), which the first boot waits for.
   */
  const boot = (
    ...args: Parameters<typeof BootstrapApplicationFn>
  ): ReturnType<typeof BootstrapApplicationFn> => {
    const result = bootstrapApplication(...args);
    (globalThis as any).renderPage();
    return result;
  };

  it("bootstraps the root component with the browser's providers, less the DOM renderer's, then the config's", async () => {
    const { LYNX_APP_PROVIDERS, LYNX_PLATFORM_PROVIDERS } =
      await import('./bootstrap-providers');
    class App {}
    const provider = { provide: 'token', useValue: 1 };
    await boot(App, { providers: [provider] });
    expect(mockNgBootstrap).toHaveBeenCalledWith({
      rootComponent: App,
      appProviders: [...LYNX_APP_PROVIDERS, provider],
      platformProviders: LYNX_PLATFORM_PROVIDERS,
    });
  });

  it('puts the on-demand providers between those and the config’s, where bootstrapApplication() has the event plugins on the web', async () => {
    const { LYNX_APP_PROVIDERS, LYNX_ON_DEMAND_APP_PROVIDERS } =
      await import('./bootstrap-providers');
    // As ɵenableDomRenderer() adds its event plugins.
    const plugin = { provide: 'plugins', useValue: 1, multi: true };
    LYNX_ON_DEMAND_APP_PROVIDERS.push(plugin);
    class App {}
    const provider = { provide: 'token', useValue: 1 };
    try {
      await boot(App, { providers: [provider] });
    } finally {
      LYNX_ON_DEMAND_APP_PROVIDERS.length = 0;
    }
    expect(mockNgBootstrap.mock.calls[0][0].appProviders).toEqual([
      ...LYNX_APP_PROVIDERS,
      plugin,
      provider,
    ]);
  });

  it('bootstraps with only those providers when given no config', async () => {
    const { LYNX_APP_PROVIDERS } = await import('./bootstrap-providers');
    class App {}
    await boot(App);
    expect(mockNgBootstrap.mock.calls[0][0].appProviders).toEqual(
      LYNX_APP_PROVIDERS,
    );
  });

  it('installs lynx.loadLazyBundle before bootstrapping', async () => {
    class App {}
    mockNgBootstrap.mockImplementation(async () => {
      // Installed before Angular can trigger any dynamic import.
      expect(typeof (globalThis as any).lynx.loadLazyBundle).toBe('function');
      return mockAppRef;
    });
    await boot(App);
    expect(mockNgBootstrap).toHaveBeenCalled();
  });

  it('returns the ApplicationRef', async () => {
    class App {}
    const result = await boot(App);
    expect(result).toBe(mockAppRef);
  });

  describe('the splash screen', () => {
    /**
     * An app whose injector has LynxSplashScreen, and SPLASH_SCREEN_HIDE if given.
     */
    const withSplash = async (hide?: string) => {
      const { LynxSplashScreen, SPLASH_SCREEN_HIDE } =
        await import('./splash-screen/splash-screen');
      const splash = { hide: vi.fn() };
      mockAppRef.injector.get.mockImplementation((token: unknown) =>
        token === LynxSplashScreen
          ? splash
          : token === SPLASH_SCREEN_HIDE
            ? (hide ?? null)
            : null,
      );
      return splash;
    };

    it('is hidden once the app is bootstrapped, at the first frame Angular commits', async () => {
      const splash = await withSplash();
      class App {}
      await boot(App);
      expect(splash.hide).toHaveBeenCalledTimes(1);
    });

    it('is left to provideSplashScreen() when the app has it', async () => {
      const splash = await withSplash('manual');
      class App {}
      await boot(App);
      expect(splash.hide).not.toHaveBeenCalled();
    });
  });

  it('stores the ApplicationRef on globalThis.__LYNX_ANGULAR_APP_REF__', async () => {
    class App {}
    await boot(App);
    expect((globalThis as any).__LYNX_ANGULAR_APP_REF__).toBe(mockAppRef);
  });

  // The background thread used to boot a second copy of the app, which ran
  // every constructor, ngOnInit and effect() twice (issue #81). It starts
  // from a generated entry now (issue #84), but a module it loads may still
  // bootstrap, such as a main.ts that defines a backgroundFn() itself.
  describe('on the background thread (__MAIN_THREAD__ = false)', () => {
    beforeEach(() => {
      vi.stubGlobal('__MAIN_THREAD__', false);
    });

    it('does not bootstrap Angular, and its promise never settles', async () => {
      class App {}
      const settled = vi.fn();
      void bootstrapApplication(App).then(settled, settled);
      (globalThis as any).renderPage();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(mockNgBootstrap).not.toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();
    });

    // A main.ts that defines a background function and awaits its bootstrap
    // at top level never finishes loading on this thread.
    it("lets calls that waited for the app's entry run, though the entry awaits it", async () => {
      // The copy of the loader the runtime imported after resetModules().
      const { ɵloadBackgroundModules, afterBackgroundModulesLoad } =
        await import('./background-modules');
      ɵloadBackgroundModules([
        ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
      ]);
      const call = afterBackgroundModulesLoad(() => 'ran');

      void bootstrapApplication(class App {});

      await expect(call).resolves.toBe('ran');
    });

    // Issue #1591: in a build with hot updates, the build routes the entry's
    // bootstrap through its run, and a run an update replaced doesn't end the
    // wait for the updated entry.
    it("lets calls run when the entry's current run bootstraps, and not its replaced one", async () => {
      const { ɵbootstrapApplicationFrom } = await import('./runtime');
      const { ɵloadBackgroundModules, afterBackgroundModulesLoad } =
        await import('./background-modules');
      ɵloadBackgroundModules([
        ['mmmmmmmmmm', 'src/main.ts', () => new Promise(() => {}), true],
      ]);
      const ran = vi.fn();
      void afterBackgroundModulesLoad(ran);
      const settled = vi.fn();

      void ɵbootstrapApplicationFrom({ active: false, dispose: () => {} })(
        class App {},
      ).then(settled, settled);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(ran).not.toHaveBeenCalled();
      void ɵbootstrapApplicationFrom({ active: true, dispose: () => {} })(
        class App {},
      ).then(settled, settled);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(ran).toHaveBeenCalled();
      expect(mockNgBootstrap).not.toHaveBeenCalled();
      expect(settled).not.toHaveBeenCalled();
    });
  });

  // The build's background entry calls it after importing the modules that
  // define background functions.
  describe('ɵstartBackgroundThread', () => {
    it('installs lynx.loadLazyBundle, for an import() in a background function', () => {
      delete (globalThis as any).lynx.loadLazyBundle;
      ɵstartBackgroundThread();
      expect(typeof (globalThis as any).lynx.loadLazyBundle).toBe('function');
    });
  });

  describe('on the main thread (__MAIN_THREAD__ = true)', () => {
    it('waits for the renderPage callback before bootstrapping', async () => {
      class App {}

      let resolved = false;
      const promise = bootstrapApplication(App).then(() => {
        resolved = true;
      });

      // Yield to the microtask queue — the async function should be suspended
      // at `await pageReady`, so Angular's bootstrap should not yet run.
      await Promise.resolve();
      expect(mockNgBootstrap).not.toHaveBeenCalled();
      expect(resolved).toBe(false);

      // Simulate the Lynx engine calling renderPage to signal readiness
      (globalThis as any).renderPage();

      await promise;
      expect(resolved).toBe(true);
      expect(mockNgBootstrap).toHaveBeenCalled();
    });

    // The app's first frame is built inside renderPage's turn: Angular's
    // bootstrap starts in the microtask renderPage queues, before anything
    // the test queues after it, and long before a timer.
    it("starts Angular's bootstrap in the microtask after renderPage", async () => {
      class App {}
      const promise = bootstrapApplication(App);
      await Promise.resolve();

      (globalThis as any).renderPage();
      expect(mockNgBootstrap).not.toHaveBeenCalled();
      await Promise.resolve();

      expect(mockNgBootstrap).toHaveBeenCalledTimes(1);
      await promise;
    });

    it('bootstraps with the InitData renderPage was given', async () => {
      class App {}
      const lynx = (globalThis as any).lynx as Record<string, unknown>;
      let seen: unknown;
      mockNgBootstrap.mockImplementationOnce(async () => {
        seen = lynx['__initData'];
        return mockAppRef;
      });

      const promise = bootstrapApplication(App);
      (globalThis as any).renderPage({ userId: 'abc' });
      await promise;

      expect(seen).toEqual({ userId: 'abc' });
    });
  });

  // A hot update that no component can take in place re-runs the app's
  // entry, which calls bootstrapApplication() again (see ɵhmrAccept).
  describe('hot update re-bootstrap', () => {
    const secondAppRef = () => {
      const appRef = { destroy: vi.fn(), injector: { get: () => null } };
      mockNgBootstrap.mockResolvedValueOnce(appRef);
      return appRef;
    };

    it('destroys the running app, then bootstraps without another renderPage', async () => {
      class App {}
      await boot(App);
      const next = secondAppRef();

      // The engine calls renderPage once per page, so the second bootstrap
      // must not wait for it.
      await bootstrapApplication(App);

      expect(mockAppRef.destroy).toHaveBeenCalled();
      expect(mockNgBootstrap).toHaveBeenCalledTimes(2);
      expect((globalThis as any).__LYNX_ANGULAR_APP_REF__).toBe(next);
    });

    // The page is already there: the hot update's app starts as soon as the
    // old one is gone, without waiting for a timer.
    it("starts the second bootstrap's Angular bootstrap within a microtask", async () => {
      class App {}
      await boot(App);
      secondAppRef();

      const promise = bootstrapApplication(App);
      expect(mockNgBootstrap).toHaveBeenCalledTimes(1);
      await Promise.resolve();

      expect(mockNgBootstrap).toHaveBeenCalledTimes(2);
      await promise;
    });

    it('bootstraps after a first bootstrap that failed', async () => {
      class App {}
      mockNgBootstrap.mockRejectedValueOnce(new Error('constructor threw'));
      await expect(boot(App)).rejects.toThrow('constructor threw');

      await bootstrapApplication(App);

      expect((globalThis as any).__LYNX_ANGULAR_APP_REF__).toBe(mockAppRef);
    });

    it('leaves the latest bootstrap where the hot update client waits for it', async () => {
      class App {}
      await boot(App);
      const first = (globalThis as any).__LYNX_ANGULAR_BOOTSTRAP__;
      await expect(first).resolves.toBe(mockAppRef);
      const next = secondAppRef();

      void bootstrapApplication(App);

      const second = (globalThis as any).__LYNX_ANGULAR_BOOTSTRAP__;
      expect(second).not.toBe(first);
      await expect(second).resolves.toBe(next);
    });

    it('opens the new app on the screen the old one showed', async () => {
      const { Injector } = await import('@angular/core');
      const { LocationStrategy } = await import('@angular/common');
      const { LynxLocationStrategy } =
        await import('./router/lynx-location-strategy');
      const injector = Injector.create({
        providers: [
          { provide: LocationStrategy, useClass: LynxLocationStrategy },
        ],
      });
      injector.get(LocationStrategy).pushState(null, '', '/events', '');
      mockNgBootstrap.mockResolvedValueOnce({ destroy: vi.fn(), injector });
      class App {}
      await boot(App);

      await bootstrapApplication(App);

      expect(new LynxLocationStrategy().path()).toBe('/events');
    });

    // A hot update re-runs only the changed modules and the ones that import
    // them, so a module-level main-thread function elsewhere never registers
    // again.
    it('keeps the main-thread functions modules registered', async () => {
      const moduleLevelFn = vi.fn();
      globalThis.registerWorklet('main-thread', 'module-level', moduleLevelFn);
      class App {}
      await boot(App);
      secondAppRef();

      await bootstrapApplication(App);
      (globalThis as any).runWorklet({ _wkltId: 'module-level' }, []);

      expect(moduleLevelFn).toHaveBeenCalled();
    });
  });

  describe('SSR + web define-gated behavior', () => {
    afterEach(() => {
      vi.useRealTimers();
      delete (globalThis as any).__LYNX_IS_HYDRATING__;
      delete (globalThis as any).__LYNX_HYDRATE_PAGE__;
      delete (globalThis as any).__LYNX_HYDRATE_QUEUE__;
    });

    it('clears hydration state after bootstrap when SSR hydration was active', async () => {
      vi.stubGlobal('__ENABLE_SSR__', true);
      (globalThis as any).__LYNX_IS_HYDRATING__ = true;
      (globalThis as any).__LYNX_HYDRATE_PAGE__ = { p: 1 };
      (globalThis as any).__LYNX_HYDRATE_QUEUE__ = [1, 2];

      class App {}
      await boot(App);

      expect((globalThis as any).__LYNX_IS_HYDRATING__).toBe(false);
      expect((globalThis as any).__LYNX_HYDRATE_PAGE__).toBeUndefined();
      expect((globalThis as any).__LYNX_HYDRATE_QUEUE__).toBeUndefined();
    });

    it('forces the first element-tree flush on web after a non-hydrating bootstrap', async () => {
      vi.useFakeTimers();
      vi.stubGlobal('__WEB__', true);
      vi.stubGlobal('__ENABLE_SSR__', false);
      const flush = vi.fn();
      vi.stubGlobal('__FlushElementTree', flush);

      class App {}
      await boot(App);
      vi.runAllTimers();

      expect(flush).toHaveBeenCalled();
    });
  });
});
