// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  inject,
  provideZonelessChangeDetection,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
// Aliased: the file's own `take` is the shell's module method.
import { repeat, take as takeEvents } from 'rxjs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { provideRouter } from '../router/lynx-router';
import {
  type LynxShortcut,
  LynxShortcuts,
  SHORTCUT_NAVIGATE,
} from './shortcuts';

/** The shortcuts the person ran that the app hasn't taken, as the shell keeps them. */
let waiting: LynxShortcut[];
/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
let take: ReturnType<typeof vi.fn>;

/**
 * Stands in for an app `ng build --platform` made: its AngularLynxShortcuts
 * module and its global events.
 */
const stubHost = (opts: { module?: object; emitter?: object | null } = {}) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxShortcuts: opts.module ?? { take },
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && opts.emitter !== null
        ? (opts.emitter ?? {
            addListener: (event: string, fn: () => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: () => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          })
        : undefined,
  });
};

/**
 * Lets the service's calls to the shell, and the microtasks after them, go.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/**
 * The person runs a shortcut while the app is open.
 */
const run = async (shortcut: LynxShortcut) => {
  waiting.push(shortcut);
  listeners['angularLynxShortcut']!();
  await settle();
};

const start = (...providers: unknown[]) => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), ...(providers as [])],
  });
  return TestBed.inject(LynxShortcuts);
};

