/**
 * The modules the background thread loads at startup, and how each went.
 *
 * Angular runs on the main thread only, so the background thread starts from
 * an entry the build generates (background-entry.ts in the build plugin). It
 * loads the modules that call `backgroundFn()`, `createMainThreadRef()` or
 * `new MainThreadRef()` at module level, because the main thread finds what
 * they define on the background thread by ID. Nothing checks that their
 * top-level code, and their imports', can run there: a `__CreateView()` or
 * other main-thread-only call throws as the module loads.
 *
 * Each module loads on its own, so one that throws doesn't stop the others
 * registering their functions (issue #1169), and its error is logged with the
 * file's path rather than surfacing later as a call to an unknown ID.
 */

/**
 * A module the entry loads: the key its cross-thread IDs start with (the part
 * before the colon), its path from the project root, an eager `import()` of
 * it, and whether it's the app's own entry, such as a `main.ts` that defines a
 * background function itself.
 */
export type ɵBackgroundModule = readonly [
  key: string,
  file: string,
  load: () => Promise<unknown>,
  appEntry?: boolean,
];

type ModuleState = {
  file: string;
  /** Set once the module failed to load. */
  error?: unknown;
};

/** Each loaded module's state, by key. */
const modules = new Map<string, ModuleState>();

/**
 * Settles once every module the entry started loading has loaded or failed.
 * Unset until the entry loads modules, and again once they've settled, so a
 * call then runs at once, as it does where no entry loads any (the testing
 * library's environment).
 */
let loading: Promise<unknown> | undefined;

/**
 * Ends the latest round's wait for the app's entry: see
 * {@link markAppEntryBootstrapped}. Unset until a round loads the entry.
 */
let entryBootstrapped: (() => void) | undefined;

/**
 * Tells the loader that the app's entry has called `bootstrapApplication()`
 * on the background thread, where its promise never settles.
 *
 * An entry that awaits it at top level (`await bootstrapApplication(...)`)
 * never finishes loading there, so calls that waited for it would wait
 * forever. By this call its imports have run, and so has its top-level code
 * above the bootstrap, which is where its background functions register; the
 * code below it never runs on this thread. So the wait for the entry ends
 * here.
 */
export const markAppEntryBootstrapped = (): void => {
  entryBootstrapped?.();
};

/**
 * Loads the background entry's modules, each on its own. Only the generated
 * entry calls it.
 *
 * Each `import()` is started here, in order, so they still run in that order;
 * one that rejects is logged and recorded, and the rest go on loading. They
 * run in microtasks, after the entry's own code, and Lynx can hand the
 * background thread a call the main thread made before it started (the web
 * preview delivered an app constructor's `runOnBackground()` in the same task
 * as the entry), so calls wait for them: see {@link afterBackgroundModulesLoad}.
 *
 * @param list - The modules, in the order the entry lists them.
 */
export const ɵloadBackgroundModules = (
  list: readonly ɵBackgroundModule[],
): void => {
  // Only the app's entry bootstraps; any other module is waited for until it
  // settles, as one that awaits something of its own at top level may still
  // register a function after it.
  const bootstrapped = new Promise<void>((resolve) => {
    entryBootstrapped = resolve;
  });
  const loads = list.map(([key, file, load, appEntry]) => {
    const state: ModuleState = { file };
    // A hot update runs the entry again, and a module that failed may load
    // now: the newest attempt is the one to report.
    modules.set(key, state);
    const loaded = load().catch((error: unknown) => {
      state.error = error;
      try {
        reportFailedModule(file, error);
      } catch {
        // A reporter that throws must not reject the round: calls wait on it
        // (afterBackgroundModulesLoad), and would all fail with its error.
      }
    });
    return appEntry ? Promise.race([loaded, bootstrapped]) : loaded;
  });
  const current = Promise.all(loads).then(() => {
    // A hot update may have started another round meanwhile.
    if (loading === current) loading = undefined;
  });
  loading = current;
};

/**
 * Runs `run` once the modules the entry loads have settled: at once when none
 * is loading, otherwise in a promise of its result.
 *
 * With static imports, every module had registered its functions and refs
 * before the background thread could take a call. Each now loads in a
 * microtask, so a call that arrives first waits, rather than failing to find a
 * function or ref that's about to register.
 */
export const afterBackgroundModulesLoad = <T>(run: () => T): T | Promise<T> =>
  loading ? loading.then(run) : run();

/**
 * Logs the module that failed to load, why the background thread loads it,
 * and the error, and reports it to Lynx as the uncaught error was reported
 * before modules loaded on their own.
 */
const reportFailedModule = (file: string, error: unknown): void => {
  const reported = new Error(
    `[angular-lynx] ${file} failed to load on the background thread, so the ` +
      `background functions and main-thread refs it defines aren't there. ` +
      `The background thread loads it because it calls backgroundFn(), ` +
      `createMainThreadRef() or new MainThreadRef() at module level, so its ` +
      `top-level code, and its imports', must be able to run there: no ` +
      `main-thread-only APIs, such as the __Create* element functions. ` +
      `Cause: ${describeError(error)}`,
  );
  // Assigned rather than passed as `new Error(message, { cause })`, which an
  // engine without ES2022's error cause ignores, as chunk-loader.ts does.
  (reported as Error & { cause?: unknown }).cause = error;
  console.error(reported.message, error);
  // `reportError` needs background-thread 2.3+, and the testing library's
  // environment has no `lynx` on this path.
  if (typeof lynx !== 'undefined' && typeof lynx.reportError === 'function') {
    lynx.reportError(reported);
  }
};

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/**
 * What this thread knows about the module that defines the value with `id`, a
 * cross-thread ID such as `3f9a1c2b7d:0`, for the error of a call that found
 * nothing under it. Empty when no module the entry loaded has its key: an ID
 * the build didn't give, or one from the main thread's own worklets.
 */
export const describeBackgroundModuleOf = (id: string): string => {
  const colon = id.indexOf(':');
  // The runtime's own fallback IDs ('__angular_bg_0') have no key.
  if (colon < 0) return '';
  const state = modules.get(id.slice(0, colon));
  if (!state) return '';
  if ('error' in state) {
    return (
      ` It's defined in ${state.file}, which failed to load on the ` +
      `background thread (${describeError(state.error)}): see the error ` +
      `logged when the app started.`
    );
  }
  return ` It's defined in ${state.file}.`;
};
