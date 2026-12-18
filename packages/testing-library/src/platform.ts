/**
 * A platform the phone can report, spelled as Lynx's `SystemInfo.platform`
 * spells it (the runtime's `PlatformType`): `'iOS'`, not `'ios'`. Any other
 * name is allowed too, as a later Lynx may report one, and the runtime gives
 * every name its page class. `'web'` is left out, as reportPlatform() throws
 * for it. Kept here rather than imported, so the library's types don't reach
 * into the runtime's.
 */
export type FakePlatform =
  | 'Android'
  | 'iOS'
  | 'Harmony'
  | 'windows'
  | 'macOS'
  // `string & {}` keeps the names above in the editor's suggestions, where a
  // plain `string` would swallow them.
  | (string & {});

type SystemInfoGlobals = { SystemInfo?: Record<string, unknown> };

/**
 * Makes both threads' `SystemInfo` report `platform`, keeping the rest of
 * each, as a phone of that platform fills it in before the app's code runs.
 *
 * The testing environment gives only the background thread a `SystemInfo`,
 * an iPhone's. The main thread, where the app runs, reads it from the global
 * object, where the environment's thread switches leave the background
 * thread's (see setup.ts), so the main thread's is the global's: replacing it
 * there, rather than adding `lynx.SystemInfo`, which the runtime reads first,
 * keeps a spec's `vi.stubGlobal('SystemInfo', …)` working for its other
 * fields. Each gets its own copy, as each thread has on a phone.
 *
 * The environment's reset after each test makes the background thread a new
 * `SystemInfo` and gives the main thread that one, so each test starts on
 * iOS again.
 *
 * It throws for `'web'`. The runtime's services take their browser code on
 * `'web'`, which in a spec is jsdom's (no `window.open()`, a `localStorage`
 * that outlives the test), where the library's fakes don't apply, while the
 * elements still take the native code, as `__WEB__` stays false. Such a spec
 * would test neither the web preview nor a phone. `FakePlatform` leaves the
 * name out, but its `string` lets it through, hence the check.
 */
export const reportPlatform = (env: any, platform: FakePlatform): void => {
  if (platform === 'web') {
    throw new Error(
      "'web' isn't a platform the testing library can fake: on 'web' the runtime's services use the browser's APIs, which in a spec are jsdom's, where the library's fakes don't apply, " +
        'while the elements still take the native code. Fake a phone (such as Android or iOS), and check the web preview in a browser.',
    );
  }
  const threads: SystemInfoGlobals[] = [
    env.backgroundThread.globalThis,
    globalThis,
  ];
  for (const thread of threads) {
    thread.SystemInfo = { ...thread.SystemInfo, platform };
  }
};
