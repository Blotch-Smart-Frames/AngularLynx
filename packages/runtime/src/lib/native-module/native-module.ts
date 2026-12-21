import { DestroyRef, ErrorHandler, inject, Injectable } from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import {
  callOnBackground,
  isMainThread,
  relayedModule,
  relayFunctions,
  relayModuleObject,
  releaseFunction,
} from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import type { NativeModuleMap, NativeModuleProxy } from './native-module.types';

/**
 * What the service completes its subscriptions with when the app is
 * destroyed, or null when it's made outside an injection context, with
 * `new`. Angular has no public check for one, and `inject()` throws outside
 * it.
 */
const currentTeardown = (): {
  readonly destroyRef: DestroyRef;
  readonly errorHandler: ErrorHandler;
} | null => {
  try {
    return {
      destroyRef: inject(DestroyRef),
      errorHandler: inject(ErrorHandler),
    };
  } catch {
    return null;
  }
};

/**
 * The subscribers to one bridge event, and the listener the bridge was given
 * for them, which passes each event on to all of them.
 */
type BridgeEventListeners = {
  readonly listener: (...args: unknown[]) => void;
  readonly subscribers: Set<Subscriber<unknown[]>>;
};

/**
 * Wraps the Lynx native module bridge and JS module registry as an Angular injectable.
 *
 * **Native modules** (`NativeModules` global) let JS code call native platform
 * functions (iOS / Android / HarmonyOS). The host app registers modules on the
 * native side; this service provides typed access from Angular.
 *
 * **JS modules** (`lynx.getJSModule` / `lynx.registerModule`) share JavaScript
 * values within a single LynxView. This is the same API used internally by
 * `LynxInitData` and `LynxGlobalData` (via `GlobalEventEmitter`).
 *
 * Lynx provides both only on the background thread, while Angular runs on the
 * main thread. So on the main thread every method goes through the background
 * call relay (background-call.ts): calls run on the background thread, their
 * results and callbacks come back as JSON, and a module is a proxy whose
 * methods return promises.
 *
 * @usageNotes
 * ```typescript
 * const modules = inject(LynxNativeModule);
 *
 * // Call a native method (Promise-based wrapper over bridge.call)
 * const result = await modules.call<string>('getDeviceId', {});
 *
 * // Listen for native events until the component is destroyed
 * modules
 *   .events('onDeepLink')
 *   .pipe(takeUntilDestroyed())
 *   .subscribe(([url]) => console.log(url));
 *
 * // Access a typed custom native module
 * const storage = modules.getNativeModule('NativeLocalStorageModule');
 * storage?.setStorageItem('key', 'value');
 *
 * // JS module sharing within the LynxView
 * modules.registerJSModule('mySharedState', { count: 0 });
 * const state = modules.getJSModule<{ count: number }>('mySharedState');
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxNativeModule {
  /**
   * The subscriptions to each bridge event's {@link events}, by name, while
   * it has any.
   */
  readonly #bridgeEvents = new Map<string, BridgeEventListeners>();
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app: the app's subscriptions have
   * completed, and a new one completes at once.
   */
  #destroyed = false;

  constructor() {
    const teardown = currentTeardown();
    teardown?.destroyRef.onDestroy(() => {
      this.#destroyed = true;
      const subscribers = new Set<Subscriber<unknown[]>>();
      for (const { subscribers: some } of this.#bridgeEvents.values()) {
        for (const subscriber of some) subscribers.add(subscriber);
      }
      completeSubscribers(subscribers, teardown.errorHandler);
    });
  }

  #hasNativeModules(): boolean {
    return typeof NativeModules !== 'undefined' && NativeModules != null;
  }

  #hasLynx(): boolean {
    return (
      typeof lynx !== 'undefined' && typeof lynx.getJSModule === 'function'
    );
  }

  /**
   * Calls a native method via `NativeModules.bridge.call()`.
   *
   * The native callback API is wrapped in a Promise for ergonomic
   * use with `async`/`await`.
   *
   * Resolves `undefined` when there is no bridge (web preview, tests).
   */
  call<T = unknown>(
    name: string,
    params: Record<string, unknown> = {},
  ): Promise<T | undefined> {
    if (isMainThread() && typeof lynx === 'undefined') {
      // No background thread to relay to.
      return Promise.resolve(undefined);
    }
    return callOnBackground('nativeBridgeCall', name, params) as Promise<
      T | undefined
    >;
  }

  /**
   * Emits each bridge event `name` the host sends through
   * `NativeModules.bridge`, as the array of arguments it was sent with. From
   * the main thread, where Angular runs, the arguments are copied as JSON.
   *
   * Every subscription to an event shares one listener, given to the bridge
   * by the first. Once the last of them ends, the main thread lets go of the
   * listener, and what reached the subscriptions with it, as {@link release}
   * would, and the event no longer crosses to the main thread. Lynx's bridge
   * has no way to take a listener off, so the background thread gives it one
   * listener for each event for the page's lifetime, which passes the event
   * on to the listeners still held: a later subscription adds itself there.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it. Without a bridge (the web preview, tests) it
   * never emits.
   *
   * @usageNotes
   * ```typescript
   * constructor() {
   *   inject(LynxNativeModule)
   *     .events<[url: string]>('onDeepLink')
   *     .pipe(takeUntilDestroyed())
   *     .subscribe(([url]) => this.open(url));
   * }
   * ```
   */
  events<T extends unknown[] = unknown[]>(name: string): Observable<T> {
    return new Observable<unknown[]>((subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      let listeners = this.#bridgeEvents.get(name);
      if (!listeners) {
        const subscribers = new Set<Subscriber<unknown[]>>();
        listeners = {
          subscribers,
          // Over a copy: a subscriber can end itself, or another, as it
          // hears the event, such as with take(1).
          listener: (...args: unknown[]) => {
            for (const each of Array.from(subscribers)) each.next(args);
          },
        };
        this.#bridgeEvents.set(name, listeners);
        this.#listen(name, listeners.listener);
      }
      const { listener, subscribers } = listeners;
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
        if (subscribers.size > 0) return;
        // An event already on its way finds this set empty, and a later
        // subscription makes a set and a listener of its own, so nothing
        // hears an event twice.
        this.#bridgeEvents.delete(name);
        releaseFunction(listener);
      };
    }) as Observable<T>;
  }

  /**
   * Subscribes to a native event via `NativeModules.bridge.on()`. From the
   * main thread, the callback gets the event's arguments copied as JSON, and
   * is kept while the page is open, unless it's passed to {@link release}.
   *
   * No-op when there is no bridge.
   *
   * @deprecated Subscribe to {@link events} instead, and end the subscription
   * with `takeUntilDestroyed()` or `unsubscribe()`, as for any `Observable`:
   * that lets go of the listener without {@link release}.
   */
  on(name: string, callback: (...args: unknown[]) => void): void {
    this.#listen(name, callback);
  }

  /**
   * Gives the bridge `listener` for the event `name`.
   */
  #listen(name: string, listener: (...args: unknown[]) => void): void {
    callOnBackground('nativeBridgeOn', name, relayFunctions(listener)).catch(
      () => {
        // Without a background thread there's no bridge to listen to.
      },
    );
  }

  /**
   * Lets go of a function this thread gave a native module's or a JS module's
   * method, or the deprecated `on()`, once the module won't call it again,
   * such as a callback that has answered its one request. From the main thread such a
   * function is kept while the page is open, with everything it holds, since
   * the module could call it at any time; after this, it can be collected,
   * and the module calling it reaches nothing. A listener given to an
   * emitter's `addListener()` stays until `removeListener()` removes it.
   *
   * Pass the function itself. A method of an object you passed was sent on
   * its own, so release each one you're done with.
   *
   * No-op for a function that wasn't sent, and on the background thread,
   * where functions go to the module as they are.
   */
  release(callback: (...args: any[]) => unknown): void {
    releaseFunction(callback);
  }

  /**
   * Retrieves a custom native module by name from the `NativeModules` global.
   *
   * Augment the {@link NativeModuleMap} interface for type-safe access:
   *
   * ```typescript
   * export {};
   *
   * declare module '@blotch/angular-lynx' {
   *   interface NativeModuleMap {
   *     NativeLocalStorageModule: { ... };
   *   }
   * }
   *
   * const storage = modules.getNativeModule('NativeLocalStorageModule');
   * ```
   *
   * On the main thread, which can't reach native modules, it returns a proxy:
   * each method call runs on the background thread and returns a promise of
   * its result, and a call to a module or method the host doesn't have
   * rejects. The return type says so: a module in {@link NativeModuleMap}
   * comes back as a {@link NativeModuleProxy} of it, and any other name as
   * `unknown`.
   *
   * Returns `undefined` outside Lynx, or on the background thread when the
   * module is not registered.
   */
  getNativeModule<K extends string>(
    name: K,
  ): K extends keyof NativeModuleMap
    ? NativeModuleProxy<NativeModuleMap[K]> | undefined
    : unknown {
    if (isMainThread()) {
      return (
        typeof lynx !== 'undefined' ? relayedModule('native', name) : undefined
      ) as any;
    }
    if (!this.#hasNativeModules()) {
      return undefined as any;
    }

    return (NativeModules as any)[name];
  }

  /**
   * Retrieves a JS module registered within this LynxView.
   *
   * This wraps `lynx.getJSModule()` — the same API used internally
   * for `GlobalEventEmitter`. On the main thread it returns a proxy, as
   * getNativeModule() does.
   *
   * Returns `undefined` when `lynx` is unavailable or, on the background
   * thread, when the module is not registered.
   */
  getJSModule<T = unknown>(name: string): T | undefined {
    if (isMainThread()) {
      return (
        typeof lynx !== 'undefined' ? relayedModule('js', name) : undefined
      ) as T | undefined;
    }
    if (!this.#hasLynx()) {
      return undefined;
    }

    return lynx.getJSModule<T>(name);
  }

  /**
   * Registers a JS module for sharing within this LynxView.
   *
   * Other code (including native callbacks) can retrieve it via
   * `getJSModule()` or `lynx.getJSModule()`. From the main thread, the
   * background thread registers a copy whose methods call this module's, with
   * their arguments copied as JSON and their return values dropped.
   *
   * No-op when `lynx` is unavailable.
   */
  registerJSModule<T extends object>(name: string, module: T): void {
    if (typeof lynx === 'undefined') {
      return;
    }
    callOnBackground('registerJSModule', name, relayModuleObject(module)).catch(
      () => {
        // Without a background thread there's no registry to add it to.
      },
    );
  }
}
