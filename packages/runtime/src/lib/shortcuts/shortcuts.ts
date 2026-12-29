import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  InjectionToken,
  type Injector,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';

/**
 * The native module and global event of the apps `ng build --platform` makes
 * (`ShortcutsModule.swift` and `ShortcutsModule.kt` in
 * `packages/native/templates`).
 */
const SHORTCUTS_MODULE = 'AngularLynxShortcuts';
const SHORTCUT_EVENT = 'angularLynxShortcut';

/** A shortcut the person ran, as {@link LynxShortcuts.runs} hands it over. */
export type LynxShortcut = {
  /** The shortcut's `id` in angular.json's `shortcuts`. */
  readonly id: string;
  /**
   * Its `route` there, if it has one. The router has already been told to
   * go to it.
   */
  readonly route?: string;
};

/**
 * What a handler registered with {@link LynxShortcuts.on} is called with.
 *
 * @deprecated Subscribe to {@link LynxShortcuts.runs} instead.
 */
export type LynxShortcutHandler = (shortcut: LynxShortcut) => void;

/**
 * What the shell's `take` calls back with. A tap on a widget with a `route`
 * while the app is open arrives here too, without an `id`: the router goes
 * there as it does for a shortcut, and there's nothing for a handler to hear.
 */
type TakeResult = {
  readonly shortcuts?: readonly (Omit<LynxShortcut, 'id'> & {
    readonly id?: string;
  })[];
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * Navigates to a shortcut's `route`. `provideRouter()` provides it, rather
 * than LynxShortcuts importing the router itself, so an app without routes
 * doesn't get the whole router in its bundle for it. Without
 * `provideRouter()` there's no router to navigate, and the token is missing.
 */
export const SHORTCUT_NAVIGATE = new InjectionToken<(route: string) => unknown>(
  'shortcut-navigate',
);

/**
 * The DestroyRef of whatever is being constructed, or null outside an
 * injection context. Angular has no public check for one, and `inject()`
 * throws outside it.
 */
const currentDestroyRef = (): DestroyRef | null => {
  try {
    return inject(DestroyRef);
  } catch {
    return null;
  }
};

/**
 * Hears the app's shortcuts: the things angular.json's `shortcuts` says the
 * app does, which the person runs from outside it.
 *
 * - **iOS:** by asking Siri with one of the shortcut's phrases, from
 *   Spotlight, or from the Shortcuts app, where it can go on the Action
 *   button or in an automation. iOS 16 and later.
 * - **Android:** from the menu a long press on the app's icon opens.
 *
 * Either way the phone brings the app to the front, starting it if it has
 * to, and then the shortcut arrives here. A shortcut with a `route` makes
 * the router navigate there, which needs no code. For anything else, such as
 * reloading what's on screen, subscribe to {@link runs}.
 *
 * Only the apps `ng build --platform` and `ng serve --platform` make have
 * shortcuts. In Lynx Explorer and on the web, no shortcut ever arrives.
 *
 * @usageNotes
 * ```json
 * "shortcuts": [
 *   { "id": "refresh", "title": "Refresh", "phrases": ["Refresh {appName}"] },
 *   { "id": "photos", "title": "Show photos", "route": "/photos" }
 * ]
 * ```
 *
 * ```typescript
 * import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
 *
 * export class Feed {
 *   readonly posts = resource({ loader: loadPosts });
 *
 *   constructor() {
 *     inject(LynxShortcuts)
 *       .runs('refresh')
 *       .pipe(takeUntilDestroyed())
 *       .subscribe(() => this.posts.reload());
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxShortcuts {
  readonly #handlers = new Map<string, Set<LynxShortcutHandler>>();
  /** The shortcuts that ran before anything handled their ID, by ID. */
  readonly #unhandled = new Map<string, LynxShortcut[]>();
  readonly #navigate = inject(SHORTCUT_NAVIGATE, { optional: true });
  readonly #errorHandler = inject(ErrorHandler);
  /** The subscriptions to {@link runs}, which complete with the app. */
  readonly #subscribers = new Set<Subscriber<LynxShortcut>>();
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app, or a host starts the app again
   * in the same LynxView. A take after that would hand the shell's shortcuts
   * to this service, whose handlers are gone, rather than leave them for the
   * next app's.
   */
  #destroyed = false;

  constructor() {
    // The shell keeps each shortcut until it's taken, and sends the event
    // when one arrives. Listening before the first take means none is
    // missed: one that arrives in between is taken by whichever call comes
    // next, and one from before the app started, such as the shortcut that
    // launched it, by the first.
    //
    // On the main thread, where Angular runs, the emitter is a proxy whose
    // calls go through the background thread and return promises.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#take();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(SHORTCUT_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#take());
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      // Taken off too, so the emitter, and the relay that keeps the listener
      // for it, let go of this service. The same function reaches the one
      // that was added. An event sent before it's gone finds the service
      // destroyed, and takes nothing.
      void added
        .then(() => emitter?.removeListener(SHORTCUT_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
      completeSubscribers(this.#subscribers, this.#errorHandler);
    });
  }

  /**
   * The runs of the shortcut `id`: it emits each time the person runs it.
   * For one with a `route`, the router has been told to go there first.
   *
   * A shortcut that ran before anything subscribed for its ID waits for the
   * first subscriber, which gets it once the code subscribing has finished.
   * That's how the shortcut that started the app reaches a component created
   * later, such as the screen its `route` leads to.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   *
   * @param id - The shortcut's `id` in angular.json's `shortcuts`.
   */
  runs(id: string): Observable<LynxShortcut> {
    return new Observable<LynxShortcut>((subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      this.#subscribers.add(subscriber);
      // A function of its own for each subscription, so the same observer
      // subscribed twice hears each run twice, until both end.
      const remove = this.#add(id, (shortcut) => subscriber.next(shortcut));
      return () => {
        this.#subscribers.delete(subscriber);
        remove();
      };
    });
  }

  /**
   * Calls `handler` each time the person runs the shortcut `id`.
   *
   * A shortcut that ran before anything handled its ID waits for the first
   * handler registered for it, which is called once the code registering it
   * has finished. That's how the shortcut that started the app reaches a
   * component created later, such as the screen its `route` leads to.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed; pass an `injector`
   * to tie it to another one. The function it returns removes it sooner.
   *
   * @param id - The shortcut's `id` in angular.json's `shortcuts`.
   * @param handler - Called with the shortcut each time it runs.
   * @returns A function that removes the handler.
   * @deprecated Subscribe to {@link runs} instead, and end the subscription
   * with `takeUntilDestroyed()`, as for any `Observable`.
   */
  on(
    id: string,
    handler: LynxShortcutHandler,
    options?: { readonly injector?: Injector },
  ): () => void {
    const drop = this.#add(id, handler);
    const unregister = (
      options?.injector?.get(DestroyRef) ?? currentDestroyRef()
    )?.onDestroy(drop);
    /**
     * Removed by hand, the handler also leaves the DestroyRef, which would
     * otherwise keep it, and what it holds, until a long-lived injector
     * goes. Angular's unregister ignores a callback that's already gone, so
     * removing twice is harmless.
     */
    return () => {
      unregister?.();
      drop();
    };
  }

  /**
   * Adds `handler` for the shortcut `id`, and hands it what ran for that ID
   * before anything handled it. Returns a function that removes it.
   */
  #add(id: string, handler: LynxShortcutHandler): () => void {
    let handlers = this.#handlers.get(id);
    if (!handlers) {
      handlers = new Set();
      this.#handlers.set(id, handlers);
    }
    handlers.add(handler);

    if (this.#unhandled.has(id)) {
      // After the caller has finished: a constructor that registers its
      // handler first hasn't yet set the fields the handler reads.
      queueMicrotask(() => this.#replay(id));
    }
    return () => {
      handlers.delete(handler);
    };
  }

  /**
   * Hands the shortcuts that ran before anything handled `id` to the first
   * handler still there, one at a time. A handler that goes after one, as a
   * subscription with `take(1)` does, leaves the rest for whichever comes
   * next: the one `repeat()` makes, or a later subscriber.
   */
  #replay(id: string): void {
    const unhandled = this.#unhandled.get(id);
    const handlers = this.#handlers.get(id);
    while (unhandled?.length) {
      const first = handlers?.values().next().value;
      if (!first) return;
      const shortcut = unhandled.shift()!;
      if (unhandled.length === 0) this.#unhandled.delete(id);
      this.#call(first, shortcut);
    }
  }

  /**
   * Asks the shell for the shortcuts that ran since the last time.
   */
  async #take(): Promise<void> {
    if (this.#destroyed || isHeadless()) return;
    let result: TakeResult | undefined;
    try {
      // The module answers through a callback on the background thread,
      // where `NativeModules` lives (see callNativeModuleAsync in
      // background-call.ts).
      result = (await callOnBackground(
        'callNativeModuleAsync',
        SHORTCUTS_MODULE,
        'take',
        [],
      )) as TakeResult | undefined;
    } catch {
      // A host without the module, such as Lynx Explorer or the web, has no
      // shortcuts.
      return;
    }
    for (const { id, route } of result?.shortcuts ?? []) {
      if (route !== undefined) this.#goTo(route);
      if (id !== undefined) {
        this.#run({ id, ...(route !== undefined && { route }) });
      }
    }
  }

  #goTo(route: string): void {
    try {
      this.#navigate?.(route);
    } catch (error) {
      this.#errorHandler.handleError(error);
    }
  }

  #run(shortcut: LynxShortcut): void {
    // What waited for a handler goes first, if one has come since, so the
    // newest is last.
    this.#replay(shortcut.id);
    const handlers = this.#handlers.get(shortcut.id);
    if (!handlers?.size) {
      const unhandled = this.#unhandled.get(shortcut.id) ?? [];
      unhandled.push(shortcut);
      this.#unhandled.set(shortcut.id, unhandled);
      return;
    }
    // The handlers as the shortcut arrives: a live Set would also visit one
    // added while another is called, such as the subscription `repeat()`
    // makes as `take(1)` ends one, which would then get the same run, again
    // and again. One removed before its turn is skipped.
    for (const handler of Array.from(handlers)) {
      if (handlers.has(handler)) this.#call(handler, shortcut);
    }
  }

  /**
   * One handler's error mustn't keep the shortcut from the others.
   */
  #call(handler: LynxShortcutHandler, shortcut: LynxShortcut): void {
    try {
      handler(shortcut);
    } catch (error) {
      this.#errorHandler.handleError(error);
    }
  }
}
