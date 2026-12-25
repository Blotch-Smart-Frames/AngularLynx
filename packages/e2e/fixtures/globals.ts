import {
  Component,
  DestroyRef,
  DOCUMENT,
  ErrorHandler,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxMainThreadEvent,
  LynxNativeModule,
  LynxShare,
  mainThreadFn,
} from '@blotch/angular-lynx';
import { of } from 'rxjs';

/**
 * The link "Share" sends, which share-target.yaml expects the counter's
 * "Shared" line to show once the app has received it.
 */
const SHARE_URL = 'https://example.com/e2e-share';

/** The error the page's RxJS subscriber throws, which nothing catches. */
const UNCAUGHT_MESSAGE = 'E2E error thrown in a subscriber';

/** What an `async` function rejects with, as text and as an Error. */
const REJECTED_TEXT = 'E2E text an async function rejects with';
const REJECTED_MESSAGE = 'E2E error an async function rejects with';

/** The errors that escape Lynx's calls into the app, one for each kind. */
const SCRIPT_MESSAGE = 'E2E error a main-thread script throws';
const ROW_MESSAGE = 'E2E error a list row throws';
const LISTENER_MESSAGE = 'E2E error a background listener throws';

/**
 * Throws out of Lynx's call into the app: Angular's listener wrapper, which
 * would catch it, isn't around a main-thread script.
 */
const throwError = mainThreadFn(() => {
  throw new Error(SCRIPT_MESSAGE);
});

/**
 * A row that can't be built. Lynx's list asks for it, so what it throws
 * leaves the list's callback rather than Angular's change detection.
 */
@Component({ selector: 'app-broken-row', template: '' })
export class BrokenRow {
  constructor() {
    throw new Error(ROW_MESSAGE);
  }
}

