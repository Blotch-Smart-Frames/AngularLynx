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
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { repeat, take } from 'rxjs';
import { LynxLinking, routeOfLink } from './linking';

/** The links to the app the shell keeps until they're taken. */
let waiting: string[];
/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
let takeURLs: ReturnType<typeof vi.fn>;

/**
 * Stands in for an app `ng build --platform` made: its AngularLynxLinking
 * module, its global events and its global props.
 */
const stubHost = (
  opts: {
    module?: object;
    emitter?: object | null;
    globalProps?: Record<string, unknown>;
  } = {},
) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxLinking: opts.module ?? { takeURLs },
  });
  vi.stubGlobal('lynx', {
    __globalProps: opts.globalProps,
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
 * A link to the app arrives while it's open.
 */
const arrive = async (url: string) => {
  waiting.push(url);
  listeners['angularLynxURL']!();
  await settle();
};

const start = (...providers: unknown[]) => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), ...(providers as [])],
  });
  return TestBed.inject(LynxLinking);
};

describe('routeOfLink', () => {
  it.each([
    ['myapp://orders/42', '/orders/42'],
    ['myapp://orders/42?tab=items#top', '/orders/42?tab=items#top'],
    ['myapp:///orders/42', '/orders/42'],
    ['myapp://', '/'],
    ['myapp://?ref=mail', '/?ref=mail'],
    ['myapp:orders', '/orders'],
    ['https://example.com/orders/42?tab=items', '/orders/42?tab=items'],
    ['HTTP://example.com?x=1', '/?x=1'],
    ['https://example.com', '/'],
    ['/orders', '/orders'],
  ])('reads %s as %s', (url, route) => {
    expect(routeOfLink(url)).toBe(route);
  });
});

