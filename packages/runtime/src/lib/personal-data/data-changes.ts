import {
  DestroyRef,
  effect,
  ErrorHandler,
  inject,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { LynxNativeModule } from '../native-module/native-module';
import { pageWindow } from '../share/share';

/**
 * The global event every module that reads the person's data sends when that
 * data changes (`DataWatches.swift` and `DataWatches.kt` in
 * `packages/native/templates`).
 */
const CHANGE_EVENT = 'angularLynxDataChange';

/** What the event says: which of a module's watches it's for. */
type DataChange = { readonly module?: unknown; readonly id?: unknown };

/**
 * The last id a watch was given. Every instance counts on from it: a module
 * knows a watch by its id alone, and a service that another injector provides
 * again calls the same module.
 */
let lastId = 0;

type ChangeListener = (change?: DataChange) => void;

type GlobalEventEmitter = {
  addListener(name: string, listener: ChangeListener): unknown;
  removeListener(name: string, listener: ChangeListener): unknown;
};

/**
 * Hears that the data a native module reads has changed in the app that
 * keeps it. The module's `watch` method takes an id and the options of
 * {@link watch}, and `unwatch` the id.
 *
 * The phone watches only while something is subscribed and the app may read
 * the data, so subscribing never asks the person, and a subscription from
 * before they allowed it starts to emit after. A host without the module never
 * emits: it has nothing that could change.
 *
 * Make one in a field of the service: it injects what it needs.
 */
export class DataChanges {
  readonly #module: string;
  readonly #modules = inject(LynxNativeModule);
  readonly #permitted: Signal<boolean>;
  /** The subscriptions, by the id the module knows each one's watch by. */
  readonly #subscribers = new Map<
    number,
    { readonly subscriber: Subscriber<void>; readonly options: object }
  >();
  /** The ids the module is watching for. */
  readonly #watching = new Set<number>();
  #destroyed = false;
  /** Takes the listener out again, once there's one. */
  #stopListening: (() => void) | undefined;
  /** The calls to the module, which reach it in the order they're made. */
  #calls: Promise<unknown> = Promise.resolve();

  /**
   * `permitted` is whether the app may read the data now.
   */
  constructor(module: string, permitted: Signal<boolean> = signal(true)) {
    this.#module = module;
    this.#permitted = permitted;
    effect(() => {
      permitted();
      untracked(() => {
        for (const id of this.#subscribers.keys()) this.#update(id);
      });
    });
    const errorHandler = inject(ErrorHandler);
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      completeSubscribers(
        new Set(
          Array.from(
            this.#subscribers.values(),
            ({ subscriber }) => subscriber,
          ),
        ),
        errorHandler,
      );
      this.#stopListening?.();
    });
  }

  /**
   * Emits after each change, once for several close together, and doesn't say
   * what changed. It never errors, and completes when the app is destroyed.
   */
  watch(options: object = {}): Observable<void> {
    return new Observable<void>((subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      const id = ++lastId;
      this.#subscribers.set(id, { subscriber, options });
      this.#update(id);
      return () => {
        this.#subscribers.delete(id);
        this.#update(id);
      };
    });
  }

  /**
   * Has the module watch for a subscription, or stop, as it should now.
   */
  #update(id: number): void {
    const subscription = this.#subscribers.get(id);
    // The web preview has no module to call.
    const watch =
      subscription !== undefined && !pageWindow() && untracked(this.#permitted);
    if (watch === this.#watching.has(id)) return;
    if (watch) {
      this.#watching.add(id);
      this.#listen();
      this.#call('watch', [id, subscription.options]);
    } else {
      this.#watching.delete(id);
      this.#call('unwatch', [id]);
    }
  }

  /**
   * Calls the module after the calls before, ignoring a host without it.
   */
  #call(method: 'watch' | 'unwatch', args: unknown[]): void {
    this.#calls = this.#calls
      .then(() =>
        callOnBackground('callModule', 'native', this.#module, method, args),
      )
      .catch(() => undefined);
  }

  /**
   * Listens for the modules' event, once. On the main thread, where Angular
   * runs, the emitter is a proxy whose calls go through the background
   * thread.
   */
  #listen(): void {
    if (this.#stopListening) return;
    const emitter =
      this.#modules.getJSModule<GlobalEventEmitter>('GlobalEventEmitter');
    // The relay to the background thread keeps every function it sends for
    // the page's lifetime, removed or not. So the listener holds the service
    // only until it's destroyed, and then holds nothing.
    const held: { changes?: DataChanges } = { changes: this };
    const listener: ChangeListener = (change) => {
      if (held.changes) held.changes.#receive(change);
    };
    this.#calls = this.#calls
      .then(() => emitter?.addListener(CHANGE_EVENT, listener))
      .catch(() => {
        // Without a background thread there are no global events to hear.
      });
    this.#stopListening = () => {
      held.changes = undefined;
      this.#calls = this.#calls
        .then(() => emitter?.removeListener(CHANGE_EVENT, listener))
        .catch(() => undefined);
    };
  }

  #receive(change: DataChange | undefined): void {
    if (change?.module !== this.#module) return;
    this.#subscribers.get(change.id as number)?.subscriber.next();
  }
}
