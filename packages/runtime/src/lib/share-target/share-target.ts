import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  type Injector,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import { base64ToBytes } from '../network/base64';
import { installBlob } from '../network/index';

/**
 * The native module and global event of the apps `ng build --platform`
 * makes with angular.json's `shareTarget` (`ShareTargetModule.swift` and
 * `ShareTargetModule.kt` in `packages/native/templates`).
 */
const SHARE_TARGET_MODULE = 'AngularLynxShareTarget';
const SHARE_EVENT = 'angularLynxShare';

/**
 * A file shared to the app: its bytes, with its name and type, the shape
 * `LynxFilePicker` picks a file as. It's a `ShareFile`, so it can be
 * shared on with `LynxShare` as it is.
 */
export type ReceivedShareFile = {
  readonly blob: Blob;
  /** The name the sharing app gave it, such as `IMG_0042.jpg`. */
  readonly name: string;
  /** Its MIME type, such as `image/jpeg`. */
  readonly type: string;
  /** Its size in bytes. */
  readonly size: number;
};

/**
 * What the person shared to the app from another app's share sheet. It's a
 * `ShareData`, the shape `LynxShare` shares, with what the sharing app
 * gave of it:
 *
 * - `text`, for shared text, such as a selection or a note.
 * - `url`, for a shared link, such as a page from the browser. On Android a
 *   link comes as text: a share whose text is one link has it here instead.
 * - `title`: the share's subject, such as the page's title, where the
 *   sharing app gives one.
 * - `files`, such as photos, each of a type `shareTarget.mimeTypes` lists.
 */
export type ReceivedShare = {
  readonly files: readonly ReceivedShareFile[];
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
};

/**
 * What a handler registered with {@link LynxShareTarget.onShare} is called
 * with. It may be async, such as one that saves the share: a rejection goes
 * to Angular's `ErrorHandler`, as a throw does.
 *
 * @deprecated Subscribe to {@link LynxShareTarget.shares} instead.
 */
export type ShareTargetHandler = (
  share: ReceivedShare,
) => void | Promise<unknown>;

