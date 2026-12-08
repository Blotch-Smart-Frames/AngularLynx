/** A thread's context in the environment, which carries its events. */
type ThreadContext = {
  addEventListener(
    type: string,
    listener: (event: { data: string }) => void,
  ): void;
  dispatchEvent(event: { type: string; data: string }): void;
};

/**
 * The testing library's environment (`@lynx-js/testing-environment`), as the
 * runtime reads it from the `lynxTestingEnv` global: it emulates both of
 * Lynx's threads in one realm.
 */
export type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: {
      readonly lynx: { getCoreContext(): ThreadContext };
    };
  };
  /**
   * The realm `ng test` loads the app's background modules in, with only the
   * background thread's globals, when it has made one (the testing library's
   * background-realm.ts). It answers the calls to the functions those modules
   * define, as the background thread does on a device.
   */
  readonly backgroundRealm?: {
    /** Whether a function with this ID is one of the realm's modules'. */
    owns(id: string): boolean;
    /**
     * Hands the realm a `runOnBackground()` request (its event's data). The
     * realm answers on the environment's background thread, as the main
     * thread's listener does.
     */
    call(data: string): void;
  };
};

/**
 * Whether the runtime can be running in the testing library's environment.
 *
 * There, the runtime loads once, on the emulated main thread, so it answers
 * its own calls to the background thread: the background-call relay, a
 * background function. An app's bundle never runs in it, and the build plugin
 * defines `__LYNX_TESTING_ENV__` false there, so this is false at build time
 * and the minifier drops what only those paths reach from the main-thread
 * script: the background thread's handlers, the fetch they relay, each
 * background function's body (issue #707). Tests leave the flag undefined.
 *
 * A function call hides the constant from the minifier (it inlined one that
 * returned the environment as `let e; if (e) …` and kept the branch), so
 * each path tests the flag where it branches:
 * `if (!MAY_BE_TESTING) return;`.
 */
export const MAY_BE_TESTING =
  typeof __LYNX_TESTING_ENV__ === 'undefined' || __LYNX_TESTING_ENV__;

/**
 * The testing library's environment, when the runtime runs in one, or
 * undefined.
 */
export const testingEnvironment = (): TestingEnvironment | undefined =>
  (globalThis as { lynxTestingEnv?: TestingEnvironment }).lynxTestingEnv;
