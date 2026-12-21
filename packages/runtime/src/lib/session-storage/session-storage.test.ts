import {
  type EnvironmentInjector,
  DestroyRef,
  ErrorHandler,
  Injector,
  runInInjectionContext,
} from '@angular/core';
import { take } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxSessionStorage } from './session-storage';

/**
 * Makes the service in an injection context, as `providedIn: 'root'` does,
 * so it completes its streams when the injector is destroyed, as the app's
 * is.
 */
const inInjector = (handleError = vi.fn()) => {
  const injector = Injector.create({
    providers: [{ provide: ErrorHandler, useValue: { handleError } }],
  }) as Injector & { destroy(): void };
  const service = runInInjectionContext(
    injector,
    () => new LynxSessionStorage(),
  );
  return { service, destroy: () => injector.destroy(), handleError };
};

const createMockInjector = () => {
  const destroyCallbacks: (() => void)[] = [];
  const mockDestroyRef: DestroyRef = {
    onDestroy: (cb: () => void) => {
      destroyCallbacks.push(cb);
      return () => {};
    },
  } as any;
  const injector = {
    get: (token: any) => {
      if (token === DestroyRef) return mockDestroyRef;
      throw new Error(`Unexpected token: ${token}`);
    },
  } as EnvironmentInjector;
  return { injector, destroyCallbacks };
};

