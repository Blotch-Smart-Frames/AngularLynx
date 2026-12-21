import { ErrorHandler, Injector, runInInjectionContext } from '@angular/core';
import { finalize, take } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxNativeModule } from './native-module';

/**
 * A service made in an injector of its own, as the app's root injector makes
 * it, which `destroy()` destroys as the app's is.
 */
const inInjector = (handleError = vi.fn()) => {
  const injector = Injector.create({
    providers: [{ provide: ErrorHandler, useValue: { handleError } }],
  }) as Injector & { destroy(): void };
  const modules = runInInjectionContext(injector, () => new LynxNativeModule());
  return { modules, destroy: () => injector.destroy(), handleError };
};

describe('LynxNativeModule', () => {
  afterEach(() => {
    delete (globalThis as any).lynx;
    delete (globalThis as any).NativeModules;
  });

  describe('when neither lynx nor NativeModules are defined', () => {
    it('does not throw when constructing', () => {
      expect(() => new LynxNativeModule()).not.toThrow();
    });

    it('call resolves with undefined', async () => {
      const service = new LynxNativeModule();

      await expect(service.call('test')).resolves.toBeUndefined();
    });

    it('on is a no-op', () => {
      const service = new LynxNativeModule();

      expect(() => service.on('test', vi.fn())).not.toThrow();
    });

    it('events never emits', () => {
      const next = vi.fn();

      const subscription = new LynxNativeModule()
        .events('test')
        .subscribe(next);
      subscription.unsubscribe();

      expect(next).not.toHaveBeenCalled();
    });

    it('getNativeModule returns undefined', () => {
      const service = new LynxNativeModule();

      expect(service.getNativeModule('SomeModule')).toBeUndefined();
    });

    it('getJSModule returns undefined', () => {
      const service = new LynxNativeModule();

      expect(service.getJSModule('test')).toBeUndefined();
    });

    it('registerJSModule is a no-op', () => {
      const service = new LynxNativeModule();

      expect(() =>
        service.registerJSModule('test', { value: 1 }),
      ).not.toThrow();
    });
  });

  describe('NativeModules.bridge', () => {
    let callMock: ReturnType<typeof vi.fn>;
    let onMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      callMock = vi.fn();
      onMock = vi.fn();
      (globalThis as any).NativeModules = {
        bridge: { call: callMock, on: onMock },
      };
    });

    it('call invokes bridge.call and resolves with the first callback arg', async () => {
      callMock.mockImplementation(
        (
          _name: string,
          _params: Record<string, unknown>,
          cb: (...args: unknown[]) => void,
        ) => {
          cb('result-value');
        },
      );
      const service = new LynxNativeModule();

      const result = await service.call<string>('getDeviceId', { key: 'abc' });

      expect(callMock).toHaveBeenCalledWith(
        'getDeviceId',
        { key: 'abc' },
        expect.any(Function),
      );
      expect(result).toBe('result-value');
    });

    it('call defaults params to empty object', async () => {
      callMock.mockImplementation(
        (
          _name: string,
          _params: Record<string, unknown>,
          cb: (...args: unknown[]) => void,
        ) => {
          cb(null);
        },
      );
      const service = new LynxNativeModule();

      await service.call('test');

      expect(callMock).toHaveBeenCalledWith('test', {}, expect.any(Function));
    });

    it('on forwards to bridge.on', () => {
      const service = new LynxNativeModule();
      const callback = vi.fn();

      service.on('onDeepLink', callback);
      onMock.mock.calls[0]![1]('app://home');

      expect(onMock).toHaveBeenCalledWith('onDeepLink', expect.any(Function));
      expect(callback).toHaveBeenCalledWith('app://home');
    });

    /**
     * The listener the service gave the bridge `nth` (from 0).
     */
    const bridgeListener = (nth = 0) =>
      onMock.mock.calls[nth]![1] as (...args: unknown[]) => void;

    it('events emits each bridge event as its arguments', () => {
      const seen: unknown[][] = [];

      new LynxNativeModule()
        .events<[string, number]>('onDeepLink')
        .subscribe((args) => seen.push(args));
      bridgeListener()('app://home', 2);

      expect(onMock).toHaveBeenCalledWith('onDeepLink', expect.any(Function));
      expect(seen).toEqual([['app://home', 2]]);
    });

    it('gives the bridge one listener for every subscription to an event', () => {
      const modules = new LynxNativeModule();
      const first = vi.fn();
      const second = vi.fn();

      modules.events('onDeepLink').subscribe(first);
      modules.events('onDeepLink').subscribe(second);
      modules.events('onPush').subscribe();
      bridgeListener()('app://home');

      expect(onMock.mock.calls.map(([name]) => name)).toEqual([
        'onDeepLink',
        'onPush',
      ]);
      expect(first).toHaveBeenCalledWith(['app://home']);
      expect(second).toHaveBeenCalledWith(['app://home']);
    });

    it('stops passing events on to a subscription once it ends', () => {
      const modules = new LynxNativeModule();
      const kept = vi.fn();
      const ended = vi.fn();
      modules.events('onDeepLink').subscribe(kept);
      const subscription = modules.events('onDeepLink').subscribe(ended);

      subscription.unsubscribe();
      bridgeListener()('app://home');

      expect(kept).toHaveBeenCalledTimes(1);
      expect(ended).not.toHaveBeenCalled();
    });

    it('hears an event again after the last subscription ended and another started', () => {
      const modules = new LynxNativeModule();
      const before = vi.fn();
      const after = vi.fn();
      modules.events('onDeepLink').subscribe(before).unsubscribe();

      modules.events('onDeepLink').subscribe(after);
      bridgeListener()('app://home');

      expect(onMock).toHaveBeenCalledTimes(1);
      expect(before).not.toHaveBeenCalled();
      expect(after.mock.calls).toEqual([[['app://home']]]);
    });

    it('passes an event on to every subscription, even when one ends another as it hears it', () => {
      const modules = new LynxNativeModule();
      const later = vi.fn();
      const once = vi.fn();
      modules.events('onDeepLink').pipe(take(1)).subscribe(once);
      modules.events('onDeepLink').subscribe(later);

      bridgeListener()('a');
      bridgeListener()('b');

      expect(once.mock.calls).toEqual([[['a']]]);
      expect(later.mock.calls).toEqual([[['a']], [['b']]]);
    });

    it('completes the subscriptions when the app is destroyed, and new ones at once', () => {
      const { modules, destroy } = inInjector();
      const complete = vi.fn();
      const next = vi.fn();
      modules.events('onDeepLink').subscribe({ complete });
      modules.events('onPush').subscribe({ complete });

      destroy();
      bridgeListener()('app://home');
      modules.events('onDeepLink').subscribe({ next, complete });

      expect(complete).toHaveBeenCalledTimes(3);
      expect(next).not.toHaveBeenCalled();
      expect(onMock).toHaveBeenCalledTimes(2);
    });

    it("reports a subscription's teardown that throws as the app is destroyed, and completes the others", () => {
      const { modules, destroy, handleError } = inInjector();
      const complete = vi.fn();
      modules
        .events('onDeepLink')
        .pipe(
          finalize(() => {
            throw new Error('teardown');
          }),
        )
        .subscribe();
      modules.events('onDeepLink').subscribe({ complete });

      destroy();

      expect(complete).toHaveBeenCalled();
      expect(handleError).toHaveBeenCalledTimes(1);
    });
  });

  describe('getNativeModule', () => {
    it('returns the module from NativeModules global', () => {
      const mockModule = {
        setStorageItem: vi.fn(),
        getStorageItem: vi.fn(),
      };
      (globalThis as any).NativeModules = {
        bridge: { call: vi.fn(), on: vi.fn() },
        NativeLocalStorageModule: mockModule,
      };
      const service = new LynxNativeModule();

      const result = service.getNativeModule('NativeLocalStorageModule');

      expect(result).toBe(mockModule);
    });

    it('returns undefined for unregistered module', () => {
      (globalThis as any).NativeModules = {
        bridge: { call: vi.fn(), on: vi.fn() },
      };
      const service = new LynxNativeModule();

      expect(service.getNativeModule('NonExistent')).toBeUndefined();
    });
  });

  describe('lynx JS module APIs', () => {
    let getJSModuleMock: ReturnType<typeof vi.fn>;
    let registerModuleMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      getJSModuleMock = vi.fn();
      registerModuleMock = vi.fn();
      (globalThis as any).lynx = {
        getJSModule: getJSModuleMock,
        registerModule: registerModuleMock,
      };
    });

    it('getJSModule delegates to lynx.getJSModule', () => {
      const emitter = { addListener: vi.fn() };
      getJSModuleMock.mockReturnValue(emitter);
      const service = new LynxNativeModule();

      const result = service.getJSModule('GlobalEventEmitter');

      expect(getJSModuleMock).toHaveBeenCalledWith('GlobalEventEmitter');
      expect(result).toBe(emitter);
    });

    it('getJSModule returns undefined for unregistered module', () => {
      getJSModuleMock.mockReturnValue(undefined);
      const service = new LynxNativeModule();

      expect(service.getJSModule('unknown')).toBeUndefined();
    });

    it('registerJSModule delegates to lynx.registerModule', () => {
      const service = new LynxNativeModule();
      const module = { count: 0 };

      service.registerJSModule('myState', module);

      expect(registerModuleMock).toHaveBeenCalledWith('myState', module);
    });
  });

  // Angular runs on the main thread, which has neither NativeModules nor the
  // JS module registry, so every method goes through the background call relay
  // there (issue #81).
  describe('on the main thread', () => {
    const dispatched: Array<{ type: string; data: string }> = [];

    beforeEach(() => {
      dispatched.length = 0;
      vi.stubGlobal('__MAIN_THREAD__', true);
      (globalThis as any).lynx = {
        getJSContext: () => ({
          addEventListener: vi.fn(),
          dispatchEvent: (event: { type: string; data: string }) =>
            dispatched.push(event),
        }),
      };
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /**
     * The calls sent to the background thread.
     */
    const sent = () =>
      dispatched
        .filter((event) => event.type === 'AngularLynx.BackgroundCall')
        .map((event) => JSON.parse(event.data));

    it('relays call()', () => {
      void new LynxNativeModule().call('getDeviceId', { key: 'abc' });

      expect(sent()[0]).toMatchObject({
        name: 'nativeBridgeCall',
        args: ['getDeviceId', { key: 'abc' }],
      });
    });

    it('resolves call() undefined without a Lynx host to relay to', async () => {
      delete (globalThis as any).lynx;

      await expect(
        new LynxNativeModule().call('getDeviceId'),
      ).resolves.toBeUndefined();
    });

    it('relays on() with the callback as a marker', () => {
      new LynxNativeModule().on('onDeepLink', vi.fn());

      expect(sent()[0]).toMatchObject({
        name: 'nativeBridgeOn',
        args: ['onDeepLink', { __angularLynxCallback: expect.any(Number) }],
      });
    });

    it('relays the listener of events() once, and lets go of it when the last subscription ends', () => {
      const modules = new LynxNativeModule();
      const first = modules.events('onDeepLink').subscribe();
      const second = modules.events('onDeepLink').subscribe();
      const id = sent()[0].args[1].__angularLynxCallback;

      first.unsubscribe();
      const whileOneIsLeft = sent().length;
      second.unsubscribe();

      expect(whileOneIsLeft).toBe(1);
      expect(sent()).toMatchObject([
        {
          name: 'nativeBridgeOn',
          args: ['onDeepLink', { __angularLynxCallback: id }],
        },
        { name: 'releaseFunctions', args: [[id]] },
      ]);
    });

    it('swallows an on() the relay rejects', async () => {
      (globalThis as any).lynx = {
        getJSContext: () => {
          throw new Error('no background thread');
        },
      };

      expect(() => new LynxNativeModule().on('evt', vi.fn())).not.toThrow();
      await Promise.resolve();
    });

    it('release() tells the background thread to drop the stand-in of a callback it sent', () => {
      const modules = new LynxNativeModule();
      const callback = vi.fn();
      modules.on('onDeepLink', callback);
      const id = sent()[0].args[1].__angularLynxCallback;

      modules.release(callback);
      modules.release(callback);

      expect(sent().slice(1)).toMatchObject([
        { name: 'releaseFunctions', args: [[id]] },
      ]);
    });

    it('release() sends nothing for a function it never sent', () => {
      new LynxNativeModule().release(vi.fn());

      expect(sent()).toEqual([]);
    });

    it('swallows a release() the relay rejects', async () => {
      const modules = new LynxNativeModule();
      const callback = vi.fn();
      modules.on('onDeepLink', callback);
      (globalThis as any).lynx = {
        getJSContext: () => {
          throw new Error('no background thread');
        },
      };

      expect(() => modules.release(callback)).not.toThrow();
      await Promise.resolve();
    });

    it('returns a proxy from getNativeModule() whose methods relay', () => {
      const device = new LynxNativeModule().getNativeModule('DeviceModule') as {
        getBatteryLevel(done: () => void): Promise<unknown>;
      };

      void device.getBatteryLevel(() => {});

      expect(sent()[0]).toMatchObject({
        name: 'callModule',
        args: [
          'native',
          'DeviceModule',
          'getBatteryLevel',
          [expect.any(Object)],
        ],
      });
    });

    it('returns a proxy from getJSModule() whose methods relay', () => {
      const emitter = new LynxNativeModule().getJSModule<{
        emit(event: string, args: unknown[]): void;
      }>('GlobalEventEmitter');

      emitter!.emit('ping', ['pong']);

      expect(sent()[0]).toMatchObject({
        name: 'callModule',
        args: ['js', 'GlobalEventEmitter', 'emit', ['ping', ['pong']]],
      });
    });

    it('returns no module outside a Lynx host', () => {
      delete (globalThis as any).lynx;
      const service = new LynxNativeModule();

      expect(service.getNativeModule('DeviceModule')).toBeUndefined();
      expect(service.getJSModule('GlobalEventEmitter')).toBeUndefined();
    });

    it('relays registerJSModule() with its methods as markers', () => {
      new LynxNativeModule().registerJSModule('shared', {
        count: 1,
        ping: () => {},
      });

      expect(sent()[0]).toMatchObject({
        name: 'registerJSModule',
        args: [
          'shared',
          { count: 1, ping: { __angularLynxCallback: expect.any(Number) } },
        ],
      });
    });

    it('swallows a registerJSModule() the relay rejects', async () => {
      (globalThis as any).lynx = {
        getJSContext: () => {
          throw new Error('no background thread');
        },
      };

      expect(() =>
        new LynxNativeModule().registerJSModule('shared', {}),
      ).not.toThrow();
      await Promise.resolve();
    });
  });
});