type Emitter = {
  addListener(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
  emit(event: string, args: unknown[]): void;
};

/**
 * The web platform's globals to look for on the main thread: the ones
 * `@blotch/angular-lynx/main-thread-globals.d.ts` declares, the stand-ins
 * for the browser it leaves out on purpose, and ones a library might reach
 * for that Lynx doesn't have. Each check spells its global's name, as shared
 * code would, since the build adds some globals (`fetch`, `Blob`, the
 * canvas's classes) only to an app whose code names them.
 *
 * src/native/main-thread-globals.test.ts holds each check to its own name,
 * and this list to every global the declaration file and the harness's
 * stand-ins name.
 */
const CHECKS: Readonly<Record<string, () => string>> = {
  // main-thread-globals.d.ts.
  console: () => typeof console,
  setTimeout: () => typeof setTimeout,
  setInterval: () => typeof setInterval,
  clearTimeout: () => typeof clearTimeout,
  clearInterval: () => typeof clearInterval,
  requestAnimationFrame: () => typeof requestAnimationFrame,
  cancelAnimationFrame: () => typeof cancelAnimationFrame,
  requestIdleCallback: () => typeof requestIdleCallback,
  cancelIdleCallback: () => typeof cancelIdleCallback,
  queueMicrotask: () => typeof queueMicrotask,
  performance: () => typeof performance,
  AbortSignal: () => typeof AbortSignal,
  AbortController: () => typeof AbortController,
  URL: () => typeof URL,
  URLSearchParams: () => typeof URLSearchParams,
  atob: () => typeof atob,
  btoa: () => typeof btoa,
  DOMException: () => typeof DOMException,
  TextEncoder: () => typeof TextEncoder,
  TextDecoder: () => typeof TextDecoder,
  crypto: () => typeof crypto,
  Blob: () => typeof Blob,
  ReadableStream: () => typeof ReadableStream,
  Headers: () => typeof Headers,
  Request: () => typeof Request,
  Response: () => typeof Response,
  fetch: () => typeof fetch,
  Event: () => typeof Event,
  CustomEvent: () => typeof CustomEvent,
  ErrorEvent: () => typeof ErrorEvent,
  EventTarget: () => typeof EventTarget,
  EventSource: () => typeof EventSource,
  structuredClone: () => typeof structuredClone,
  WebSocket: () => typeof WebSocket,
  // The stand-ins.
  window: () => typeof window,
  self: () => typeof self,
  document: () => typeof document,
  navigator: () => typeof navigator,
  location: () => typeof location,
  history: () => typeof history,
  addEventListener: () => typeof addEventListener,
  removeEventListener: () => typeof removeEventListener,
  dispatchEvent: () => typeof dispatchEvent,
  innerWidth: () => typeof innerWidth,
  innerHeight: () => typeof innerHeight,
  devicePixelRatio: () => typeof devicePixelRatio,
  getComputedStyle: () => typeof getComputedStyle,
  ResizeObserver: () => typeof ResizeObserver,
  IntersectionObserver: () => typeof IntersectionObserver,
  XMLHttpRequest: () => typeof XMLHttpRequest,
  Image: () => typeof Image,
  ImageData: () => typeof ImageData,
  createImageBitmap: () => typeof createImageBitmap,
  OffscreenCanvas: () => typeof OffscreenCanvas,
  // Missing on Lynx's main thread.
  FormData: () => typeof FormData,
  File: () => typeof File,
  FileReader: () => typeof FileReader,
  WritableStream: () => typeof WritableStream,
  localStorage: () => typeof localStorage,
  sessionStorage: () => typeof sessionStorage,
  indexedDB: () => typeof indexedDB,
  MessageChannel: () => typeof MessageChannel,
  BroadcastChannel: () => typeof BroadcastChannel,
  Worker: () => typeof Worker,
  matchMedia: () => typeof matchMedia,
};

/**
 * The globals the main thread has, which native/globals.yaml compares with
 * what main-thread-globals.d.ts declares and the stand-ins the harness
 * allows (src/native/main-thread-globals.ts). It runs `typeof` on each
 * global in CHECKS when the page opens, and lists those that aren't
 * `undefined`, sorted, on the "Globals" line.
 *
 * A page of its own, opened from the counter page's "Open globals", like
 * the contacts page: the list is long. "Open list", above it, opens
 * recycled-list.ts, which has no room on the counter page.
 *
 * "Share", beside it, opens the system's share sheet with LynxShare for a
 * link, which share-target.yaml sends to the app itself (issue #986): on iOS
 * through its Share Extension, which leaves the share in the App Group and
 * opens the app, and on Android through its activity's intent filter. The
 * counter's "Shared" line then shows what LynxShareTarget.shares emitted.
 * Here because the counter page has no room for another button, and this
 * page is one tap from it.
 *
 * The small scroll view beside them holds two sticky elements, each followed
 * by a row in the same parent (issue #1291): "Sticky A" after one made
 * sticky by the component's stylesheet, which the build plugin gives a
 * z-index, and "Sticky B" after one made sticky inline, which the runtime
 * gives one. Without the z-index, Android dropped every view after a sticky
 * element in its parent, so neither row drew. It's no taller than the
 * buttons, so the page gets no taller on CI's 320x640 emulator.
 *
 * The "Uncaught" line says whether an error an RxJS subscriber throws reached
 * the app's ErrorHandler (issue #1319). RxJS throws it again from
 * `setTimeout(handler, undefined)`. Lynx's main-thread setTimeout threw for
 * that delay, from inside the subscribe() in this constructor, so the page
 * failed to open; and once a timer's error is thrown, Lynx reports it
 * natively and fires no `error` event, so Angular's
 * provideBrowserGlobalErrorListeners(), which `ng add` keeps in the app's
 * config, heard nothing. The runtime's timers now take the delay and report
 * their errors to the window. The page takes that one error from
 * ErrorHandler before LynxErrorHandler would report it to Lynx, so a run that
 * passes logs no error.
 *
 * It also lists the rejections of `async` functions that reached ErrorHandler
 * with nothing handling them (issue #1326), which the runtime hears of only
 * from what PrimJS and Lynx core do on the way to Lynx's own report
 * (unhandled-rejections.ts in the runtime), so an upgrade of Lynx can break
 * it. The text rejects as the page opens. Lynx doesn't report that one: text
 * has no stack. It does report an Error, and in Lynx Explorer its error
 * screen then covers the page, so the Error rejects when the line is tapped,
 * which the flow does in the app's own build alone.
 *
 * The same tap has an `Error` escape three kinds of Lynx's calls into the app
 * (issue #1697): a main-thread script's, a list's callback asking for a row,
 * and one that brings an event from the background thread. Lynx reports those
 * itself too, making text of each as it does of a rejection's reason, and the
 * runtime tells them apart by what Lynx reads next. So the line lists an error
 * only once ErrorHandler has it and the window heard the right event for it,
 * and names the event if it's the other one.
 */
@Component({
  selector: 'app-globals',
  imports: [LYNX_ELEMENTS, LynxMainThreadEvent, RouterLink, BrokenRow],
  styles: `
    .pin {
      position: sticky;
      top: 0;
    }
  `,
  template: `
    <view style="display: flex; flex-direction: row; margin-top: 16px;">
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Open list"
        accessibility-traits="button"
        style="padding: 12px; background-color: #e0e0e0;"
        routerLink="/recycled-list"
      >
        <text>Open list</text>
      </view>
      <view
        [flatten]="false"
        [accessibility-element]="true"
        accessibility-label="Share"
        accessibility-traits="button"
        style="margin-left: 8px; padding: 12px; background-color: #e0e0e0;"
        (bindtap)="share()"
      >
        <text>Share</text>
      </view>
      <scroll-view
        scroll-orientation="vertical"
        style="margin-left: 8px; height: 40px;"
      >
        <view style="display: flex; flex-direction: row;">
          <view style="display: flex; flex-direction: column;">
            <view [flatten]="false" class="pin"><text>A</text></view>
            @for (row of stickyRows; track row) {
              <text flatten="false">Sticky A</text>
            }
          </view>
          <view
            style="display: flex; flex-direction: column; margin-left: 8px;"
          >
            <view [flatten]="false" style="position: sticky; top: 0;">
              <text>B</text>
            </view>
            @for (row of stickyRows; track row) {
              <text flatten="false">Sticky B</text>
            }
          </view>
        </view>
      </scroll-view>
    </view>
    <text
      flatten="false"
      style="margin-top: 8px;"
      [mainThreadBindtap]="throwError"
      (bindtap)="fail()"
      >Uncaught: {{ uncaught().join(', ') || 'not reported' }}</text
    >
    @if (showsBrokenRow()) {
      <list
        recycle
        list-type="single"
        style="position: absolute; top: 0; right: 0; width: 20px; height: 20px;"
      >
        @for (row of brokenRows; track row) {
          <list-item><app-broken-row /></list-item>
        }
      </list>
    }
    <text flatten="false" style="margin-top: 8px;">Globals: {{ present }}</text>
  `,
})
export class GlobalsRoute {
  readonly #share = inject(LynxShare);
  /** One row after each sticky element, made as an app's list is. */
  protected readonly stickyRows = [1];
  protected readonly throwError = throwError;
  protected readonly brokenRows = [1];
  protected readonly showsBrokenRow = signal(false);
  readonly #emitter =
    inject(LynxNativeModule).getJSModule<Emitter>('GlobalEventEmitter');
  /** What reached ErrorHandler through the window. */
  protected readonly uncaught = signal<readonly string[]>([]);
  readonly present = Object.entries(CHECKS)
    .filter(([, check]) => check() !== 'undefined')
    .map(([name]) => name)
    .sort()
    .join(' ');

  constructor() {
    // Takes the page's own errors from the app's ErrorHandler, and hands every
    // other error on as before.
    const handler = inject(ErrorHandler);
    const handleError = handler.handleError;
    inject(DestroyRef).onDestroy(() => {
      handler.handleError = handleError;
    });
    const expected = new Map<unknown, [name: string, event: string]>([
      [UNCAUGHT_MESSAGE, ['subscriber', 'error']],
      [REJECTED_TEXT, ['rejected text', 'unhandledrejection']],
      [REJECTED_MESSAGE, ['rejected error', 'unhandledrejection']],
      [SCRIPT_MESSAGE, ['script', 'error']],
      [ROW_MESSAGE, ['list row', 'error']],
      [LISTENER_MESSAGE, ['background listener', 'error']],
    ]);
    const find = (error: unknown) =>
      expected.get(error instanceof Error ? error.message : error);
    const taken = new Set<unknown>();
    handler.handleError = (error: unknown) => {
      if (find(error)) taken.add(error);
      else handleError.call(handler, error);
    };
    /**
     * Runs after Angular's listener, which hands the error to ErrorHandler.
     */
    const hear = (event: Event) => {
      const { type } = event;
      const error =
        type === 'error'
          ? (event as ErrorEvent).error
          : (event as PromiseRejectionEvent).reason;
      const [name, wanted] = find(error) ?? [];
      if (!name || !taken.has(error)) return;
      const line = type === wanted ? name : `${name} as ${type}`;
      // Once each, as a list may ask for its row again. Sorted, as they come
      // in any order.
      this.uncaught.update((lines) => [...new Set([...lines, line])].sort());
    };
    const view = inject(DOCUMENT).defaultView;
    for (const type of ['error', 'unhandledrejection']) {
      view?.addEventListener(type, hear);
      inject(DestroyRef).onDestroy(() => view?.removeEventListener(type, hear));
    }
    const throwInListener = () => {
      throw new Error(LISTENER_MESSAGE);
    };
    this.#emitter?.addListener('angularLynxE2eThrow', throwInListener);
    // The emitter is the app's, so it would keep one for each visit.
    inject(DestroyRef).onDestroy(() =>
      this.#emitter?.removeListener('angularLynxE2eThrow', throwInListener),
    );
    of(1).subscribe(() => {
      throw new Error(UNCAUGHT_MESSAGE);
    });
    void (async () => {
      await Promise.resolve();
      // oxlint-disable-next-line no-throw-literal -- text is what's tested
      throw REJECTED_TEXT;
    })();
  }

  /**
   * Has everything fail that Lynx reports itself, but the script, which the
   * tap runs without Angular.
   */
  protected fail() {
    this.showsBrokenRow.set(true);
    this.#emitter?.emit('angularLynxE2eThrow', []);
    void this.#rejectError();
  }

  /**
   * An `async` function that fails, with nothing handling its promise.
   */
  async #rejectError() {
    await Promise.resolve();
    throw new Error(REJECTED_MESSAGE);
  }

  /**
   * Opens the share sheet. How it closes doesn't matter here: the check is
   * the share arriving.
   */
  share() {
    this.#share.share({ url: SHARE_URL }).catch(() => {});
  }
}