/** What the shells' `take` calls back with. */
type TakeResult = {
  /** True when the shell has shares left for another take. */
  readonly more?: unknown;
  readonly shares?: readonly {
    readonly title?: unknown;
    readonly text?: unknown;
    readonly url?: unknown;
    readonly files?: readonly {
      readonly base64?: unknown;
      readonly name?: unknown;
      readonly type?: unknown;
    }[];
  }[];
};

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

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
 * Receives what the person shares to the app from another app's share
 * sheet: text, a link or files, such as photos. `LynxShare` is the other
 * direction, sending from the app.
 *
 * angular.json's `shareTarget` puts the app in the share sheets, for the
 * MIME types it lists:
 *
 * - **iOS:** a Share Extension, which iOS runs when the person picks the
 *   app. It can't run the Angular app, so it copies the share to an App
 *   Group the app shares with it, opens the app, and closes; the share then
 *   arrives here. App Groups need a team in the paid Apple Developer
 *   Program.
 * - **Android:** `ACTION_SEND` and `ACTION_SEND_MULTIPLE` intent filters,
 *   which open the app with the share.
 *
 * Either way a share may start the app: it waits for the first subscriber,
 * so subscribe from a service or component that's created as the app
 * starts. All of a share's files together are at most 20 MiB: one that
 * doesn't fit is left out. On Android, so is one that isn't shared by another
 * app's `content:` address, as the app's own files aren't.
 *
 * Only the apps `ng build --platform` and `ng serve --platform` make with
 * `shareTarget` receive shares. In Lynx Explorer, on the web and in an app
 * without it, none ever arrives. Under the testing library, `receiveShare()`
 * shares to the app.
 *
 * @usageNotes
 * ```json
 * "shareTarget": { "mimeTypes": ["text/plain", "text/uri-list", "image/*"] }
 * ```
 *
 * ```typescript
 * import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
 *
 * export class Inbox {
 *   readonly #notes = inject(Notes);
 *
 *   constructor() {
 *     inject(LynxShareTarget)
 *       .shares.pipe(takeUntilDestroyed())
 *       .subscribe(({ text, url, files }) => {
 *         this.#notes.add({ text: [text, url].filter(Boolean).join('\n'), files });
 *       });
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxShareTarget {
  readonly #handlers = new Set<ShareTargetHandler>();
  /** The shares that arrived before any handler was registered. */
  readonly #unhandled: ReceivedShare[] = [];
  readonly #errorHandler = inject(ErrorHandler);
  /** The subscriptions to {@link shares}, which complete with the app. */
  readonly #subscribers = new Set<Subscriber<ReceivedShare>>();
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app. It keeps the global event's
   * listener, which an event sent before the listener is taken off still
   * reaches, from taking shares from the shell that the new app's service
   * should get.
   */
  #destroyed = false;
  /**
   * Set when shares wait in the shell for the first handler: a share is
   * already waiting here for one, and the shell has more, or has sent an
   * event since. The first handler resumes the take. Until then, nothing
   * more is read into memory: one page waits here, the rest in the shell.
   */
  #more = false;
  /** A take is under way: another waits for it rather than overlapping. */
  #taking = false;
  /** Something asked for a take while one was under way. */
  #again = false;

  /**
   * What the person shares to the app, each time they pick it in another
   * app's share sheet. Each share goes to every subscriber there is when it
   * arrives.
   *
   * The service takes the shares waiting in the shell a moment after it's
   * created, so subscribers that subscribe as it starts, such as in the same
   * constructor, all get the share that started the app. A share that
   * arrives while nothing is subscribed waits for the first subscriber, and
   * goes to that one alone, once the code subscribing has finished. A share
   * that arrives while those are read is an exception: the shell doesn't
   * mark where they end, so the rest of them go to every subscriber too.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   */
  readonly shares: Observable<ReceivedShare> = new Observable<ReceivedShare>(
    (subscriber) => {
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      this.#subscribers.add(subscriber);
      // A function of its own for each subscription, so the same observer
      // subscribed twice hears each share twice, until both end.
      const remove = this.#add((share) => subscriber.next(share));
      return () => {
        this.#subscribers.delete(subscriber);
        remove();
      };
    },
  );

  constructor() {
    // The shell keeps each share until it's taken, and sends the event when
    // one arrives. Listening before the first take means none is missed:
    // one that arrives in between is taken by whichever call comes next, and
    // one from before the app started, such as the share that launched it,
    // by the first.
    //
    // On the main thread, where Angular runs, the emitter is a proxy whose
    // calls go through the background thread and return promises.
    const emitter =
      inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
        'GlobalEventEmitter',
      );
    const listener = () => void this.#take();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(SHARE_EVENT, listener),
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
      // that was added.
      void added
        .then(() => emitter?.removeListener(SHARE_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
      completeSubscribers(this.#subscribers, this.#errorHandler);
    });
  }

  /**
   * Calls `handler` with each share the person sends the app. Each share
   * goes to every handler registered when it arrives.
   *
   * The service takes the shares waiting in the shell a moment after it's
   * created, so handlers registered as it starts, such as in the same
   * constructor, all get the share that started the app. A share that
   * arrives while no handler is registered waits for the first one, and
   * goes to that one alone, once the code registering it has finished. A
   * share that arrives while those are read is an exception: the shell
   * doesn't mark where they end, so the rest of them go to every handler
   * too.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed; pass an `injector`
   * to tie it to another one. The function it returns removes it sooner.
   *
   * @param handler - Called with each share.
   * @returns A function that removes the handler.
   * @deprecated Subscribe to {@link shares} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  onShare(
    handler: ShareTargetHandler,
    options?: { readonly injector?: Injector },
  ): () => void {
    const drop = this.#add(handler);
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
   * Adds `handler` for the shares that arrive, and hands it the ones that
   * waited for a handler. Returns a function that removes it.
   */
  #add(handler: ShareTargetHandler): () => void {
    const handlers = this.#handlers;
    handlers.add(handler);

    if (this.#more) {
      this.#more = false;
      // After the waiting shares below have gone to this handler. The rest
      // of the backlog arrived while no handler was registered too, so it
      // goes to this one alone, as those do.
      queueMicrotask(() => void this.#take(handler));
    }
    if (this.#unhandled.length > 0) {
      // After the caller has finished: a constructor that registers its
      // handler first hasn't yet set the fields the handler reads.
      queueMicrotask(() => this.#replay());
    }
    return () => {
      handlers.delete(handler);
    };
  }

  /**
   * Hands the shares that arrived before any handler to the first handler
   * still there, one at a time. A handler that goes after one, as a
   * subscription with `take(1)` does, leaves the rest for whichever comes
   * next: the one `repeat()` makes, or a later subscriber.
   */
  #replay(): void {
    while (this.#unhandled.length > 0) {
      const first = this.#handlers.values().next().value;
      if (!first) return;
      this.#call(first, this.#unhandled.shift()!);
    }
  }

  /**
   * Asks the shell for the shares that arrived since the last time.
   */
  async #take(only?: ShareTargetHandler): Promise<void> {
    if (this.#destroyed) return;
    // With no handler, the first take brings what's waiting, such as the
    // share that started the app. Once something waits here, or the shell
    // has said there's more, the rest stays in the shell until a handler is
    // registered, which resumes the take: an event before then, such as
    // each share that arrives one at a time, would only read more into
    // memory.
    if (
      this.#handlers.size === 0 &&
      (this.#more || this.#unhandled.length > 0)
    ) {
      this.#more = true;
      return;
    }
    // One take at a time: an event while one is under way, before it has
    // answered, takes once it has, rather than a second take reading
    // alongside it.
    if (this.#taking) {
      this.#again = true;
      return;
    }
    this.#taking = true;
    let more: boolean;
    try {
      more = await this.#takeOnce(only);
    } finally {
      this.#taking = false;
    }
    if (more || this.#again) {
      // A backlog that waited for the first handler goes to it alone (see
      // #add()), but an event during the take may be a new share, which
      // goes to every handler, and the shell doesn't mark where the backlog
      // ends. So once an event has come in, the rest goes to everyone.
      const owner = this.#again ? undefined : only;
      this.#again = false;
      await this.#take(owner);
    }
  }

  /**
   * One take from the shell, delivered. Returns whether the shell said it
   * has more.
   */
  async #takeOnce(only?: ShareTargetHandler): Promise<boolean> {
    if (isHeadless()) return false;
    let result: TakeResult | undefined;
    try {
      // The module answers through a callback on the background thread,
      // where `NativeModules` lives (see callNativeModuleAsync in
      // background-call.ts).
      result = (await callOnBackground(
        'callNativeModuleAsync',
        SHARE_TARGET_MODULE,
        'take',
        [],
      )) as TakeResult | undefined;
    } catch {
      // A host without the module, such as Lynx Explorer, the web, or an
      // app without `shareTarget`, receives no shares.
      return false;
    }
    const shares = Array.isArray(result?.shares) ? result.shares : [];
    // An empty answer ends a drain even if it says there's more.
    if (shares.length === 0) return false;
    // Not every app's main thread has a Blob (network/enable.ts), and an app
    // that receives files needn't name it, so this brings it. It's only
    // installed where it's missing.
    installBlob(globalThis as unknown as Record<string, unknown>);
    // An event while the shell answered may be a share in this very page:
    // then the page goes to every handler too (see #take()).
    const owner = this.#again ? undefined : only;
    for (const share of shares) {
      this.#deliver(toShare(share), owner);
    }
    // The iOS shell hands back a backlog a part at a time, so the app never
    // holds all of a large backlog's files at once. #take() asks for the
    // next part, or, with no handler, leaves it in the shell.
    return result?.more === true;
  }

  /**
   * Hands `share` to every handler or, while a take pages a backlog that
   * waited for `only`, to one.
   */
  #deliver(share: ReceivedShare, only?: ShareTargetHandler): void {
    // What waited for a handler goes first, if one has come since, so the
    // newest is last.
    this.#replay();
    if (only) {
      // The backlog arrived while no handler was registered, so it goes to
      // one, as the shares that waited here do: the handler the take
      // resumed for, the first there is, or once that one has gone, as a
      // subscription with `take(1)` does after one, the first still there.
      const first = this.#handlers.values().next().value;
      if (first) this.#call(first, share);
      else this.#unhandled.push(share);
      return;
    }
    if (this.#handlers.size === 0) {
      this.#unhandled.push(share);
      return;
    }
    // The handlers as the share arrives: a live Set would also visit one
    // added while another is called, such as the subscription `repeat()`
    // makes as `take(1)` ends one, which would then get the same share,
    // again and again. One removed before its turn is skipped.
    for (const handler of Array.from(this.#handlers)) {
      if (this.#handlers.has(handler)) this.#call(handler, share);
    }
  }

  /**
   * One handler's error mustn't keep the share from the others.
   */
  #call(handler: ShareTargetHandler, share: ReceivedShare): void {
    try {
      const result = handler(share);
      // Not awaited: the other handlers get the share at once.
      if (result instanceof Promise) {
        result.catch((error: unknown) => this.#errorHandler.handleError(error));
      }
    } catch (error) {
      this.#errorHandler.handleError(error);
    }
  }
}

/**
 * A share as the shells send it, with its files' base64 turned into Blobs.
 * Anything of the wrong type is left out rather than handed to the app.
 */
const toShare = (
  share: NonNullable<TakeResult['shares']>[number],
): ReceivedShare => {
  const files = (Array.isArray(share?.files) ? share.files : []).flatMap(
    (file): ReceivedShareFile[] => {
      if (typeof file?.base64 !== 'string' || typeof file.name !== 'string') {
        return [];
      }
      const type =
        typeof file.type === 'string' && file.type !== ''
          ? file.type
          : 'application/octet-stream';
      const blob = new Blob([base64ToBytes(file.base64)], { type });
      return [{ blob, name: file.name, type, size: blob.size }];
    },
  );
  return {
    files,
    ...(typeof share?.title === 'string' && { title: share.title }),
    ...(typeof share?.text === 'string' && { text: share.text }),
    ...(typeof share?.url === 'string' && { url: share.url }),
  };
};
