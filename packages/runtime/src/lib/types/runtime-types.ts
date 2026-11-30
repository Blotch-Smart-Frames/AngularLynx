declare global {
  /**
   * Determines if code should be placed in the background thread, used as a compile-time define macro
   */
  // eslint-disable-next-line no-var
  var __BACKGROUND__: boolean;
  /**
   * Determines if code should be placed in the main thread, used as a compile-time define macro
   */
  // eslint-disable-next-line no-var
  var __MAIN_THREAD__: boolean;
  /**
   * Whether this bundle targets the web runtime (`@lynx-js/web-core`) rather
   * than native Lynx. Compile-time define injected by the rsbuild plugin
   * (`environment.name === 'web'`). Used to branch on web-only behavior that
   * must be dead-code-eliminated from native bundles — e.g. web-core has no
   * implicit post-`renderPage` flush, so the runtime forces the first
   * `__FlushElementTree` itself (see `bootstrapApplication` in runtime.ts).
   */
  // eslint-disable-next-line no-var
  var __WEB__: boolean;
  /**
   * Determines if running in dev mode
   */
  // eslint-disable-next-line no-var
  var __DEV__: boolean;
  /**
   * Determines if running in profile mode
   */
  // eslint-disable-next-line no-var
  var __PROFILE__: boolean;
  /**
   * Whether SSR (Instant First-Frame Rendering) is enabled. When true, the
   * runtime registers `ssrEncode` and `ssrHydrate` global callbacks that
   * the Lynx engine calls to snapshot and restore the element tree.
   */
  // eslint-disable-next-line no-var
  var __ENABLE_SSR__: boolean;
  /**
   * Full URL of the dev log server (e.g. http://192.168.1.91:3001/__dev_logs).
   * Injected by the rsbuild plugin's DefinePlugin in dev builds only.
   */
  // eslint-disable-next-line no-var
  var __DEV_LOG_URL__: string;
  /**
   * The source locale from angular.json i18n config (e.g. 'en-US', 'fr').
   * Injected by the rsbuild plugin's DefinePlugin. Used by LynxLocale
   * as a fallback when lynx.__globalProps.appLocale is not set.
   */
  // eslint-disable-next-line no-var
  var __LYNX_SOURCE_LOCALE__: string;
  /**
   * False in an app's bundles, where the rsbuild plugin defines it: the
   * runtime never runs in the testing library's environment there, so the
   * paths only that environment takes are dropped (see
   * testing-environment.ts). Undefined in tests.
   */
  // eslint-disable-next-line no-var
  var __LYNX_TESTING_ENV__: boolean | undefined;

  // MTS worklet registry — set up in runtime.ts, used by mainThreadFn()
  // oxlint-disable-next-line typescript/consistent-type-definitions -- interface required for global augmentation
  interface Window {
    registerWorklet: (type: string, id: string, fn: Function) => void;
    __workletRefMap: Record<number | string, { current: unknown }>;
    __lynxRunMainThreadWorklet: (wkltId: string, args: unknown[]) => unknown;
  }
  // eslint-disable-next-line no-var
  var registerWorklet: (type: string, id: string, fn: Function) => void;
  // eslint-disable-next-line no-var
  var __workletRefMap: Record<number | string, { current: unknown }>;
  // Synchronously runs a registered worklet by id — used when runOnMainThread()
  // is invoked from code already executing on the main thread (see runtime.ts).
  // eslint-disable-next-line no-var
  var __lynxRunMainThreadWorklet: (wkltId: string, args: unknown[]) => unknown;
  // Available on main thread only — dispatches a function call to the background thread
  function runOnBackground(
    handle: { _wkltId: string },
    ...args: unknown[]
  ): Promise<unknown>;
}

// Keeps this file a module, which `declare global` needs. The types of
// element events' `$event` are in lynx-event.ts and element-events.ts.
export {};