describe('LynxLinking, links to the app', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    waiting = [];
    listeners = {};
    takeURLs = vi.fn((done: (result: object) => void) =>
      done({ urls: waiting.splice(0) }),
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  describe('getInitialURL', () => {
    it('returns the link that started the app, from the global props', () => {
      stubHost({ globalProps: { initialURL: 'myapp://orders/42' } });

      expect(start().getInitialURL()).toBe('myapp://orders/42');
    });

    it.each([
      ['no global props', undefined],
      ['none', { theme: 'Light' }],
      ['an empty one', { initialURL: '' }],
      ['one that is not a string', { initialURL: 42 }],
    ])('returns null with %s', (_name, globalProps) => {
      stubHost({ globalProps });

      expect(start().getInitialURL()).toBeNull();
    });

    it('returns null where there is no lynx global, as in a plain test', () => {
      expect(start().getInitialURL()).toBeNull();
    });
  });

  describe('onURL', () => {
    it('hands the links that arrived before anything listened to the first handler', async () => {
      waiting.push('myapp://orders/1');
      stubHost();
      const handler = vi.fn();
      start().onURL(handler);
      await settle();

      expect(handler.mock.calls).toEqual([['myapp://orders/1']]);
      expect(takeURLs).toHaveBeenCalledTimes(1);
    });

    it('takes a link that arrives while the app is open when the shell says one is waiting', async () => {
      stubHost();
      const handler = vi.fn();
      start().onURL(handler);
      await settle();
      expect(handler).not.toHaveBeenCalled();

      await arrive('myapp://orders/1');
      await arrive('myapp://orders/2');

      expect(handler.mock.calls).toEqual([
        ['myapp://orders/1'],
        ['myapp://orders/2'],
      ]);
    });

    it('calls every handler, and listens once', async () => {
      const addListener = vi.fn((event: string, fn: () => void) => {
        listeners[event] = fn;
      });
      stubHost({ emitter: { addListener } });
      const first = vi.fn();
      const second = vi.fn();
      const linking = start();
      linking.onURL(first);
      linking.onURL(second);
      await settle();

      await arrive('myapp://x');

      expect(first).toHaveBeenCalledWith('myapp://x');
      expect(second).toHaveBeenCalledWith('myapp://x');
      expect(addListener).toHaveBeenCalledTimes(1);
    });

    it('stops calling a handler once it is removed', async () => {
      stubHost();
      const handler = vi.fn();
      const remove = start().onURL(handler);
      await settle();

      remove();
      await arrive('myapp://x');

      expect(handler).not.toHaveBeenCalled();
    });

    it('removes the handler when the component that registered it is destroyed', async () => {
      stubHost();
      const handler = vi.fn();

      @Component({ template: '' })
      class Screen {
        constructor() {
          inject(LynxLinking).onURL(handler);
        }
      }

      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection()],
      });
      const fixture = TestBed.createComponent(Screen);
      await settle();
      fixture.destroy();

      await arrive('myapp://x');

      expect(handler).not.toHaveBeenCalled();
    });

    it('removes the handler when the injector it was given is destroyed', async () => {
      stubHost();
      const handler = vi.fn();
      const linking = start();
      const injector = createEnvironmentInjector(
        [],
        TestBed.inject(EnvironmentInjector),
      );
      linking.onURL(handler, { injector });
      await settle();

      injector.destroy();
      await arrive('myapp://x');

      expect(handler).not.toHaveBeenCalled();
    });

    it('lets go of the DestroyRef callback when the handler is removed by hand', () => {
      stubHost();
      const linking = start();
      const unregister = vi.fn();
      const onDestroy = vi.fn(() => unregister);
      const injector = {
        get: () => ({ onDestroy }),
      } as unknown as EnvironmentInjector;

      const remove = linking.onURL(() => {}, { injector });
      expect(onDestroy).toHaveBeenCalledTimes(1);
      remove();
      remove();

      expect(unregister).toHaveBeenCalledTimes(2);
    });

    it("sends a handler's error to the ErrorHandler and still calls the others", async () => {
      stubHost();
      const error = new Error('handler failed');
      const handleError = vi.fn();
      const second = vi.fn();
      const linking = start({
        provide: ErrorHandler,
        useValue: { handleError },
      });
      linking.onURL(() => {
        throw error;
      });
      linking.onURL(second);
      await settle();

      await arrive('myapp://x');

      expect(handleError.mock.calls).toEqual([[error]]);
      expect(second).toHaveBeenCalledWith('myapp://x');
    });

    it('hears nothing on a host without the module, such as Lynx Explorer', async () => {
      stubHost({ module: {} });
      const handler = vi.fn();
      start().onURL(handler);
      await settle();

      listeners['angularLynxURL']!();
      await settle();

      expect(handler).not.toHaveBeenCalled();
    });

    it('takes nothing from a module that answers without links', async () => {
      takeURLs.mockImplementation((done: (result?: object) => void) => done());
      stubHost();
      const handler = vi.fn();
      start().onURL(handler);
      await settle();

      expect(takeURLs).toHaveBeenCalledTimes(1);
      expect(handler).not.toHaveBeenCalled();
    });

    it('still takes the waiting links where global events cannot be heard', async () => {
      waiting.push('myapp://x');
      stubHost({
        emitter: {
          addListener: () => {
            throw new Error('no background thread');
          },
        },
      });
      const handler = vi.fn();
      start().onURL(handler);
      await settle();

      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('takes them on a host without a GlobalEventEmitter too', async () => {
      waiting.push('myapp://x');
      stubHost({ emitter: null });
      const handler = vi.fn();
      start().onURL(handler);
      await settle();

      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('leaves the links in the shell once its injector is destroyed, for the next app to take', async () => {
      stubHost();
      const handler = vi.fn();
      start().onURL(handler);
      await settle();
      // An event that reaches the old listener before it's taken off.
      const stale = listeners['angularLynxURL']!;
      TestBed.resetTestingModule();

      waiting.push('myapp://orders/1');
      stale();
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(takeURLs).toHaveBeenCalledTimes(1);
      expect(waiting).toEqual(['myapp://orders/1']);
      const next = vi.fn();
      start().onURL(next);
      await settle();
      expect(next).toHaveBeenCalledWith('myapp://orders/1');
    });

    it("takes its listener off the shell's event once its injector is destroyed", async () => {
      stubHost();
      start().onURL(vi.fn());
      await settle();
      expect(listeners['angularLynxURL']).toBeDefined();

      TestBed.resetTestingModule();
      await settle();

      // The emitter, and the relay to it, no longer keep the old service.
      expect(listeners['angularLynxURL']).toBeUndefined();
    });

    it('starts no listener once its injector is destroyed', async () => {
      const addListener = vi.fn();
      stubHost({ emitter: { addListener } });
      const linking = start();
      TestBed.resetTestingModule();

      linking.onURL(vi.fn());
      await settle();

      expect(addListener).not.toHaveBeenCalled();
      expect(takeURLs).not.toHaveBeenCalled();
    });
  });

  describe('urls', () => {
    it('emits the links that arrived before anything subscribed to the first subscriber', async () => {
      waiting.push('myapp://orders/42');
      stubHost();
      const linking = start();
      await settle();
      // Nothing listens until something subscribes.
      expect(takeURLs).not.toHaveBeenCalled();

      const url = vi.fn();
      linking.urls.subscribe(url);
      await settle();

      expect(url.mock.calls).toEqual([['myapp://orders/42']]);
    });

    it('emits each link to every subscriber until its subscription ends, and listens once', async () => {
      const addListener = vi.fn((event: string, fn: () => void) => {
        listeners[event] = fn;
      });
      stubHost({ emitter: { addListener, removeListener: vi.fn() } });
      const linking = start();
      const first = vi.fn();
      const second = vi.fn();
      const subscription = linking.urls.subscribe(first);
      linking.urls.subscribe(second);
      await settle();

      await arrive('myapp://a');
      subscription.unsubscribe();
      await arrive('myapp://b');

      expect(first.mock.calls).toEqual([['myapp://a']]);
      expect(second.mock.calls).toEqual([['myapp://a'], ['myapp://b']]);
      expect(addListener).toHaveBeenCalledTimes(1);
    });

    it('keeps the waiting links a subscription that ends after one left for the next subscriber', async () => {
      waiting.push('myapp://a', 'myapp://b');
      stubHost();
      const linking = start();
      const first = vi.fn();
      linking.urls.pipe(take(1)).subscribe(first);
      await settle();
      expect(first.mock.calls).toEqual([['myapp://a']]);

      const next = vi.fn();
      linking.urls.subscribe(next);
      await settle();

      expect(next.mock.calls).toEqual([['myapp://b']]);
    });

    it('keeps a waiting link for the next subscriber when one ends before it gets it', async () => {
      waiting.push('myapp://a', 'myapp://b');
      stubHost();
      const linking = start();
      linking.urls.pipe(take(1)).subscribe();
      await settle(); // 'a' goes to it, and 'b' waits.

      const gone = vi.fn();
      linking.urls.subscribe(gone).unsubscribe();
      await settle();
      const next = vi.fn();
      linking.urls.subscribe(next);
      await settle();

      expect(gone).not.toHaveBeenCalled();
      expect(next.mock.calls).toEqual([['myapp://b']]);
    });

    it('emits the waiting links one at a time to a subscription that resubscribes', async () => {
      waiting.push('myapp://a', 'myapp://b');
      stubHost();
      const url = vi.fn();
      start().urls.pipe(take(1), repeat(2)).subscribe(url);
      await settle();

      expect(url.mock.calls).toEqual([['myapp://a'], ['myapp://b']]);
    });

    it('hands what waited over before a link that arrives once a subscriber has come', async () => {
      waiting.push('myapp://a', 'myapp://b');
      stubHost();
      const linking = start();
      linking.urls.pipe(take(1)).subscribe();
      await settle();

      const url = vi.fn();
      linking.urls.subscribe(url);
      await arrive('myapp://c');

      expect(url.mock.calls).toEqual([['myapp://b'], ['myapp://c']]);
    });

    it('emits a link once to a subscription that resubscribes as it hears it', async () => {
      stubHost();
      const url = vi.fn();
      const linking = start();
      // take(1) ends the subscription and repeat() makes a new one, both
      // while the link is being handed over: the new one waits for the next.
      linking.urls.pipe(take(1), repeat(3)).subscribe(url);
      await settle();

      await arrive('myapp://a');
      expect(url.mock.calls).toEqual([['myapp://a']]);
      await arrive('myapp://b');
      expect(url.mock.calls).toEqual([['myapp://a'], ['myapp://b']]);
    });

    it('skips a subscriber that an earlier one unsubscribed as it heard the link', async () => {
      stubHost();
      const linking = start();
      const second = vi.fn();
      linking.urls.subscribe(() => subscription.unsubscribe());
      const subscription = linking.urls.subscribe(second);
      await settle();

      await arrive('myapp://a');

      expect(second).not.toHaveBeenCalled();
    });

    it("takes its listener off the shell's event even when completing a subscriber throws, and so does the ErrorHandler", async () => {
      stubHost();
      const linking = start({
        provide: ErrorHandler,
        useValue: {
          handleError: () => {
            throw new Error('handler');
          },
        },
      });
      linking.urls.subscribe().add(() => {
        throw new Error('teardown');
      });
      await settle();
      expect(listeners['angularLynxURL']).toBeDefined();

      expect(() => TestBed.resetTestingModule()).toThrow();
      await settle();

      expect(listeners['angularLynxURL']).toBeUndefined();
    });

    it('ends a subscription made in a component with takeUntilDestroyed()', async () => {
      stubHost();
      const url = vi.fn();
      @Component({ template: '' })
      class Orders {
        constructor() {
          inject(LynxLinking).urls.pipe(takeUntilDestroyed()).subscribe(url);
        }
      }
      start();
      const fixture = TestBed.createComponent(Orders);
      await settle();
      await arrive('myapp://a');
      fixture.destroy();
      await arrive('myapp://b');

      expect(url.mock.calls).toEqual([['myapp://a']]);
    });

    it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
      stubHost();
      const linking = start();
      const complete = vi.fn();
      linking.urls.subscribe({ complete });

      TestBed.resetTestingModule();
      expect(complete).toHaveBeenCalledTimes(1);

      const late = vi.fn();
      linking.urls.subscribe({ complete: late });
      expect(late).toHaveBeenCalledTimes(1);
    });
  });
});
