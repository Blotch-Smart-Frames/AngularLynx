// @vitest-environment jsdom
import '@angular/compiler';
import { Location, LocationStrategy } from '@angular/common';
import { MockLocationStrategy } from '@angular/common/testing';
import {
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  provideZonelessChangeDetection,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { Router } from '@angular/router';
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
import { LynxBackButton } from './back-button';
import { type BackGestureFollower, BackGestures } from './back-gesture';

@Component({ template: '' })
class Screen {}

const routes = [
  { path: '', component: Screen },
  { path: 'a', component: Screen },
  { path: 'b', component: Screen },
];

/** The global events the shell would send, by name. */
let listeners: Record<string, (...args: any[]) => void>;
let setBackHandlerEnabled: ReturnType<typeof vi.fn>;

const stubHost = (opts: { shell?: object; emitter?: object } = {}) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxShell: opts.shell ?? { setBackHandlerEnabled },
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter'
        ? (opts.emitter ?? {
            addListener: (event: string, fn: (...args: any[]) => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: (...args: any[]) => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          })
        : undefined,
  });
};

const start = (...providers: unknown[]) => {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter(routes),
      ...(providers as []),
    ],
  });
  TestBed.inject(LynxBackButton);
  const router = TestBed.inject(Router);
  // What bootstrapping does: among other things, it makes the router follow
  // the location's popstate events.
  router.initialNavigation();
  return router;
};

/**
 * Runs the effect, and lets its call and the navigation go.
 */
const settle = async () => {
  TestBed.tick();
  await new Promise((resolve) => setTimeout(resolve));
};