describe('LynxShortcuts', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    waiting = [];
    listeners = {};
    take = vi.fn((done: (result: object) => void) =>
      done({ shortcuts: waiting.splice(0) }),
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('hands the shortcut that started the app to the handler for its ID', async () => {
    waiting.push({ id: 'refresh' });
    stubHost();
    const refresh = vi.fn();
    const other = vi.fn();
    const shortcuts = start();
    shortcuts.on('refresh', refresh);
    shortcuts.on('photos', other);
    await settle();

    expect(refresh.mock.calls).toEqual([[{ id: 'refresh' }]]);
    expect(other).not.toHaveBeenCalled();
    expect(take).toHaveBeenCalledTimes(1);
  });

  it('takes a shortcut run while the app is open when the shell says one is waiting', async () => {
    stubHost();
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();
    expect(refresh).not.toHaveBeenCalled();

    await run({ id: 'refresh' });
    await run({ id: 'refresh' });

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('calls every handler registered for the ID', async () => {
    stubHost();
    const first = vi.fn();
    const second = vi.fn();
    const shortcuts = start();
    shortcuts.on('refresh', first);
    shortcuts.on('refresh', second);
    await settle();

    await run({ id: 'refresh' });

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps a shortcut nothing handled yet for the first handler of its ID, once', async () => {
    waiting.push({ id: 'refresh' }, { id: 'refresh' });
    stubHost();
    const shortcuts = start();
    await settle();

    const first = vi.fn();
    const second = vi.fn();
    shortcuts.on('refresh', first);
    shortcuts.on('refresh', second);
    // After the caller has finished, so a constructor can set its fields.
    expect(first).not.toHaveBeenCalled();
    await settle();

    expect(first).toHaveBeenCalledTimes(2);
    expect(second).not.toHaveBeenCalled();
  });

  it('keeps a kept shortcut for the next handler when its handler is removed before it gets it', async () => {
    waiting.push({ id: 'refresh' });
    stubHost();
    const shortcuts = start();
    await settle();

    const refresh = vi.fn();
    shortcuts.on('refresh', refresh)();
    await settle();
    expect(refresh).not.toHaveBeenCalled();

    const next = vi.fn();
    shortcuts.on('refresh', next);
    await settle();
    expect(next).toHaveBeenCalledWith({ id: 'refresh' });
  });

  it('stops calling a handler once the function it returned is called', async () => {
    stubHost();
    const refresh = vi.fn();
    const remove = start().on('refresh', refresh);
    await settle();
    await run({ id: 'refresh' });

    remove();
    await run({ id: 'refresh' });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('removes a handler registered in an injection context when that is destroyed', async () => {
    stubHost();
    const refresh = vi.fn();

    @Component({ template: '' })
    class Feed {
      constructor() {
        inject(LynxShortcuts).on('refresh', refresh);
      }
    }

    start();
    const fixture = TestBed.createComponent(Feed);
    await settle();
    await run({ id: 'refresh' });
    expect(refresh).toHaveBeenCalledTimes(1);

    fixture.destroy();
    await run({ id: 'refresh' });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("ties a handler to the injector it's given", async () => {
    stubHost();
    const refresh = vi.fn();
    const shortcuts = start();
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    shortcuts.on('refresh', refresh, { injector });
    await settle();
    await run({ id: 'refresh' });

    injector.destroy();
    await run({ id: 'refresh' });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('lets go of the DestroyRef callback when the handler is removed by hand', () => {
    stubHost();
    const shortcuts = start();
    const unregister = vi.fn();
    const onDestroy = vi.fn(() => unregister);
    const injector = {
      get: () => ({ onDestroy }),
    } as unknown as EnvironmentInjector;

    const remove = shortcuts.on('refresh', () => {}, { injector });
    expect(onDestroy).toHaveBeenCalledTimes(1);
    remove();
    remove();

    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it("lets a handler remove itself while it's being called", async () => {
    stubHost();
    const shortcuts = start();
    const second = vi.fn();
    const remove = shortcuts.on('refresh', () => remove());
    shortcuts.on('refresh', second);
    await settle();

    await run({ id: 'refresh' });
    await run({ id: 'refresh' });

    expect(second).toHaveBeenCalledTimes(2);
  });

  it("reports a handler's error and still calls the others", async () => {
    stubHost();
    const handleError = vi.fn();
    const error = new Error('refresh failed');
    const second = vi.fn();
    const shortcuts = start({
      provide: ErrorHandler,
      useValue: { handleError },
    });
    shortcuts.on('refresh', () => {
      throw error;
    });
    shortcuts.on('refresh', second);
    await settle();

    await run({ id: 'refresh' });

    expect(handleError.mock.calls).toEqual([[error]]);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("navigates to a shortcut's route, then calls its handlers", async () => {
    stubHost();
    const order: string[] = [];
    const navigate = vi.fn(() => order.push('navigate'));
    const shortcuts = start({ provide: SHORTCUT_NAVIGATE, useValue: navigate });
    shortcuts.on('photos', () => order.push('handler'));
    await settle();

    await run({ id: 'photos', route: '/photos' });
    await run({ id: 'refresh' });

    expect(navigate.mock.calls).toEqual([['/photos']]);
    expect(order).toEqual(['navigate', 'handler']);
  });

  it("goes to a tapped widget's route, which is no shortcut to handle", async () => {
    const navigate = vi.fn();
    stubHost();
    const shortcuts = start({
      provide: SHORTCUT_NAVIGATE,
      useValue: navigate,
    });
    await settle();
    await run({ route: '/walks/today' } as LynxShortcut);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/walks/today');
    const handler = vi.fn();
    shortcuts.on(undefined as never, handler);
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('reports a navigation that throws and still calls the handlers', async () => {
    stubHost();
    const handleError = vi.fn();
    const error = new Error('no router');
    const photos = vi.fn();
    const shortcuts = start(
      { provide: ErrorHandler, useValue: { handleError } },
      {
        provide: SHORTCUT_NAVIGATE,
        useValue: () => {
          throw error;
        },
      },
    );
    shortcuts.on('photos', photos);
    await settle();

    await run({ id: 'photos', route: '/photos' });

    expect(handleError.mock.calls).toEqual([[error]]);
    expect(photos).toHaveBeenCalledTimes(1);
  });

  it('leaves the route to the handlers in an app without a router', async () => {
    stubHost();
    const photos = vi.fn();
    start().on('photos', photos);
    await settle();

    await run({ id: 'photos', route: '/photos' });

    expect(photos.mock.calls).toEqual([[{ id: 'photos', route: '/photos' }]]);
  });

  it('goes to the route with the router provideRouter() sets up, without the app injecting the service', async () => {
    waiting.push({ id: 'photos', route: '/photos' });
    stubHost();

    @Component({ template: '' })
    class Screen {}

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: '', component: Screen },
          { path: 'photos', component: Screen },
        ]),
      ],
    });
    const router = TestBed.inject(Router);
    router.initialNavigation();

    await vi.waitFor(() => expect(router.url).toBe('/photos'));
  });

  it('hears nothing on a host without the module, such as Lynx Explorer', async () => {
    stubHost({ module: {} });
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();

    listeners['angularLynxShortcut']!();
    await settle();

    expect(refresh).not.toHaveBeenCalled();
  });

  it('takes nothing from a module that answers without shortcuts', async () => {
    take.mockImplementation((done: (result?: object) => void) => done());
    stubHost();
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();

    expect(take).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('still takes the shortcut that started the app where global events cannot be heard', async () => {
    waiting.push({ id: 'refresh' });
    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
      },
    });
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('takes it on a host without a GlobalEventEmitter too', async () => {
    waiting.push({ id: 'refresh' });
    stubHost({ emitter: null });
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('leaves the shortcuts in the shell once its injector is destroyed, for the next app to take', async () => {
    stubHost();
    const refresh = vi.fn();
    start().on('refresh', refresh);
    await settle();
    // An event that reaches the old listener before it's taken off.
    const stale = listeners['angularLynxShortcut']!;
    TestBed.resetTestingModule();

    waiting.push({ id: 'refresh' });
    stale();
    await settle();

    expect(refresh).not.toHaveBeenCalled();
    expect(take).toHaveBeenCalledTimes(1);
    expect(waiting).toEqual([{ id: 'refresh' }]);
    const next = vi.fn();
    start().on('refresh', next);
    await settle();
    expect(next).toHaveBeenCalledWith({ id: 'refresh' });
  });

  it("takes its listener off the shell's event once its injector is destroyed", async () => {
    stubHost();
    start();
    await settle();
    expect(listeners['angularLynxShortcut']).toBeDefined();

    TestBed.resetTestingModule();
    await settle();

    // The emitter, and the relay to it, no longer keep the old service.
    expect(listeners['angularLynxShortcut']).toBeUndefined();
  });

  describe('runs()', () => {
    it('emits the shortcut that started the app to the subscriber for its ID', async () => {
      waiting.push({ id: 'refresh' });
      stubHost();
      const refresh = vi.fn();
      const other = vi.fn();
      const shortcuts = start();
      shortcuts.runs('refresh').subscribe(refresh);
      shortcuts.runs('photos').subscribe(other);
      await settle();

      expect(refresh.mock.calls).toEqual([[{ id: 'refresh' }]]);
      expect(other).not.toHaveBeenCalled();
    });

    it('emits each run to every subscriber, until its subscription ends', async () => {
      stubHost();
      const first = vi.fn();
      const second = vi.fn();
      const shortcuts = start();
      const subscription = shortcuts.runs('refresh').subscribe(first);
      shortcuts.runs('refresh').subscribe(second);
      await settle();

      await run({ id: 'refresh' });
      subscription.unsubscribe();
      await run({ id: 'refresh' });

      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(2);
    });

    it('hears a run twice for the same observer subscribed twice', async () => {
      stubHost();
      const refresh = vi.fn();
      const shortcuts = start();
      shortcuts.runs('refresh').subscribe(refresh);
      shortcuts.runs('refresh').subscribe(refresh);
      await settle();

      await run({ id: 'refresh' });

      expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('keeps a run nothing subscribed to for the first subscriber, once the code subscribing has finished', async () => {
      waiting.push({ id: 'refresh' });
      stubHost();
      const shortcuts = start();
      await settle();

      const first = vi.fn();
      const second = vi.fn();
      shortcuts.runs('refresh').subscribe(first);
      shortcuts.runs('refresh').subscribe(second);
      expect(first).not.toHaveBeenCalled();
      await settle();

      expect(first).toHaveBeenCalledWith({ id: 'refresh' });
      expect(second).not.toHaveBeenCalled();
    });

    it('emits a run once to a subscription that resubscribes as it hears it', async () => {
      stubHost();
      const refresh = vi.fn();
      const shortcuts = start();
      // take(1) ends the subscription and repeat() makes a new one, both
      // while the run is being handed over: the new one waits for the next.
      shortcuts
        .runs('refresh')
        .pipe(takeEvents(1), repeat(3))
        .subscribe(refresh);
      await settle();

      await run({ id: 'refresh' });
      expect(refresh).toHaveBeenCalledTimes(1);
      await run({ id: 'refresh' });
      expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('skips a subscriber that an earlier one unsubscribed as it heard the run', async () => {
      stubHost();
      const shortcuts = start();
      const second = vi.fn();
      shortcuts.runs('refresh').subscribe(() => subscription.unsubscribe());
      const subscription = shortcuts.runs('refresh').subscribe(second);
      await settle();

      await run({ id: 'refresh' });

      expect(second).not.toHaveBeenCalled();
    });

    it('keeps the rest of the waiting runs for the subscription that follows one that ends', async () => {
      waiting.push(
        { id: 'refresh', route: '/a' },
        { id: 'refresh', route: '/b' },
      );
      stubHost();
      const shortcuts = start();
      await settle();

      const refresh = vi.fn();
      shortcuts
        .runs('refresh')
        .pipe(takeEvents(1), repeat(2))
        .subscribe(refresh);
      await settle();

      expect(refresh.mock.calls).toEqual([
        [{ id: 'refresh', route: '/a' }],
        [{ id: 'refresh', route: '/b' }],
      ]);
    });

    it('keeps the waiting runs for a later subscriber when the first ends before taking them all', async () => {
      waiting.push(
        { id: 'refresh', route: '/a' },
        { id: 'refresh', route: '/b' },
      );
      stubHost();
      const shortcuts = start();
      await settle();

      const earliest = vi.fn();
      shortcuts.runs('refresh').pipe(takeEvents(1)).subscribe(earliest);
      await settle();
      const later = vi.fn();
      shortcuts.runs('refresh').subscribe(later);
      await settle();

      expect(earliest.mock.calls).toEqual([[{ id: 'refresh', route: '/a' }]]);
      expect(later.mock.calls).toEqual([[{ id: 'refresh', route: '/b' }]]);
    });

    it('hands what waited over before a run that arrives as the first subscriber does', async () => {
      waiting.push({ id: 'refresh', route: '/a' });
      stubHost();
      const shortcuts = start();
      await settle();

      const refresh = vi.fn();
      shortcuts.runs('refresh').subscribe(refresh);
      // Before the waiting run is handed over.
      waiting.push({ id: 'refresh', route: '/b' });
      listeners['angularLynxShortcut']!();
      await settle();

      expect(refresh.mock.calls).toEqual([
        [{ id: 'refresh', route: '/a' }],
        [{ id: 'refresh', route: '/b' }],
      ]);
    });

    it('ends a subscription made in a component with takeUntilDestroyed()', async () => {
      stubHost();
      const refresh = vi.fn();
      @Component({ template: '' })
      class Feed {
        constructor() {
          inject(LynxShortcuts)
            .runs('refresh')
            .pipe(takeUntilDestroyed())
            .subscribe(refresh);
        }
      }
      start();
      const fixture = TestBed.createComponent(Feed);
      await settle();
      await run({ id: 'refresh' });
      fixture.destroy();
      await run({ id: 'refresh' });

      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
      stubHost();
      const shortcuts = start();
      const complete = vi.fn();
      shortcuts.runs('refresh').subscribe({ complete });

      TestBed.resetTestingModule();
      expect(complete).toHaveBeenCalledTimes(1);

      const late = vi.fn();
      shortcuts.runs('refresh').subscribe({ complete: late });
      expect(late).toHaveBeenCalledTimes(1);
    });
  });
});
