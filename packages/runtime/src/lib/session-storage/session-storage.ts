import {
  type Injector,
  DestroyRef,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import { Observable, type Subscriber, type Subscription } from 'rxjs';
import {
  subscribeSessionStorageFromMainThread,
  unsubscribeSessionStorageFromMainThread,
} from '../background-call';
import { completeSubscribers, currentTeardown } from '../complete-subscribers';
import type { PlatformType } from '../system-info/system-info';
import type { SessionStorageSubscription } from './session-storage.types';

/**
 * The subscribers to one key's changes, and what ends the subscription to
 * Lynx's session storage that passes each change on to all of them.
 */
type KeyChanges = {
  readonly subscribers: Set<Subscriber<unknown>>;
  readonly stop: () => void;
};

/**
 * Wraps Lynx's session storage API for sharing data across multiple LynxViews.
 *
 * Session storage is a key-value store that persists for the lifetime of the
 * host app session. Unlike browser localStorage, values are objects (not strings)
 * and reads are asynchronous (callback-based in the native API, Promise-based here).
 *
 * The `setSessionStorageItem` / `getSessionStorageItem` / `subscribeSessionStorage` /
 * `unsubscribeSessionStorage` methods are not declared in `@lynx-js/types`, so we
 * access them via `any` — the APIs are stable and documented on lynxjs.org.
 *
 * The native surface differs by thread, and AngularLynx bootstraps the same
 * component tree on both (see runtime.ts), so this service must detect which
 * thread it's on rather than assume one shape everywhere:
 * - Background thread: `getSessionStorageItem(key, callback)` is async, plus
 *   `subscribeSessionStorage`/`unsubscribeSessionStorage` for pub/sub.
 * - Main thread (Lepus engine, see `Utils::CreateLynx` in lynx core): only
 *   `setSessionStorageItem`/`getSessionStorageItem` are registered — no
 *   subscribe/unsubscribe at all — and `getSessionStorageItem` is
 *   *synchronous*, taking just the key and returning the value directly.
 *   Calling it with a callback (the background-thread shape) throws a native
 *   "GetSessionStorageItem param size should be 1" fatal error. Subscriptions
 *   made there go through the background thread (see background-call.ts).
 *
 * @usageNotes
 * ```typescript
 * const sessionStorage = inject(LynxSessionStorage);
 *
 * // Write
 * sessionStorage.setItem('theme', { mode: 'dark' });
 *
 * // One-shot read
 * const theme = await sessionStorage.getItem<{ mode: string }>('theme');
 *
 * // Reactive signal (auto-subscribes, auto-cleans up with injection context)
 * const theme = sessionStorage.watch<{ mode: string }>('theme');
 * // theme() updates whenever another LynxView calls setItem('theme', ...)
 *
 * // Each change, until the component is destroyed
 * sessionStorage
 *   .changes<{ mode: string }>('theme')
 *   .pipe(takeUntilDestroyed())
 *   .subscribe((theme) => console.log(theme.mode));
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxSessionStorage {
  // In-memory fallback when native session storage is unavailable (web preview, tests, SSR).
  readonly #store = new Map<string, unknown>();
  /**
   * The subscribers to each key's {@link changes}, by key, while it has any.
   * They share the key's one native (or relayed) subscription, which ends
   * with the last of them.
   */
  readonly #keyChanges = new Map<string, KeyChanges>();
  /**
   * What the deprecated {@link subscribe} handed out, by its listener ID,
   * with the key it was for: {@link unsubscribe} ends one only for a handle
   * whose key matches too, as it did when each key had its own listeners.
   */
  readonly #callbackSubscriptions = new Map<
    number,
    { readonly key: string; readonly subscription: Subscription }
  >();
  #nextId = 0;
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
      const subscribers = new Set<Subscriber<unknown>>();
      for (const { subscribers: some } of this.#keyChanges.values()) {
        for (const subscriber of some) subscribers.add(subscriber);
      }
      completeSubscribers(subscribers, teardown.errorHandler);
    });
  }

  /**
   * Lynx for Web's background `lynx` declares the session storage methods
   * (lynx-core is the same script on every platform), but web-core's NativeApp
   * implements none of the ones they forward to: `getSessionStorageItem` throws
   * "getNativeApp(...).getSessionStorageItem is not a function" and crashed
   * the session-storage example in the docs' live preview. So the web uses the
   * in-memory fallback, like tests and SSR.
   *
   * The global `SystemInfo` is typed by `@lynx-js/types`, whose
   * `PlatformType` leaves out the `'web'` that web-core reports, hence the
   * cast to AngularLynx's own {@link PlatformType}, which has it.
   */
  #hasNativeSessionStorage(): boolean {
    return (
      typeof lynx !== 'undefined' &&
      typeof (lynx as any).setSessionStorageItem === 'function' &&
      !(
        typeof SystemInfo !== 'undefined' &&
        (SystemInfo.platform as PlatformType) === 'web'
      )
    );
  }

  /**
   * The main thread's `lynx` global never registers subscribe/unsubscribe
   * (only setSessionStorageItem/getSessionStorageItem exist there), so pub/sub
   * there uses the local subscribers, plus a subscription made through the
   * background thread (see {@link changes}).
   */
  #hasNativeSubscription(): boolean {
    return this.#hasNativeSessionStorage() && !this.#isMainThread();
  }

  #isMainThread(): boolean {
    return typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__;
  }

  /**
   * Undoes setItem's main-thread wrapping of primitives, so callers get back
   * exactly what they stored. Applies wherever a value written on the main
   * thread can come back: main-thread reads, and background-thread reads and
   * notifications. The `Object.keys(raw).length === 1` guard keeps this from
   * mangling genuine user objects: a real payload that happens to have a
   * `__data` key (e.g. `{ __data, other }`) has more than one key and is
   * returned untouched, so only our own single-key wrapper { __data } is
   * unwrapped.
   */
  #unwrap<T>(raw: unknown): T {
    return (
      raw != null &&
      typeof raw === 'object' &&
      '__data' in raw &&
      Object.keys(raw).length === 1
        ? raw.__data
        : raw
    ) as T;
  }

  /**
   * Notifies every subscriber to a key's {@link changes} of this thread's own
   * write. Extracted so the two callers that must drive the local pub/sub
   * layer — the in-memory fallback and the main-thread native path — share
   * one implementation (the main-thread path originally omitted it entirely,
   * which is what left watched signals stale).
   *
   * On the main thread native pub/sub does not exist, so this call is the
   * only way a write there reaches this page's subscribers right away.
   */
  #notifyLocalListeners(key: string, value: unknown): void {
    const subscribers = this.#keyChanges.get(key)?.subscribers;
    // Over a copy: a subscriber can end itself, or another, as it hears the
    // change, such as with take(1).
    for (const each of Array.from(subscribers ?? [])) each.next(value);
  }

  /**
   * Subscribes `listener` to Lynx's notifications of writes to `key`, and
   * returns what ends that subscription. On the background thread they cover
   * every LynxView's writes, this one's included. On the main thread they
   * come through the background thread, and this thread's own writes also
   * reach subscribers at once through {@link #notifyLocalListeners}, which
   * is all the in-memory store has.
   */
  #listen(key: string, listener: (value: unknown) => void): () => void {
    if (this.#hasNativeSubscription()) {
      const listenerId: number = (lynx as any).subscribeSessionStorage(
        key,
        (value: unknown) => listener(this.#unwrap(value)),
      );
      return () => (lynx as any).unsubscribeSessionStorage(key, listenerId);
    }
    // On the main thread, another LynxView's writes reach only a native
    // subscription, which only the background thread can make, so subscribe
    // there.
    if (this.#isMainThread() && this.#hasNativeSessionStorage()) {
      const relayId = subscribeSessionStorageFromMainThread(key, (value) =>
        listener(this.#unwrap(value)),
      );
      return () => unsubscribeSessionStorageFromMainThread(relayId);
    }
    // The in-memory store has no other LynxViews to hear.
    return () => {};
  }

  /**
   * Stores a value in session storage, shared across all LynxViews.
   * Existing subscribers for this key will be notified of the change.
   *
   * Two main-thread quirks are handled here, both discovered as on-device
   * crashes/bugs in the session-storage example:
   *
   * 1. **Values must be objects.** The main thread's native
   *    setSessionStorageItem rejects primitives with a fatal
   *    "SetSessionStorageItem param 1 should be Object" error, so a bare
   *    `setItem('counter', 1)` would crash on Increment. We wrap primitives
   *    in `{ __data }` (getItem unwraps them symmetrically).
   *
   * 2. **No native pub/sub.** The main thread registers only get/set — there
   *    is no subscribeSessionStorage — so {@link watch}'s subscription falls
   *    back to the local subscribers (see {@link changes}). A native write
   *    alone therefore never reaches those listeners: the counter signal stays
   *    on its seed value and the UI shows "not set" no matter how many times
   *    the user taps Increment. We bridge the gap by firing the local
   *    listeners ourselves right after the native write.
   *
   * The background thread deliberately does NOT call #notifyLocalListeners:
   * there, changes() subscribes through native subscribeSessionStorage, and the
   * native layer already fans the change out to every LynxView (including this
   * one). Firing local listeners too would double-notify. There is no infinite
   * loop in either case — #notifyLocalListeners only invokes stored callbacks,
   * it never calls setItem back.
   */
  setItem<T = unknown>(key: string, value: T): void {
    if (this.#hasNativeSessionStorage()) {
      // Main thread requires values to be objects; wrap primitives.
      if (this.#isMainThread()) {
        const wrapped =
          typeof value === 'object' && value !== null
            ? value
            : { __data: value };
        (lynx as any).setSessionStorageItem(key, wrapped);
        // Native subscribe/unsubscribe don't exist on the main thread, so
        // bridge the write to the local subscribers that watch() relies on —
        // without this the watched signal never updates and the UI stays stale.
        this.#notifyLocalListeners(key, value);
        return;
      }
      // Background thread: native pub/sub notifies subscribers, so we don't.
      (lynx as any).setSessionStorageItem(key, value);
      return;
    }

    // In-memory fallback (web preview, tests, SSR): the local map is both the
    // store and the pub/sub layer, so write then notify.
    this.#store.set(key, value);
    this.#notifyLocalListeners(key, value);
  }

  /**
   * Reads a value from session storage. The native API is callback-based;
   * this wraps it in a Promise for ergonomic use with `async`/`await`.
   *
   * On the main thread, wrapped primitives are unwrapped here to match
   * the user's expectation that the value they stored is the value they get.
   */
  getItem<T = unknown>(key: string): Promise<T> {
    if (this.#hasNativeSessionStorage()) {
      // Main thread: synchronous, single-arg — see the class-level doc comment.
      if (this.#isMainThread()) {
        return Promise.resolve(
          this.#unwrap<T>((lynx as any).getSessionStorageItem(key)),
        );
      }

      return new Promise<T>((resolve) => {
        (lynx as any).getSessionStorageItem(key, (value: unknown) =>
          resolve(this.#unwrap<T>(value)),
        );
      });
    }

    return Promise.resolve(this.#store.get(key) as T);
  }

  /**
   * Emits the new value each time any LynxView sets `key` with `setItem()`.
   *
   * Every subscription to a key shares one subscription to Lynx's session
   * storage, made by the first. Once the last of them ends, it's ended too,
   * with what reached the subscriptions through it.
   *
   * It never errors, and completes when the app is destroyed. Subscribe with
   * `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   *
   * @usageNotes
   * ```typescript
   * constructor() {
   *   inject(LynxSessionStorage)
   *     .changes<number>('count')
   *     .pipe(takeUntilDestroyed())
   *     .subscribe((count) => console.log('count is now', count));
   * }
   * ```
   */
  changes<T = unknown>(key: string): Observable<T> {
    return new Observable<unknown>((subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      let changes = this.#keyChanges.get(key);
      if (!changes) {
        const subscribers = new Set<Subscriber<unknown>>();
        changes = {
          subscribers,
          // The listener walks the set it was made for, over a copy: a
          // subscriber can end itself, or another, as it hears the change,
          // such as with take(1).
          stop: this.#listen(key, (value) => {
            for (const each of Array.from(subscribers)) each.next(value);
          }),
        };
        this.#keyChanges.set(key, changes);
      }
      const { subscribers, stop } = changes;
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
        if (subscribers.size > 0) return;
        // A change already on its way finds this set empty, and a later
        // subscription makes a set and a listener of its own, so nothing
        // hears a change twice.
        this.#keyChanges.delete(key);
        stop();
      };
    }) as Observable<T>;
  }

  /**
   * Subscribes to changes for a session storage key. The callback fires
   * whenever any LynxView calls `setItem` with the same key.
   *
   * Returns the subscription needed for {@link unsubscribe}.
   *
   * @deprecated Subscribe to {@link changes} instead, and end the
   * subscription with `takeUntilDestroyed()` or `unsubscribe()`, as for any
   * `Observable`: this one isn't ended when the component that made it is
   * destroyed.
   */
  subscribe<T = unknown>(
    key: string,
    callback: (value: T) => void,
  ): SessionStorageSubscription {
    const listenerId = this.#nextId++;
    const subscription = this.changes<T>(key).subscribe(callback);
    this.#callbackSubscriptions.set(listenerId, { key, subscription });
    // Forgets it however it ends: here, or when the app is destroyed. One
    // that has already ended, made after that, runs this at once.
    subscription.add(() => this.#callbackSubscriptions.delete(listenerId));
    return { key, listenerId };
  }

  /**
   * Cancels a session storage subscription created by {@link subscribe}.
   *
   * @deprecated Use {@link changes}, whose subscription ends with
   * `unsubscribe()`.
   */
  unsubscribe(subscription: SessionStorageSubscription): void {
    const issued = this.#callbackSubscriptions.get(subscription.listenerId);
    if (issued?.key === subscription.key) issued.subscription.unsubscribe();
  }

  /**
   * Creates a reactive signal that tracks a session storage key.
   *
   * Seeds the signal with the current value via `getItem`, then subscribes
   * to future changes. The subscription is automatically cleaned up when the
   * calling component/service is destroyed.
   *
   * Must be called from an injection context (constructor, field initializer,
   * or `runInInjectionContext`) unless an explicit `injector` is provided.
   */
  watch<T = unknown>(
    key: string,
    options?: { injector?: Injector },
  ): ReturnType<typeof signal<T | undefined>> {
    const value = signal<T | undefined>(undefined);

    // Seed with current value. The read resolves a microtask or more after
    // it's made, so a change that arrives first is newer than the seed, which
    // then leaves it alone: a setItem() in the same tick would otherwise be
    // overwritten by the value it replaced.
    let changed = false;
    this.getItem<T>(key).then((v) => {
      if (!changed) value.set(v);
    });

    // Subscribe to future changes.
    const subscription = this.changes<T>(key).subscribe((v) => {
      changed = true;
      value.set(v);
    });

    // Auto-cleanup when the caller's injection context is destroyed.
    // The `inject(DestroyRef)` fallback fires only from a live injection
    // context, which the spec doesn't set up — every unit test passes an
    // explicit injector. Consumers exercise the fallback in real Angular
    // apps that call watch() from a component constructor.
    /* v8 ignore next 3 */ const destroyRef = options?.injector
      ? options.injector.get(DestroyRef)
      : inject(DestroyRef);
    destroyRef.onDestroy(() => subscription.unsubscribe());

    return value;
  }
}
