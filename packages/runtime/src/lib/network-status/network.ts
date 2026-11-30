import {
  afterNextRender,
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import { LynxGlobalData } from '../data-flow/global-data';

/**
 * The global prop the apps `ng build --platform` makes send whether the phone
 * is online in, with the others, and send again each time it changes
 * (`LynxViewController.swift` and `MainActivity.kt` in
 * `packages/native/templates`, with their network monitors).
 *
 * A global prop rather than a global event, as `appState` is: the app reads
 * the latest answer the host sent from its first line, and can't miss a
 * change that came before something listened. A global event reaches only
 * the listeners already there. Until a source first answers (the iOS shell's
 * monitor, just after launch, or the web preview's page, after the first
 * render), the app counts as online.
 */
const ONLINE_PROP = 'online';

/**
 * The part of the page's `window` this reads. The runtime builds without the
 * DOM's types, since Lynx has no DOM.
 */
type PageWindow = {
  readonly navigator?: { readonly onLine?: unknown };
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
};

/**
 * The page's window, on Lynx for Web: its main thread runs in an iframe while
 * its elements belong to the page, so the browser's connection is the page's
 * `navigator.onLine`, read where the page's events fire. Native Lynx has no
 * window.
 */
const pageWindow = (): PageWindow | undefined => {
  if (!__WEB__ || typeof __GetPageElement !== 'function') return undefined;
  const page = __GetPageElement() as unknown as
    | { ownerDocument?: { defaultView?: PageWindow | null } }
    | undefined;
  return page?.ownerDocument?.defaultView ?? undefined;
};

/**
 * The web preview's answer, from the page's `navigator.onLine`, kept up to
 * date by the window's `online` and `offline` events. Undefined off the web,
 * and until there's a page.
 *
 * The page doesn't exist until the root component is created, and an app
 * initializer, or a provider's factory, can inject this before that. So when
 * there's no page yet, it looks again after the first render, which comes
 * once there is.
 */
const watchPageConnection = (
  destroyRef: DestroyRef,
): Signal<boolean | undefined> => {
  const online = signal<boolean | undefined>(undefined);
  if (!__WEB__) return online.asReadonly();
  const attach = (): void => {
    const window = pageWindow();
    const navigator = window?.navigator;
    if (!window || typeof navigator?.onLine !== 'boolean') return;
    const update = () => online.set(navigator.onLine !== false);
    update();
    window.addEventListener?.('online', update);
    window.addEventListener?.('offline', update);
    destroyRef.onDestroy(() => {
      window.removeEventListener?.('online', update);
      window.removeEventListener?.('offline', update);
    });
  };
  if (pageWindow()) {
    attach();
  } else {
    afterNextRender(attach);
  }
  return online.asReadonly();
};

/**
 * Whether the phone has a connection to the internet, as a signal, so an app
 * can say so instead of waiting on a request that can't succeed, and fetch
 * again when it's back. Lynx has no `navigator.onLine` and no IndexedDB, so a
 * library's own offline detection and offline cache (Firestore's, say) don't
 * work there: the app has to know.
 *
 * Lynx tells the app's code nothing about the connection, so it comes from
 * the host app, in the `online` global prop, as `appState` does. The apps
 * `ng build --platform` makes send it, and send it again on each change:
 *
 * - **iOS:** `NWPathMonitor`'s path, online while it's `satisfied`.
 * - **Android:** the default network, online while it has the internet
 *   capability and Android has validated it, so a Wi-Fi network behind a
 *   captive portal, or without the internet, counts as offline.
 *
 * In the web preview it follows the browser's `navigator.onLine`. Lynx
 * Explorer sends nothing, so the app is always online there.
 *
 * Online says there's a route to the internet, not that a given server
 * answers: a request can still fail while this is `true`.
 *
 * Under the testing library, `setOnline()` takes the app offline and back.
 *
 * @usageNotes
 * ```typescript
 * const network = inject(LynxNetwork);
 *
 * // Load again once the phone is back online.
 * effect(() => {
 *   if (network.online()) untracked(() => this.#reload());
 * });
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxNetwork {
  readonly #globalData = inject(LynxGlobalData);
  readonly #page = watchPageConnection(inject(DestroyRef));

  /**
   * Whether the phone has a connection to the internet. An app that gets no
   * answer from its host, as in Lynx Explorer, is online.
   */
  readonly online: Signal<boolean> = computed(() => {
    const sent = (this.#globalData.globalData() as Record<string, unknown>)[
      ONLINE_PROP
    ];
    if (typeof sent === 'boolean') return sent;
    return this.#page() ?? true;
  });
}
