import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  Injector,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { isHeadless } from '../headless';
import { LynxNativeModule } from '../native-module/native-module';
import type { PlatformType } from '../system-info/system-info';

/**
 * The native module of the apps `ng build --platform` makes
 * (`LinkingModule.swift` and `LinkingModule.kt` in `packages/native/templates`).
 */
const LINKING_MODULE = 'AngularLynxLinking';

/**
 * The global event those apps send when a link to the app arrives while it's
 * open. It carries nothing: the listener answers by taking the links waiting
 * (`takeURLs`).
 */
const LINK_EVENT = 'angularLynxURL';

/**
 * The global prop holding the link that started the app. The shells send it
 * with the others before the bundle runs, so it's there on the main thread
 * when the router picks its first route.
 */
const INITIAL_URL_PROP = 'initialURL';

/**
 * What a handler registered with {@link LynxLinking.onURL} is called with.
 *
 * @deprecated Subscribe to {@link LynxLinking.urls} instead.
 */
export type LynxLinkHandler = (url: string) => void;

/** What the shell's `takeURLs` calls back with. */
type TakeURLsResult = { readonly urls?: readonly string[] };

type GlobalEventEmitter = {
  addListener(name: string, listener: () => void): unknown;
  removeListener(name: string, listener: () => void): unknown;
};

/**
 * What the shell's module calls back with: `{}` once it's done, `{ value }`
 * for `canOpenURL`, or `{ error: 'failed', message }`.
 */
type NativeResult = {
  readonly value?: boolean;
  readonly error?: string;
  readonly message?: string;
};

/**
 * The part of the browser's `window` this uses. The runtime builds without
 * the DOM's types, since Lynx has no DOM.
 */
type BrowserWindow = {
  open(url: string, target: string): BrowserTab | null;
  readonly document?: { readonly visibilityState?: string };
};

type BrowserTab = { opener: unknown; readonly closed: boolean };

/**
 * Why a link didn't open:
 * - `unavailable`: the host can't open links, or has no Settings page for
 *   the app or mail app to open. Only the apps `ng build --platform` makes
 *   can; Lynx Explorer and the web preview can't.
 * - `failed`: nothing on the device could open the URL, or the platform
 *   wouldn't: a browser sheet was already open, the browser blocked the new
 *   tab, Settings didn't open, or the phone has no mail app.
 */
export type LinkingErrorCode = 'unavailable' | 'failed';

/** The error a {@link LynxLinking} method rejects with. */
export class LinkingError extends Error {
  constructor(
    readonly code: LinkingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LinkingError';
  }
}

/** How {@link LynxLinking.openInApp} draws its browser sheet. */
export type OpenInAppOptions = {
  /**
   * The color of the sheet's toolbar, such as `#1e3a8a` or
   * `rgba(30, 58, 138, 1)`. Android picks the icons' color to contrast with
   * it.
   */
  readonly toolbarColor?: string;
  /**
   * The color of the sheet's buttons. iOS only: a Custom Tab picks its
   * icons' color from the toolbar's.
   */
  readonly controlsColor?: string;
};

/** `https:`, `mailto:`, `myapp:`: a URL starts with its scheme. */
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/**
 * The route a link to the app leads to: its path, with the query and the
 * fragment. For the app's own scheme, everything after the `//` is the route,
 * the host too, as Expo Router reads a link: `myapp://orders/42?tab=items`
 * and `myapp:///orders/42?tab=items` both lead to `/orders/42?tab=items`, and
 * `myapp://` to `/`. For an http(s) link, the host is the website's, so the
 * route starts after it. Read by hand rather than with `URL`, which puts a
 * custom scheme's first part in `host`, where the route wants it.
 */