describe('LynxBackButton', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    listeners = {};
    setBackHandlerEnabled = vi.fn();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it("leaves back to Android on the first screen, which the shell's handler starts as", async () => {
    stubHost();
    start();
    await settle();

    expect(setBackHandlerEnabled.mock.calls).toEqual([[false]]);
  });

  it('enables the shell handler once there is a screen to go back to, and disables it back on the first', async () => {
    stubHost();
    const router = start();
    await settle();

    await router.navigateByUrl('/a');
    await settle();
    expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);

    await router.navigateByUrl('/b');
    await settle();
    TestBed.inject(Location).back();
    await settle();
    expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);

    TestBed.inject(Location).back();
    await settle();
    expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(false);
    expect(setBackHandlerEnabled.mock.calls).toEqual([
      [false],
      [true],
      [false],
    ]);
  });

  it("goes back a screen on the shell's back event, as the browser's back button does", async () => {
    stubHost();
    const router = start();
    await router.navigateByUrl('/a');
    await router.navigateByUrl('/b');
    await settle();

    listeners['angularLynxBack']();
    // The navigation waits for a timer, outside the event's callback.
    expect(router.url).toBe('/b');

    await vi.waitFor(() => expect(router.url).toBe('/a'));
  });

  it('keeps a replaced URL from counting as a screen to go back to', async () => {
    stubHost();
    const router = start();
    await router.navigateByUrl('/a', { replaceUrl: true });
    await settle();

    expect(setBackHandlerEnabled.mock.calls).toEqual([[false]]);
  });

  it('stops calling a host whose shell module rejects, such as one without it', async () => {
    setBackHandlerEnabled.mockRejectedValue(new Error('not available'));
    stubHost();
    const router = start();
    await settle();

    await router.navigateByUrl('/a');
    await settle();

    expect(setBackHandlerEnabled).toHaveBeenCalledTimes(1);
  });

  it('does nothing on a host without the shell module or global events', async () => {
    vi.stubGlobal('NativeModules', {});
    vi.stubGlobal('lynx', { getJSModule: () => undefined });
    const router = start();

    await router.navigateByUrl('/a');
    await settle();

    expect(router.url).toBe('/a');
  });

  it('survives a global event emitter that throws', async () => {
    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
      },
    });
    const router = start();

    await router.navigateByUrl('/a');
    await settle();

    expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);
  });

  it("leaves back to Android with another LocationStrategy, which can't say whether there's history", async () => {
    stubHost();
    const router = start({
      provide: LocationStrategy,
      useClass: MockLocationStrategy,
    });

    await router.navigateByUrl('/a');
    await settle();

    // The handler stays as it started, off, and a press doesn't navigate.
    expect(setBackHandlerEnabled.mock.calls).toEqual([[false]]);
    listeners['angularLynxBack']();
    await settle();
    expect(router.url).toBe('/a');
  });

  describe('handlers', () => {
    it('enables the shell handler while one is registered, without a router', async () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      const backButton = TestBed.inject(LynxBackButton);
      await settle();
      expect(setBackHandlerEnabled.mock.calls).toEqual([[false]]);

      const remove = backButton.on(() => {});
      await settle();
      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);

      remove();
      await settle();
      expect(setBackHandlerEnabled.mock.calls).toEqual([
        [false],
        [true],
        [false],
      ]);
    });

    it('gives a press to the handler registered last, and the router none', async () => {
      stubHost();
      const router = start();
      await router.navigateByUrl('/a');
      await settle();
      const backButton = TestBed.inject(LynxBackButton);
      const calls: string[] = [];
      const removeFirst = backButton.on(() => calls.push('first'));
      const removeSecond = backButton.on(() => calls.push('second'));

      listeners['angularLynxBack']();
      removeSecond();
      listeners['angularLynxBack']();
      removeFirst();
      await settle();

      expect(calls).toEqual(['second', 'first']);
      expect(router.url).toBe('/a');

      // With the handlers gone, back goes to the router again.
      listeners['angularLynxBack']();
      await vi.waitFor(() => expect(router.url).toBe('/'));
    });

    it('keeps the shell handler enabled on the first screen while a handler is registered', async () => {
      stubHost();
      start();
      await settle();

      TestBed.inject(LynxBackButton).on(() => {});
      await settle();

      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);
    });

    it('counts a handler registered twice as two, each removed on its own', async () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      const backButton = TestBed.inject(LynxBackButton);
      const handler = vi.fn();
      const removeOne = backButton.on(handler);
      backButton.on(handler);

      removeOne();
      await settle();
      listeners['angularLynxBack']();

      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('removes a handler when the injector it was registered in is destroyed', async () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      const backButton = TestBed.inject(LynxBackButton);
      const parent = TestBed.inject(EnvironmentInjector);
      const inContext = createEnvironmentInjector([], parent);
      const passed = createEnvironmentInjector([], parent);
      const fromContext = vi.fn();
      const fromOption = vi.fn();
      inContext.runInContext(() => backButton.on(fromContext));
      backButton.on(fromOption, { injector: passed });
      await settle();

      passed.destroy();
      listeners['angularLynxBack']();
      inContext.destroy();
      listeners['angularLynxBack']();
      await settle();

      expect(fromContext).toHaveBeenCalledTimes(1);
      expect(fromOption).not.toHaveBeenCalled();
      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(false);
    });

    it('lets go of the DestroyRef callback when the handler is removed by hand', () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      const backButton = TestBed.inject(LynxBackButton);
      const unregister = vi.fn();
      const onDestroy = vi.fn(() => unregister);
      const injector = {
        get: () => ({ onDestroy }),
      } as unknown as EnvironmentInjector;

      const remove = backButton.on(() => {}, { injector });
      expect(onDestroy).toHaveBeenCalledTimes(1);
      remove();
      remove();

      expect(unregister).toHaveBeenCalledTimes(2);
    });

    it("reports a handler's error to the ErrorHandler", () => {
      stubHost();
      const handleError = vi.fn();
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          { provide: ErrorHandler, useValue: { handleError } },
        ],
      });
      const error = new Error('handler failed');
      TestBed.inject(LynxBackButton).on(() => {
        throw error;
      });

      return vi.waitFor(() => {
        listeners['angularLynxBack']?.();
        expect(handleError).toHaveBeenCalledWith(error);
      });
    });

    it('does nothing on a press with no handler and no router', async () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      TestBed.inject(LynxBackButton);
      await settle();

      expect(() => listeners['angularLynxBack']()).not.toThrow();
    });
  });

  describe('presses', () => {
    const withoutRouter = () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      return TestBed.inject(LynxBackButton);
    };

    it('enables the shell handler while something is subscribed, without a router', async () => {
      const backButton = withoutRouter();
      await settle();

      const subscription = backButton.presses.subscribe();
      await settle();
      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);

      subscription.unsubscribe();
      await settle();
      expect(setBackHandlerEnabled.mock.calls).toEqual([
        [false],
        [true],
        [false],
      ]);
    });

    it('emits each press to the newest subscription, and gives the router none', async () => {
      stubHost();
      const router = start();
      await router.navigateByUrl('/a');
      await settle();
      const { presses } = TestBed.inject(LynxBackButton);
      const calls: string[] = [];
      const first = presses.subscribe(() => calls.push('first'));
      const second = presses.subscribe(() => calls.push('second'));

      listeners['angularLynxBack']();
      listeners['angularLynxBack']();
      second.unsubscribe();
      listeners['angularLynxBack']();
      first.unsubscribe();
      await settle();

      expect(calls).toEqual(['second', 'second', 'first']);
      expect(router.url).toBe('/a');

      // With every subscription ended, back goes to the router again.
      listeners['angularLynxBack']();
      await vi.waitFor(() => expect(router.url).toBe('/'));
    });

    it('counts the same observer subscribed twice as two, each ended on its own', async () => {
      const { presses } = withoutRouter();
      const observer = vi.fn();
      const one = presses.subscribe(observer);
      presses.subscribe(observer);

      one.unsubscribe();
      await settle();
      listeners['angularLynxBack']();

      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(true);
      expect(observer).toHaveBeenCalledTimes(1);
    });

    it('ends with takeUntilDestroyed() as the injector goes', async () => {
      const { presses } = withoutRouter();
      const scope = createEnvironmentInjector(
        [],
        TestBed.inject(EnvironmentInjector),
      );
      const next = vi.fn();
      const complete = vi.fn();
      scope.runInContext(() =>
        presses.pipe(takeUntilDestroyed()).subscribe({ next, complete }),
      );
      await settle();
      listeners['angularLynxBack']();

      scope.destroy();
      listeners['angularLynxBack']();
      await settle();

      expect(next).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(setBackHandlerEnabled).toHaveBeenLastCalledWith(false);
    });

    it('leaves the gesture to a subscription, which hears back as it goes through', async () => {
      stubHost();
      const router = start();
      await router.navigateByUrl('/a');
      await settle();
      const target = vi.fn();
      TestBed.inject(BackGestures).register(target);
      const next = vi.fn();
      TestBed.inject(LynxBackButton).presses.subscribe(next);

      listeners['angularLynxBackGesture']!({ phase: 'started', progress: 0 });
      listeners['angularLynxBack']!();

      expect(target).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
    });

    it("takes its listeners off the shell's events even when completing a subscriber throws, and so does the ErrorHandler", async () => {
      stubHost();
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          {
            provide: ErrorHandler,
            useValue: {
              handleError: () => {
                throw new Error('handler');
              },
            },
          },
        ],
      });
      TestBed.inject(LynxBackButton)
        .presses.subscribe()
        .add(() => {
          throw new Error('teardown');
        });
      await settle();
      expect(listeners['angularLynxBack']).toBeDefined();

      expect(() => TestBed.resetTestingModule()).toThrow();
      await settle();

      expect(listeners['angularLynxBack']).toBeUndefined();
      expect(listeners['angularLynxBackGesture']).toBeUndefined();
    });

    it('completes when the app is destroyed, and at once after', async () => {
      const { presses } = withoutRouter();
      const next = vi.fn();
      const complete = vi.fn();
      presses.subscribe({ next, complete });
      await settle();
      // An event that reaches the old listener before it's taken off.
      const press = listeners['angularLynxBack']!;

      TestBed.resetTestingModule();
      press();
      expect(complete).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();

      const late = vi.fn();
      presses.subscribe({ complete: late });
      expect(late).toHaveBeenCalledTimes(1);
    });
  });

  describe('once its injector is destroyed', () => {
    it('gives a press that reaches its listener to nothing', async () => {
      stubHost();
      const handleError = vi.fn();
      const router = start({
        provide: ErrorHandler,
        useValue: { handleError },
      });
      await router.navigateByUrl('/a');
      await settle();
      // Registered outside an injection context, so it stays registered.
      const handler = vi.fn();
      TestBed.inject(LynxBackButton).on(handler);
      // An event that reaches the old listener before it's taken off.
      const press = listeners['angularLynxBack']!;
      TestBed.resetTestingModule();

      press();
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(handleError).not.toHaveBeenCalled();
    });

    it('has nothing follow a gesture that reaches its listener', async () => {
      stubHost();
      const router = start();
      await router.navigateByUrl('/a');
      await settle();
      const target = vi.fn();
      TestBed.inject(BackGestures).register(target);
      // An event that reaches the old listener before it's taken off.
      const gesture = listeners['angularLynxBackGesture']!;
      TestBed.resetTestingModule();

      gesture({ phase: 'started', progress: 0.2 });

      expect(target).not.toHaveBeenCalled();
    });

    it("takes its listeners off the shell's events", async () => {
      stubHost();
      start();
      await settle();
      expect(listeners['angularLynxBack']).toBeDefined();
      expect(listeners['angularLynxBackGesture']).toBeDefined();

      TestBed.resetTestingModule();
      await settle();

      // The emitter, and the relay to it, no longer keep the old service.
      expect(listeners['angularLynxBack']).toBeUndefined();
      expect(listeners['angularLynxBackGesture']).toBeUndefined();
    });

    it('takes each listener off only once its own addition has landed', async () => {
      /**
       * Lands the gesture listener's addition. On the main thread the
       * emitter is a proxy whose calls return promises, and an addition can
       * land after the app is destroyed.
       */
      let land: () => void = () => undefined;
      stubHost({
        emitter: {
          addListener: (event: string, fn: (...args: any[]) => void) => {
            if (event !== 'angularLynxBackGesture') {
              listeners[event] = fn;
              return Promise.resolve();
            }
            return new Promise<void>((resolve) => {
              land = () => {
                listeners[event] = fn;
                resolve();
              };
            });
          },
          removeListener: async (event: string) => {
            delete listeners[event];
          },
        },
      });
      start();
      await settle();

      TestBed.resetTestingModule();
      await settle();
      land();
      await settle();

      expect(listeners['angularLynxBack']).toBeUndefined();
      expect(listeners['angularLynxBackGesture']).toBeUndefined();
    });

    it('ignores a removal that fails, and still takes the other listener off', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        stubHost({
          emitter: {
            addListener: async (
              event: string,
              fn: (...args: any[]) => void,
            ) => {
              listeners[event] = fn;
            },
            removeListener: async (event: string) => {
              if (event === 'angularLynxBack') {
                throw new Error('no background thread');
              }
              delete listeners[event];
            },
          },
        });
        start();
        await settle();

        TestBed.resetTestingModule();
        await settle();
        await settle();

        expect(unhandled).not.toHaveBeenCalled();
        expect(listeners['angularLynxBackGesture']).toBeUndefined();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('still takes off a listener whose addition failed', async () => {
      // On the main thread the relay counts a listener before it sends the
      // addition, so one whose addition fails is still held there until it's
      // taken off.
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        stubHost({
          emitter: {
            addListener: async (
              event: string,
              fn: (...args: any[]) => void,
            ) => {
              listeners[event] = fn;
              throw new Error('no background thread');
            },
            removeListener: async (event: string) => {
              delete listeners[event];
            },
          },
        });
        start();
        await settle();

        TestBed.resetTestingModule();
        await settle();
        await settle();

        expect(unhandled).not.toHaveBeenCalled();
        expect(listeners['angularLynxBack']).toBeUndefined();
        expect(listeners['angularLynxBackGesture']).toBeUndefined();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('ignores an addition that fails, and still takes the other listener off', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        stubHost({
          emitter: {
            addListener: async (
              event: string,
              fn: (...args: any[]) => void,
            ) => {
              if (event === 'angularLynxBack') {
                throw new Error('no background thread');
              }
              listeners[event] = fn;
            },
            removeListener: async (event: string) => {
              delete listeners[event];
            },
          },
        });
        start();
        await settle();
        expect(listeners['angularLynxBackGesture']).toBeDefined();

        TestBed.resetTestingModule();
        await settle();
        await settle();

        expect(unhandled).not.toHaveBeenCalled();
        expect(listeners['angularLynxBackGesture']).toBeUndefined();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });
  });

  describe('the predictive back gesture', () => {
    /**
     * A follower that records what it's told.
     */
    const follower = (commits = true) => {
      const calls: unknown[][] = [];
      const value: BackGestureFollower = {
        progress: (p) => void calls.push(['progress', p]),
        cancel: () => void calls.push(['cancel']),
        commit: () => {
          calls.push(['commit']);
          return commits;
        },
      };
      return { value, calls };
    };

    const gesture = (phase: string, progress?: number, edge?: string) =>
      listeners['angularLynxBackGesture']!({ phase, progress, edge });

    /**
     * Two screens, a follower registered, and the gesture's listener on.
     */
    const twoScreens = async (commits = true) => {
      stubHost();
      const router = start();
      await router.navigateByUrl('/a');
      await settle();
      const followed = follower(commits);
      const target = vi.fn(() => followed.value);
      TestBed.inject(BackGestures).register(target);
      return { router, target, calls: followed.calls };
    };

    it('has a follower follow the gesture, and finish going back as it ends in back', async () => {
      const { router, target, calls } = await twoScreens();

      gesture('started', 0, 'right');
      gesture('progressed', 0.4);
      listeners['angularLynxBack']!();
      await settle();

      expect(target).toHaveBeenCalledWith('right');
      expect(calls).toEqual([['progress', 0.4], ['commit']]);
      // The follower goes back: the button doesn't go back as well.
      expect(router.url).toBe('/a');
    });

    it('tells the follower when the gesture is canceled, and sends it nothing after', async () => {
      const { target, calls } = await twoScreens();

      gesture('started', 0.1);
      // A step without its progress is at the start.
      gesture('progressed');
      gesture('canceled');
      gesture('progressed', 0.5);

      expect(target).toHaveBeenCalledWith('left');
      expect(calls).toEqual([['progress', 0.1], ['progress', 0], ['cancel']]);
    });

    it('goes back as a press does when the follower no longer can', async () => {
      const { router, calls } = await twoScreens(false);

      gesture('started', 0);
      listeners['angularLynxBack']!();

      expect(calls).toEqual([['commit'], ['cancel']]);
      await vi.waitFor(() => expect(router.url).toBe('/'));
    });

    it('ends a gesture that never ended when another starts', async () => {
      const { calls } = await twoScreens();

      gesture('started', 0);
      gesture('started', 0);

      expect(calls).toEqual([['cancel']]);
    });

    it("leaves the gesture to a handler, which hears back as it's done", async () => {
      const { target } = await twoScreens();
      const handler = vi.fn();
      TestBed.inject(LynxBackButton).on(handler);

      gesture('started', 0);
      listeners['angularLynxBack']!();

      expect(target).not.toHaveBeenCalled();
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('gives back to a handler registered while a follower follows', async () => {
      const { calls } = await twoScreens();
      gesture('started', 0);
      const handler = vi.fn();
      TestBed.inject(LynxBackButton).on(handler);

      listeners['angularLynxBack']!();

      expect(calls).toEqual([['cancel']]);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('asks no follower on the first screen, or of an odd event', async () => {
      stubHost();
      start();
      await settle();
      const target = vi.fn(() => null);
      TestBed.inject(BackGestures).register(target);

      gesture('started', 0);
      listeners['angularLynxBackGesture']!();
      gesture('progressed');

      expect(target).not.toHaveBeenCalled();
    });

    it("reports a follower's error to the ErrorHandler", async () => {
      const handleError = vi.fn();
      const { target } = await twoScreens();
      TestBed.inject(ErrorHandler).handleError = handleError;
      const error = new Error('follower failed');
      target.mockImplementation(() => {
        throw error;
      });

      gesture('started', 0);
      gesture('progressed', 0.5);

      expect(handleError).toHaveBeenCalledWith(error);
    });
  });
});