describe('LynxSessionStorage', () => {
  afterEach(() => {
    delete (globalThis as any).lynx;
  });

  describe('when lynx is not defined', () => {
    it('does not throw when constructing', () => {
      expect(() => new LynxSessionStorage()).not.toThrow();
    });

    it('setItem stores in memory', () => {
      const service = new LynxSessionStorage();
      service.setItem('key', { value: 1 });

      return expect(service.getItem('key')).resolves.toEqual({ value: 1 });
    });

    it('getItem resolves with undefined for unset key', async () => {
      const service = new LynxSessionStorage();

      await expect(service.getItem('key')).resolves.toBeUndefined();
    });

    it('subscribe returns a subscription', () => {
      const service = new LynxSessionStorage();

      const sub = service.subscribe('key', vi.fn());

      expect(sub).toEqual({ key: 'key', listenerId: expect.any(Number) });
    });

    it('setItem notifies subscribers', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();
      service.subscribe('key', callback);

      service.setItem('key', 42);

      expect(callback).toHaveBeenCalledWith(42);
    });

    it('unsubscribe stops notifications', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();
      const sub = service.subscribe('key', callback);
      service.unsubscribe(sub);

      service.setItem('key', 99);

      expect(callback).not.toHaveBeenCalled();
    });

    it("changes emits this page's writes, and stops once unsubscribed", () => {
      const service = new LynxSessionStorage();
      const next = vi.fn();

      const subscription = service.changes<number>('count').subscribe(next);
      service.setItem('count', 1);
      service.setItem('other', 2);
      subscription.unsubscribe();
      service.setItem('count', 3);

      expect(next.mock.calls).toEqual([[1]]);
    });

    it('watch keeps a write made before its seed arrives, rather than the older seed', async () => {
      const service = new LynxSessionStorage();
      service.setItem('counter', 1);
      const { injector } = createMockInjector();

      const counter = service.watch<number>('counter', { injector });
      service.setItem('counter', 2);
      await Promise.resolve();

      expect(counter()).toBe(2);
    });

    it('watch returns a functional signal', async () => {
      const service = new LynxSessionStorage();
      const { injector } = createMockInjector();

      const value = service.watch<number>('counter', { injector });
      expect(value()).toBeUndefined();

      service.setItem('counter', 5);
      expect(value()).toBe(5);
    });
  });

  describe('when lynx is defined without session storage methods', () => {
    beforeEach(() => {
      (globalThis as any).lynx = {};
    });

    it('setItem stores in memory', () => {
      const service = new LynxSessionStorage();
      service.setItem('key', 'hello');

      return expect(service.getItem('key')).resolves.toBe('hello');
    });

    it('getItem resolves with undefined for unset key', async () => {
      const service = new LynxSessionStorage();

      await expect(service.getItem('missing')).resolves.toBeUndefined();
    });

    it('subscribe and setItem notify listeners', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();
      service.subscribe('key', callback);

      service.setItem('key', { data: true });

      expect(callback).toHaveBeenCalledWith({ data: true });
    });

    it('subscribing twice to the same key reuses the existing listener map', () => {
      // The first subscribe creates a fresh `Map` for the key; the second must
      // hit the `keyListeners` truthy branch and just add to it. Without this
      // test the false side of the `if (!keyListeners)` guard is uncovered.
      const service = new LynxSessionStorage();
      const cb1 = vi.fn();
      const cb2 = vi.fn();
      service.subscribe('shared', cb1);
      service.subscribe('shared', cb2);
      service.setItem('shared', 'v');
      expect(cb1).toHaveBeenCalledWith('v');
      expect(cb2).toHaveBeenCalledWith('v');
    });

    it('watch produces a reactive signal', () => {
      const service = new LynxSessionStorage();
      const { injector } = createMockInjector();

      const counter = service.watch<number>('counter', { injector });
      expect(counter()).toBeUndefined();

      service.setItem('counter', 1);
      expect(counter()).toBe(1);

      service.setItem('counter', 2);
      expect(counter()).toBe(2);
    });

    it('watch cleans up on destroy', () => {
      const service = new LynxSessionStorage();
      const { injector, destroyCallbacks } = createMockInjector();

      const counter = service.watch<number>('counter', { injector });
      service.setItem('counter', 1);
      expect(counter()).toBe(1);

      destroyCallbacks.forEach((cb) => cb());

      service.setItem('counter', 99);
      // Signal should no longer update after destroy.
      expect(counter()).toBe(1);
    });
  });

  // Lynx for Web's `lynx` has the methods, but its NativeApp doesn't back
  // them: getSessionStorageItem throws "is not a function".
  describe('when lynx is defined with session storage on the web', () => {
    beforeEach(() => {
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      (globalThis as any).lynx = {
        setSessionStorageItem: vi.fn(),
        getSessionStorageItem: vi.fn(() => {
          throw new TypeError(
            'this.getNativeApp(...).getSessionStorageItem is not a function',
          );
        }),
        subscribeSessionStorage: vi.fn(() => {
          throw new TypeError(
            'this.getNativeApp(...).subscribeSessionStorage is not a function',
          );
        }),
      };
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('stores, reads and notifies in memory instead', async () => {
      const service = new LynxSessionStorage();
      const { injector } = createMockInjector();
      const counter = service.watch<number>('counter', { injector });

      service.setItem('counter', 3);

      expect(counter()).toBe(3);
      await expect(service.getItem('counter')).resolves.toBe(3);
      expect(
        (globalThis as any).lynx.setSessionStorageItem,
      ).not.toHaveBeenCalled();
    });
  });

  describe('when lynx is defined with session storage', () => {
    let setSessionStorageItemMock: ReturnType<typeof vi.fn>;
    let getSessionStorageItemMock: ReturnType<typeof vi.fn>;
    let subscribeSessionStorageMock: ReturnType<typeof vi.fn>;
    let unsubscribeSessionStorageMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      setSessionStorageItemMock = vi.fn();
      getSessionStorageItemMock = vi.fn();
      subscribeSessionStorageMock = vi.fn().mockReturnValue(42);
      unsubscribeSessionStorageMock = vi.fn();
      (globalThis as any).lynx = {
        setSessionStorageItem: setSessionStorageItemMock,
        getSessionStorageItem: getSessionStorageItemMock,
        subscribeSessionStorage: subscribeSessionStorageMock,
        unsubscribeSessionStorage: unsubscribeSessionStorageMock,
      };
    });

    it('setItem calls lynx.setSessionStorageItem', () => {
      const service = new LynxSessionStorage();

      service.setItem('theme', { mode: 'dark' });

      expect(setSessionStorageItemMock).toHaveBeenCalledWith('theme', {
        mode: 'dark',
      });
    });

    it('getItem resolves with the value from the callback', async () => {
      getSessionStorageItemMock.mockImplementation(
        (key: string, cb: (value: unknown) => void) => {
          cb({ mode: 'light' });
        },
      );
      const service = new LynxSessionStorage();

      const result = await service.getItem('theme');

      expect(result).toEqual({ mode: 'light' });
    });

    it('getItem passes the correct key', async () => {
      getSessionStorageItemMock.mockImplementation(
        (_key: string, cb: (value: unknown) => void) => cb(null),
      );
      const service = new LynxSessionStorage();

      await service.getItem('myKey');

      expect(getSessionStorageItemMock).toHaveBeenCalledWith(
        'myKey',
        expect.any(Function),
      );
    });

    it('subscribe calls lynx.subscribeSessionStorage', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();

      service.subscribe('key', callback);
      subscribeSessionStorageMock.mock.calls[0][1]({ mode: 'dark' });

      expect(subscribeSessionStorageMock).toHaveBeenCalledWith(
        'key',
        expect.any(Function),
      );
      expect(callback).toHaveBeenCalledWith({ mode: 'dark' });
    });

    it('subscribe unwraps a primitive the main thread stored', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();

      service.subscribe('key', callback);
      subscribeSessionStorageMock.mock.calls[0][1]({ __data: 7 });

      expect(callback).toHaveBeenCalledWith(7);
    });

    it('subscribe returns a subscription for the key', () => {
      const service = new LynxSessionStorage();

      const sub = service.subscribe('key', vi.fn());

      expect(sub).toEqual({ key: 'key', listenerId: expect.any(Number) });
    });

    it('unsubscribe calls lynx.unsubscribeSessionStorage', () => {
      const service = new LynxSessionStorage();
      const sub = service.subscribe('theme', vi.fn());

      service.unsubscribe(sub);
      service.unsubscribe(sub);

      expect(unsubscribeSessionStorageMock).toHaveBeenCalledOnce();
      expect(unsubscribeSessionStorageMock).toHaveBeenCalledWith('theme', 42);
    });

    it('unsubscribe ignores a handle whose key differs from the one handed out', () => {
      const service = new LynxSessionStorage();
      const sub = service.subscribe('count', vi.fn());

      service.unsubscribe({ key: 'other', listenerId: sub.listenerId });

      expect(unsubscribeSessionStorageMock).not.toHaveBeenCalled();
    });

    it("unsubscribe ignores a subscription it didn't hand out", () => {
      const service = new LynxSessionStorage();

      service.unsubscribe({ key: 'theme', listenerId: 7 });

      expect(unsubscribeSessionStorageMock).not.toHaveBeenCalled();
    });

    describe('changes', () => {
      const notify = (call: number, value: unknown) =>
        (
          subscribeSessionStorageMock.mock.calls[call]![1] as (
            v: unknown,
          ) => void
        )(value);

      it("emits each change Lynx notifies, unwrapping the main thread's primitives", () => {
        const service = new LynxSessionStorage();
        const next = vi.fn();

        service.changes('count').subscribe(next);
        notify(0, 1);
        notify(0, { __data: 2 });

        expect(subscribeSessionStorageMock).toHaveBeenCalledWith(
          'count',
          expect.any(Function),
        );
        expect(next.mock.calls).toEqual([[1], [2]]);
      });

      it("shares one of Lynx's subscriptions per key, ended with the last subscription", () => {
        const service = new LynxSessionStorage();
        const first = vi.fn();
        const second = vi.fn();

        const one = service.changes('count').subscribe(first);
        const two = service.changes('count').subscribe(second);
        notify(0, 3);
        one.unsubscribe();
        notify(0, 4);

        expect(subscribeSessionStorageMock).toHaveBeenCalledOnce();
        expect(unsubscribeSessionStorageMock).not.toHaveBeenCalled();
        expect(first.mock.calls).toEqual([[3]]);
        expect(second.mock.calls).toEqual([[3], [4]]);

        two.unsubscribe();

        expect(unsubscribeSessionStorageMock).toHaveBeenCalledWith('count', 42);
      });

      it('gives each key a subscription of its own', () => {
        const service = new LynxSessionStorage();

        service.changes('a').subscribe();
        service.changes('b').subscribe();

        expect(
          subscribeSessionStorageMock.mock.calls.map(([key]) => key),
        ).toEqual(['a', 'b']);
      });

      it('lets a change already on its way after the last subscription ended reach nothing, even a later subscription', () => {
        const service = new LynxSessionStorage();
        const before = vi.fn();
        const after = vi.fn();

        service.changes('count').subscribe(before).unsubscribe();
        service.changes('count').subscribe(after);
        notify(0, 5);
        notify(1, 6);

        expect(subscribeSessionStorageMock).toHaveBeenCalledTimes(2);
        expect(before).not.toHaveBeenCalled();
        expect(after.mock.calls).toEqual([[6]]);
      });

      it('lets a subscription end itself as it hears a change, without keeping the others from it', () => {
        const service = new LynxSessionStorage();
        const once = vi.fn();
        const always = vi.fn();

        service.changes('count').pipe(take(1)).subscribe(once);
        service.changes('count').subscribe(always);
        notify(0, 1);
        notify(0, 2);

        expect(once.mock.calls).toEqual([[1]]);
        expect(always.mock.calls).toEqual([[1], [2]]);
      });

      it('subscribes to Lynx only once subscribed to', () => {
        const service = new LynxSessionStorage();

        service.changes('count');

        expect(subscribeSessionStorageMock).not.toHaveBeenCalled();
      });

      it("doesn't emit this page's own write a second time: Lynx notifies it", () => {
        const service = new LynxSessionStorage();
        const next = vi.fn();
        service.changes('count').subscribe(next);

        service.setItem('count', 1);

        expect(next).not.toHaveBeenCalled();
      });

      it('completes the subscriptions when the app is destroyed, and new ones at once', () => {
        const { service, destroy } = inInjector();
        const complete = vi.fn();
        service.changes('a').subscribe({ complete });
        service.changes('b').subscribe({ complete });

        destroy();

        expect(complete).toHaveBeenCalledTimes(2);
        expect(unsubscribeSessionStorageMock).toHaveBeenCalledTimes(2);

        const late = vi.fn();
        service.changes('a').subscribe({ complete: late });

        expect(late).toHaveBeenCalledOnce();
        expect(subscribeSessionStorageMock).toHaveBeenCalledTimes(2);
      });

      it("reports a subscription's teardown that throws as the app is destroyed, and completes the others", () => {
        const { service, destroy, handleError } = inInjector();
        const error = new Error('teardown');
        const complete = vi.fn();
        service
          .changes('a')
          .subscribe()
          .add(() => {
            throw error;
          });
        service.changes('b').subscribe({ complete });

        destroy();

        expect(complete).toHaveBeenCalledOnce();
        expect(handleError).toHaveBeenCalledOnce();
      });

      it('ends a deprecated subscribe() subscription when the app is destroyed', () => {
        const { service, destroy } = inInjector();
        const sub = service.subscribe('count', vi.fn());

        destroy();
        service.unsubscribe(sub);

        expect(unsubscribeSessionStorageMock).toHaveBeenCalledOnce();
      });

      it('hands out a subscription that has already ended after the app is destroyed', () => {
        const { service, destroy } = inInjector();
        destroy();

        const sub = service.subscribe('count', vi.fn());
        service.unsubscribe(sub);

        expect(sub).toEqual({ key: 'count', listenerId: expect.any(Number) });
        expect(subscribeSessionStorageMock).not.toHaveBeenCalled();
      });
    });

    describe('watch', () => {
      let injector: EnvironmentInjector;
      let destroyCallbacks: (() => void)[];

      beforeEach(() => {
        ({ injector, destroyCallbacks } = createMockInjector());
      });

      it('returns a signal seeded with undefined', () => {
        getSessionStorageItemMock.mockImplementation(() => {});
        const service = new LynxSessionStorage();

        const value = service.watch('key', { injector });

        expect(value()).toBeUndefined();
      });

      it('seeds the signal with the current value after async resolution', async () => {
        getSessionStorageItemMock.mockImplementation(
          (_key: string, cb: (value: unknown) => void) => cb({ count: 5 }),
        );
        const service = new LynxSessionStorage();

        const value = service.watch<{ count: number }>('counter', {
          injector,
        });
        await Promise.resolve();

        expect(value()).toEqual({ count: 5 });
      });

      it('subscribes to future changes for the key', () => {
        getSessionStorageItemMock.mockImplementation(() => {});
        const service = new LynxSessionStorage();

        service.watch('theme', { injector });

        expect(subscribeSessionStorageMock).toHaveBeenCalledWith(
          'theme',
          expect.any(Function),
        );
      });

      it('updates the signal when the subscription callback fires', () => {
        getSessionStorageItemMock.mockImplementation(() => {});
        const service = new LynxSessionStorage();

        const value = service.watch<string>('theme', { injector });
        const callback = subscribeSessionStorageMock.mock.calls[0][1] as (
          v: unknown,
        ) => void;
        callback('dark');

        expect(value()).toBe('dark');
      });

      it('unsubscribes when destroy is triggered', () => {
        getSessionStorageItemMock.mockImplementation(() => {});
        const service = new LynxSessionStorage();

        service.watch('key', { injector });
        destroyCallbacks.forEach((cb) => cb());

        expect(unsubscribeSessionStorageMock).toHaveBeenCalledWith('key', 42);
      });
    });
  });

  // The main thread's `lynx` global only exposes setSessionStorageItem/
  // getSessionStorageItem (synchronous, single-arg get) — no subscribe/
  // unsubscribe. See the class-level doc comment on LynxSessionStorage.
  describe('when lynx is defined with session storage on the main thread', () => {
    beforeEach(() => {
      vi.stubGlobal('__MAIN_THREAD__', true);
      (globalThis as any).lynx = {
        setSessionStorageItem: vi.fn(),
        getSessionStorageItem: vi.fn((key: string) =>
          key === 'theme' ? { mode: 'light' } : undefined,
        ),
      };
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('getItem calls the synchronous single-arg native API', async () => {
      const service = new LynxSessionStorage();

      const result = await service.getItem('theme');

      expect(result).toEqual({ mode: 'light' });
      expect(
        (globalThis as any).lynx.getSessionStorageItem,
      ).toHaveBeenCalledWith('theme');
    });

    it('getItem resolves undefined for an unset key without throwing', async () => {
      const service = new LynxSessionStorage();

      await expect(service.getItem('missing')).resolves.toBeUndefined();
    });

    it('subscribe does not call native subscribeSessionStorage (not present on this thread)', () => {
      const service = new LynxSessionStorage();

      // The mocked `lynx` has no subscribeSessionStorage/unsubscribeSessionStorage
      // at all, matching the real main thread — calling them would throw
      // "not a function". Falling back to the local map avoids that.
      const sub = service.subscribe('key', vi.fn());

      expect(sub).toEqual({ key: 'key', listenerId: expect.any(Number) });
    });

    it('unsubscribe does not call native unsubscribeSessionStorage (not present on this thread)', () => {
      const service = new LynxSessionStorage();
      const sub = service.subscribe('key', vi.fn());

      expect(() => service.unsubscribe(sub)).not.toThrow();
    });

    it('watch seeds from the synchronous native getItem without crashing', async () => {
      const service = new LynxSessionStorage();
      const { injector } = createMockInjector();

      const value = service.watch<{ mode: string }>('theme', { injector });
      await Promise.resolve();

      expect(value()).toEqual({ mode: 'light' });
    });

    it('watch cleans up via the local listener map on destroy', () => {
      const service = new LynxSessionStorage();
      const { injector, destroyCallbacks } = createMockInjector();

      expect(() => {
        service.watch('theme', { injector });
        destroyCallbacks.forEach((cb) => cb());
      }).not.toThrow();
    });

    it('setItem wraps primitives in an object before calling native API', () => {
      const setMock = vi.fn();
      (globalThis as any).lynx = {
        setSessionStorageItem: setMock,
        getSessionStorageItem: vi.fn(),
      };
      const service = new LynxSessionStorage();

      service.setItem('counter', 42);

      expect(setMock).toHaveBeenCalledWith('counter', { __data: 42 });
    });

    it('setItem does not double-wrap objects on main thread', () => {
      const setMock = vi.fn();
      (globalThis as any).lynx = {
        setSessionStorageItem: setMock,
        getSessionStorageItem: vi.fn(),
      };
      const service = new LynxSessionStorage();

      service.setItem('config', { mode: 'dark' });

      expect(setMock).toHaveBeenCalledWith('config', { mode: 'dark' });
    });

    it('getItem unwraps primitives stored via setItem', async () => {
      vi.unstubAllGlobals();
      vi.stubGlobal('__MAIN_THREAD__', true);
      (globalThis as any).lynx = {
        setSessionStorageItem: vi.fn(),
        getSessionStorageItem: vi.fn(() => ({ __data: 99 })),
      };
      const service = new LynxSessionStorage();

      const result = await service.getItem('counter');

      expect(result).toBe(99);
    });

    it('getItem does not unwrap actual object properties named __data', async () => {
      vi.unstubAllGlobals();
      vi.stubGlobal('__MAIN_THREAD__', true);
      (globalThis as any).lynx = {
        setSessionStorageItem: vi.fn(),
        getSessionStorageItem: vi.fn(() => ({ __data: 10, other: 20 })),
      };
      const service = new LynxSessionStorage();

      const result = await service.getItem('config');

      expect(result).toEqual({ __data: 10, other: 20 });
    });

    it('setItem notifies local subscribers on the main thread', () => {
      const service = new LynxSessionStorage();
      const callback = vi.fn();
      service.subscribe('counter', callback);

      service.setItem('counter', 5);

      // The main thread has no native pub/sub, so setItem must drive the
      // local listener map itself — this is the bridge watch() depends on.
      expect(callback).toHaveBeenCalledWith(5);
    });

    it('setItem drives a watch() signal on the main thread (regression)', () => {
      const service = new LynxSessionStorage();
      const { injector } = createMockInjector();

      const counter = service.watch<number>('counter', { injector });

      service.setItem('counter', 1);
      expect(counter()).toBe(1);

      service.setItem('counter', 2);
      expect(counter()).toBe(2);
    });
  });

  describe("other LynxViews' writes on the main thread", () => {
    // The main thread can't subscribe natively, so watch() subscribes through
    // the background thread, which sends each change back.
    type Listener = (event: { data: string }) => void;

    const loadMainThread = async () => {
      const listeners: Record<string, Listener> = {};
      const sent: Array<{ id: number; name: string; args: unknown[] }> = [];
      vi.resetModules();
      vi.stubGlobal('__MAIN_THREAD__', true);
      vi.stubGlobal('lynx', {
        setSessionStorageItem: vi.fn(),
        getSessionStorageItem: vi.fn(),
        getJSContext: () => ({
          addEventListener: (type: string, fn: Listener) =>
            (listeners[type] = fn),
          dispatchEvent: (event: { data: string }) =>
            sent.push(JSON.parse(event.data)),
        }),
      });
      const { LynxSessionStorage: Service } = await import('./session-storage');
      const change = (relayId: number, value: unknown) =>
        listeners['AngularLynx.SessionStorageChange']!({
          data: JSON.stringify({ relayId, value }),
        });
      return { service: new Service(), sent, change };
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('subscribes through the background thread and delivers its changes', async () => {
      const { service, sent, change } = await loadMainThread();
      const callback = vi.fn();

      service.subscribe('counter', callback);
      const [request] = sent;
      change(request!.args[1] as number, { __data: 3 });

      expect(request).toMatchObject({
        name: 'subscribeSessionStorage',
        args: ['counter', expect.any(Number)],
      });
      expect(callback).toHaveBeenCalledWith(3);
    });

    it("changes shares one background subscription per key, and emits this page's write at once too", async () => {
      const { service, sent, change } = await loadMainThread();
      const first = vi.fn();
      const second = vi.fn();

      const one = service.changes('counter').subscribe(first);
      service.changes('counter').subscribe(second);
      service.setItem('counter', 1);
      change(sent[0]!.args[1] as number, { __data: 1 });
      one.unsubscribe();

      expect(sent.map((m) => m.name)).toEqual(['subscribeSessionStorage']);
      expect(first.mock.calls).toEqual([[1], [1]]);
      expect(second.mock.calls).toEqual([[1], [1]]);
    });

    it('unsubscribes through the background thread', async () => {
      const { service, sent } = await loadMainThread();
      const subscription = service.subscribe('counter', vi.fn());

      service.unsubscribe(subscription);
      service.unsubscribe(subscription);

      expect(sent.map((m) => m.name)).toEqual([
        'subscribeSessionStorage',
        'unsubscribeSessionStorage',
      ]);
      expect(sent[1]!.args).toEqual([sent[0]!.args[1]]);
    });
  });

  it('getItem on the background thread unwraps a primitive the main thread stored', async () => {
    (globalThis as any).lynx = {
      setSessionStorageItem: vi.fn(),
      getSessionStorageItem: (_key: string, cb: (v: unknown) => void) =>
        cb({ __data: 'dark' }),
    };

    await expect(new LynxSessionStorage().getItem('theme')).resolves.toBe(
      'dark',
    );
  });
});