export const routeOfLink = (url: string): string => {
  const scheme = SCHEME.exec(url);
  let rest = scheme ? url.slice(scheme[0].length) : url;
  if (rest.startsWith('//')) {
    rest = rest.slice(2);
    if (scheme && /^https?$/i.test(scheme[1])) {
      const end = rest.search(/[/?#]/);
      rest = end < 0 ? '' : rest.slice(end);
    }
  }
  return rest.startsWith('/') ? rest : `/${rest}`;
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
 * Checks that `url` has a scheme, as `window.open` and the platforms need:
 * a relative URL has no page to be relative to on Lynx.
 */
const schemeOf = (url: string): string => {
  const scheme = SCHEME.exec(url)?.[1];
  if (scheme === undefined) {
    throw new TypeError(
      `"${url}" is not an absolute URL. Give one with its scheme, such as https://example.com.`,
    );
  }
  return scheme.toLowerCase();
};

const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i;

/**
 * A CSS color as a `#` and eight hex digits (red, green, blue, alpha), the
 * one form both shells' modules read. It takes a hex color, or `rgb()` and
 * `rgba()` with commas, which is how Lynx itself writes them.
 */
const toHexColor = (color: string, option: string): string => {
  const hex = HEX_COLOR.exec(color.trim())?.[1];
  if (hex !== undefined) {
    const full =
      hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    return `#${full.padEnd(8, 'f').toUpperCase()}`;
  }
  const rgb = RGB_COLOR.exec(color.trim());
  if (rgb) {
    const channels = rgb.slice(1, 4).map(Number);
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
    if (channels.every((channel) => channel <= 255) && alpha <= 1) {
      return `#${[...channels, Math.round(alpha * 255)]
        .map((channel) => channel.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}`;
    }
  }
  throw new TypeError(
    `${option} "${color}" is not a color LynxLinking reads. Give a hex color, such as #1e3a8a, or rgb()/rgba() with commas.`,
  );
};

/**
 * The page's `window` in Lynx for Web, or undefined elsewhere.
 *
 * Web-core runs the main thread, where Angular runs, in an iframe of the
 * page. Elsewhere it's left alone even where it exists, such as in unit tests
 * under jsdom, which stand in for a native host.
 */
const browserWindow = (): BrowserWindow | undefined => {
  if (
    typeof SystemInfo === 'undefined' ||
    // The global is typed by `@lynx-js/types`, whose PlatformType leaves out
    // the 'web' web-core reports; AngularLynx's own PlatformType has it.
    (SystemInfo.platform as PlatformType) !== 'web'
  ) {
    return undefined;
  }
  // The iframe is sandboxed without `allow-popups`, so its own window.open()
  // opens nothing. The page around it, the same origin, opens the tab.
  const own = globalThis as Partial<BrowserWindow> & { parent?: unknown };
  for (const window of [own.parent, own] as Partial<BrowserWindow>[]) {
    try {
      if (typeof window?.open === 'function') return window as BrowserWindow;
    } catch {
      // A parent of another origin, which can't be read.
    }
  }
  return undefined;
};

/**
 * Opens `url` in a new tab. It runs before anything is awaited, so the open
 * still counts as part of the tap that asked for it: browsers block a new
 * tab that isn't.
 */
const openTab = (window: BrowserWindow, url: string): BrowserTab => {
  const tab = window.open(url, '_blank');
  if (!tab) {
    throw new LinkingError(
      'failed',
      'The browser blocked the new tab. Open links from a tap.',
    );
  }
  // Keeps the page from reaching back into the app. Asking window.open() for
  // that instead makes it return null, and then closing the tab can't be
  // seen.
  try {
    tab.opener = null;
  } catch {
    // Some browsers don't let the opener be cleared. The page still opens.
  }
  return tab;
};

/**
 * Resolves once the person is back on the app's page: when they close the
 * tab, or come back to the app's tab, as the sheet resolves on Android when
 * the app comes back. Browsers tell a page nothing about another tab it
 * opened, so this looks every quarter second.
 */
const untilBack = (window: BrowserWindow, tab: BrowserTab): Promise<void> =>
  new Promise((resolve) => {
    let left = false;
    const timer = setInterval(() => {
      const hidden = window.document?.visibilityState === 'hidden';
      left ||= hidden;
      if (tab.closed || (left && !hidden)) {
        clearInterval(timer);
        resolve();
      }
    }, 250);
  });

/**
 * Opens links outside the app, in the browser, in another app, or in a
 * browser sheet over the app, and hears the links that open this one.
 *
 * Lynx has no `window.open`, `location` or `<a href>`, so a link can't leave
 * the app on its own. This hands it to the platform:
 *
 * - **iOS:** `UIApplication.open` for {@link openURL}, and
 *   `SFSafariViewController` for {@link openInApp}.
 * - **Android:** an `ACTION_VIEW` intent for {@link openURL}, and a Custom
 *   Tab for {@link openInApp}.
 * - **Web:** a new tab for both.
 *
 * {@link openAppSettings} opens the app's own page in the phone's Settings,
 * where the person can allow a permission they refused, and
 * {@link openMailApp} opens the phone's mail app at its inbox.
 *
 * Only the apps `ng build --platform` makes have the native module behind
 * it, `AngularLynxLinking`. In Lynx Explorer, {@link openURL} and
 * {@link openInApp} reject with `unavailable` and {@link canOpenURL}
 * resolves `false`. Under the testing library, they record the URLs, so a
 * spec can check where a tap leads.
 *
 * A link with one of angular.json's `deepLinkSchemes`, such as
 * `myapp://orders/42`, opens the app. With `provideRouter()`, the router goes
 * to the link's route (`/orders/42`) by itself, at launch and while the app
 * is open; `provideDeepLinkRoute()` changes where a link leads. For the URL
 * itself, {@link getInitialURL} returns the link that started the app, and
 * {@link urls} emits the links that arrive while it's open.
 *
 * @usageNotes
 * ```typescript
 * // In an injection context, such as a constructor: takeUntilDestroyed()
 * // needs one, and there's none after an await.
 * const linking = inject(LynxLinking);
 * linking.urls
 *   .pipe(takeUntilDestroyed())
 *   .subscribe((url) => console.log('Opened with', url));
 *
 * await linking.openInApp('https://example.com/help');
 * await linking.openURL('mailto:support@example.com');
 * await linking.openAppSettings();
 * await linking.openMailApp();
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxLinking {
  readonly #injector = inject(Injector);
  readonly #handlers = new Set<LynxLinkHandler>();
  /**
   * Links taken from the shell when no handler was there to get them, such
   * as the rest of a batch after a subscription with `take(1)` ended on its
   * first, waiting for the next handler.
   */
  readonly #unhandled: string[] = [];
  /** The subscriptions to {@link urls}, which complete with the app. */
  readonly #subscribers = new Set<Subscriber<string>>();
  #listening = false;
  /**
   * Set once the injector that made the service is destroyed, such as when
   * the testing library renders another app, or a host starts the app again
   * in the same LynxView. A take after that would hand the shell's links to
   * this service, whose handlers are gone, rather than leave them for the
   * next app's.
   */
  #destroyed = false;
  readonly #destroyRef = inject(DestroyRef);

  /**
   * The links that open the app while it's running, whether it's on screen
   * or in the background, as React Native's `url` event hears them: each
   * whole URL, such as `myapp://orders/42?tab=items`. The link that started
   * the app isn't one of them: read it with {@link getInitialURL}.
   *
   * The service starts hearing links with the first subscriber. Links that
   * arrived before then, while the app was still starting, wait in the shell
   * for it. A link nothing heard, such as the rest of those after a
   * subscription with `take(1)` ended on the first, waits in the service for
   * the next subscriber.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   */
  readonly urls: Observable<string> = new Observable<string>((subscriber) => {
    if (this.#destroyed) {
      subscriber.complete();
      return;
    }
    this.#subscribers.add(subscriber);
    // A function of its own for each subscription, so the same observer
    // subscribed twice hears each link twice, until both end.
    const remove = this.#add((url) => subscriber.next(url));
    return () => {
      this.#subscribers.delete(subscriber);
      remove();
    };
  });

  constructor() {
    this.#destroyRef.onDestroy(() => {
      this.#destroyed = true;
    });
  }

  /**
   * The link that started the app, such as `myapp://orders/42`, or `null`
   * when the person started it some other way, from its icon for instance.
   * It stays the same for as long as the app runs, as React Native's
   * `Linking.getInitialURL()` does, though it doesn't need to wait for it:
   * the shell hands it over before the app starts.
   *
   * Only the apps `ng build --platform` makes are started by links. In Lynx
   * Explorer and on the web, it's always `null`. In a spec, it's the testing
   * library's `render()` option `initialURL`.
   */
  getInitialURL(): string | null {
    const props =
      typeof lynx !== 'undefined'
        ? (lynx.__globalProps as Record<string, unknown> | undefined)
        : undefined;
    const url = props?.[INITIAL_URL_PROP];
    return typeof url === 'string' && url !== '' ? url : null;
  }

  /**
   * Calls `handler` with each link that opens the app while it's running,
   * whether it's on screen or in the background, as React Native's `url`
   * event does. The link that started the app isn't one of them: read it
   * with {@link getInitialURL}.
   *
   * Links that arrived before anything listened, while the app was still
   * starting, wait for the first handler, and a link nothing heard waits
   * for the next.
   *
   * Called from an injection context, such as a constructor, the handler is
   * removed when the component or service is destroyed; pass an `injector`
   * to tie it to another one. The function it returns removes it sooner.
   *
   * @param handler - Called with the whole URL, such as
   *   `myapp://orders/42?tab=items`.
   * @returns A function that removes the handler.
   * @deprecated Subscribe to {@link urls} instead, and end the subscription
   * with `takeUntilDestroyed()`, as for any `Observable`.
   */
  onURL(
    handler: LynxLinkHandler,
    options?: { readonly injector?: Injector },
  ): () => void {
    const drop = this.#add(handler);
    const unregister = (
      options?.injector?.get(DestroyRef) ?? currentDestroyRef()
    )?.onDestroy(drop);
    // Removed by hand, the handler also leaves the DestroyRef, which would
    // otherwise keep it, and what it holds, until a long-lived injector
    // goes. Angular's unregister ignores a callback that's already gone, so
    // removing twice is harmless.
    return () => {
      unregister?.();
      drop();
    };
  }

  /**
   * Adds `handler` for the links that arrive, and starts hearing them.
   * Returns a function that removes it.
   */
  #add(handler: LynxLinkHandler): () => void {
    this.#handlers.add(handler);
    this.#listen();
    if (this.#unhandled.length > 0) {
      // After the caller has finished: a constructor that subscribes first
      // hasn't yet set the fields the handler reads.
      queueMicrotask(() => this.#replay());
    }
    return () => {
      this.#handlers.delete(handler);
    };
  }

  /**
   * Hands the links that waited for a handler to the first handler still
   * there, one at a time. A handler that goes after one, as a subscription
   * with `take(1)` does, leaves the rest for whichever comes next: the one
   * `repeat()` makes, or a later subscriber.
   */
  #replay(): void {
    while (this.#unhandled.length > 0) {
      const first = this.#handlers.values().next().value;
      if (!first) return;
      this.#hand(first, this.#unhandled.shift()!);
    }
  }

  /**
   * One handler's error mustn't keep the link from the others.
   */
  #hand(handler: LynxLinkHandler, url: string): void {
    try {
      handler(url);
    } catch (error) {
      this.#injector.get(ErrorHandler).handleError(error);
    }
  }

  /**
   * Starts hearing links, once. The shell keeps each link until it's taken,
   * and sends the event when one arrives. Listening before the first take
   * means none is missed: one that arrives in between is taken by whichever
   * call comes next, and one from before, by the first.
   *
   * On the main thread, where Angular runs, the emitter is a proxy whose
   * calls go through the background thread and return promises.
   */
  #listen(): void {
    if (this.#listening || this.#destroyed) return;
    this.#listening = true;
    const emitter = this.#injector
      .get(LynxNativeModule)
      .getJSModule<GlobalEventEmitter>('GlobalEventEmitter');
    const listener = () => void this.#take();
    const added = Promise.resolve().then(() =>
      emitter?.addListener(LINK_EVENT, listener),
    );
    void added
      .catch(() => {
        // Without a background thread there are no global events to hear.
      })
      .then(() => this.#take());
    // Taken off once the service is destroyed, so the emitter, and the relay
    // that keeps the listener for it, let go of this service. The same
    // function reaches the one that was added. An event sent before it's
    // gone finds the service destroyed, and takes nothing.
    this.#destroyRef.onDestroy(() => {
      void added
        .then(() => emitter?.removeListener(LINK_EVENT, listener))
        .catch(() => {
          // Without a background thread nothing was added.
        });
    });
    // The subscribers complete with the app, after the listener is taken
    // off: Angular stops at a destroy callback that throws, as one does when
    // a subscriber's teardown throws and so does the ErrorHandler, and the
    // listener would then keep the service. Every subscription starts
    // listening, so this is in place before the first one.
    //
    // The ErrorHandler is read here rather than as the service is made: an
    // app's ErrorHandler may inject the Router, whose setup makes this
    // service.
    const errorHandler = this.#injector.get(ErrorHandler);
    this.#destroyRef.onDestroy(() =>
      completeSubscribers(this.#subscribers, errorHandler),
    );
  }

  /**
   * Asks the shell for the links that arrived since the last time.
   */
  async #take(): Promise<void> {
    if (this.#destroyed || isHeadless()) return;
    let result: TakeURLsResult | undefined;
    try {
      result = (await callOnBackground(
        'callNativeModuleAsync',
        LINKING_MODULE,
        'takeURLs',
        [],
      )) as TakeURLsResult | undefined;
    } catch {
      // A host without the module, such as Lynx Explorer or the web, has no
      // links to the app.
      return;
    }
    for (const url of result?.urls ?? []) {
      // What waited for a handler goes first, if one has come since, so the
      // newest is last.
      this.#replay();
      // The shell has let go of the link, so with no handler left, such as
      // after the subscription with `take(1)` that got the batch's first,
      // it waits here for the next.
      if (this.#handlers.size === 0) {
        this.#unhandled.push(url);
        continue;
      }
      // The handlers as the link arrives: a live Set would also visit one
      // added while another is called, such as the subscription `repeat()`
      // makes as `take(1)` ends one, which would then get the same link,
      // again and again. One removed before its turn is skipped.
      for (const handler of Array.from(this.#handlers)) {
        if (this.#handlers.has(handler)) this.#hand(handler, url);
      }
    }
  }

  /**
   * Opens `url` where the system opens it: the default browser for http(s),
   * Mail for `mailto:`, the phone for `tel:`, and another app for its own
   * scheme. An http(s) link to an app that claims it, through a universal
   * link or an Android App Link, opens that app. Resolves once the URL is
   * handed over, and rejects with a {@link LinkingError} when nothing can
   * open it, or with a `TypeError` when it isn't an absolute URL.
   */
  openURL(url: string): Promise<void> {
    try {
      schemeOf(url);
      const web = browserWindow();
      if (web) {
        openTab(web, url);
        return Promise.resolve();
      }
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#call('openURL', [url]).then(() => undefined);
  }

  /**
   * Opens an http(s) `url` in a browser sheet over the app, so the person
   * comes straight back to where they were: `SFSafariViewController` on iOS,
   * a Custom Tab on Android, and a new tab on the web. It shares the
   * browser's cookies on Android, and on iOS keeps its own.
   *
   * Resolves once the person is back in the app: when they close the sheet
   * on iOS, and when the app comes back to the front on Android, which says
   * nothing else when a Custom Tab closes. On the web, it resolves when they
   * close the tab or come back to the app's tab. Rejects with a `TypeError`
   * for a URL that isn't http(s), which the sheets can't show, and with a
   * {@link LinkingError} when the sheet can't open.
   */
  openInApp(url: string, options: OpenInAppOptions = {}): Promise<void> {
    let request: Record<string, string>;
    try {
      const scheme = schemeOf(url);
      if (scheme !== 'http' && scheme !== 'https') {
        throw new TypeError(
          `openInApp() opens http and https URLs only, not "${url}". Use openURL() for other schemes.`,
        );
      }
      request = {};
      if (options.toolbarColor !== undefined) {
        request['toolbarColor'] = toHexColor(
          options.toolbarColor,
          'toolbarColor',
        );
      }
      if (options.controlsColor !== undefined) {
        request['controlsColor'] = toHexColor(
          options.controlsColor,
          'controlsColor',
        );
      }
      const web = browserWindow();
      if (web) {
        return untilBack(web, openTab(web, url));
      }
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#call('openInApp', [url, request]).then(() => undefined);
  }

  /**
   * Resolves whether something on the device can open `url`: an app for its
   * scheme, or a browser for http(s). Ask before showing a link to an app
   * that may not be installed.
   *
   * iOS answers only for the schemes the app declares, and Android 11 and
   * later only for the apps it declares it looks for: list the schemes in
   * angular.json's `canOpenURLSchemes`. Both always have `http`, `https`,
   * `mailto`, `tel` and `sms`. Without the native module, as in Lynx
   * Explorer, it resolves `false`, since {@link openURL} can't open anything
   * there. On the web, it resolves `true`: a browser can't tell, and hands
   * any scheme on to the system.
   */
  async canOpenURL(url: string): Promise<boolean> {
    schemeOf(url);
    if (browserWindow()) return true;
    try {
      return (await this.#call('canOpenURL', [url])).value === true;
    } catch (error) {
      if ((error as LinkingError).code === 'unavailable') return false;
      throw error;
    }
  }

  /**
   * Opens the app's own page in the phone's Settings, where the person can
   * allow what they refused: Bluetooth, the camera, the photo library,
   * notifications, their location. Once the system stops asking for a
   * permission (iOS after one refusal, Android 11 and later after two), only
   * Settings can change it, and a button that opens the page is the usual
   * answer, as React Native's `Linking.openSettings()` is.
   *
   * - **iOS:** `UIApplication.openSettingsURLString`.
   * - **Android:** an `ACTION_APPLICATION_DETAILS_SETTINGS` intent for the
   *   app's package, its App info page.
   *
   * Resolves once Settings is opening, not when the person comes back: the
   * services that read a permission (`LynxBluetooth.state()`,
   * `LynxGeolocation.state()`…) read it again as the app returns to the
   * front, so the screen moves on by itself. Rejects with a
   * {@link LinkingError}: `unavailable` in the web preview and Lynx Explorer,
   * which have no such page, and `failed` when Settings doesn't open. Under
   * the testing library it resolves, and `openedAppSettings()` counts the
   * calls.
   */
  openAppSettings(): Promise<void> {
    const noPage = new LinkingError(
      'unavailable',
      'This host has no Settings page for the app. Only the apps `ng build --platform` makes have one.',
    );
    // A browser has no such page, and leaves nothing to call.
    if (browserWindow()) return Promise.reject(noPage);
    return this.#call('openAppSettings', [], noPage).then(() => undefined);
  }

  /**
   * Opens the phone's mail app at its inbox, as a screen that has just
   * emailed the person a link or a code offers: "Open Mail". It's not
   * {@link openURL} with `mailto:`, which starts a new message.
   *
   * - **iOS:** iOS has no way to open the default mail app, so this opens
   *   Apple's Mail, through `message://`, or rejects if it's been deleted. To
   *   open Gmail or Outlook instead, add its scheme to `canOpenURLSchemes`
   *   (`googlegmail`, `ms-outlook`), then use {@link canOpenURL} and
   *   {@link openURL} with it (`googlegmail://`).
   * - **Android:** the default mail app, or the chooser when there are
   *   several (an `ACTION_MAIN` intent for `CATEGORY_APP_EMAIL`).
   *
   * Resolves once the mail app is opening. Rejects with a
   * {@link LinkingError}: `failed` when the phone has no mail app, as the
   * iOS Simulator has none, and `unavailable` in the web preview and Lynx
   * Explorer, which can't open one. Under the testing library it resolves,
   * and `openedMailApp()` counts the calls.
   */
  openMailApp(): Promise<void> {
    const noMailApp = new LinkingError(
      'unavailable',
      "This host can't open the mail app. Only the apps `ng build --platform` makes can.",
    );
    // A browser can only start a new message, with mailto:.
    if (browserWindow()) return Promise.reject(noMailApp);
    return this.#call('openMailApp', [], noMailApp).then(() => undefined);
  }

  /**
   * Calls the shell's module, which answers through a callback on the
   * background thread, where `NativeModules` lives (see
   * callNativeModuleAsync in background-call.ts). Without the module, it
   * rejects with `unavailable`: `missing` when the caller says why better.
   */
  async #call(
    method: string,
    args: unknown[],
    missing?: LinkingError,
  ): Promise<NativeResult> {
    let result: NativeResult | undefined;
    try {
      result = (await callOnBackground(
        'callNativeModuleAsync',
        LINKING_MODULE,
        method,
        args,
      )) as NativeResult | undefined;
    } catch {
      throw (
        missing ??
        new LinkingError(
          'unavailable',
          "This host can't open links. Only the apps `ng build --platform` makes can.",
        )
      );
    }
    if (result?.error !== undefined) {
      throw new LinkingError(
        'failed',
        result.message ?? "The link didn't open.",
      );
    }
    return result ?? {};
  }
}
