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
  /** Whether it's the app's own entry. */
  appEntry: boolean;
  /** Set once the module has loaded or failed. */
  settled?: true;
  /** Set once the module failed to load. */
  error?: unknown;
  /**
   * Set until the module finishes loading, for the app's own entry and for
   * any module still loading when the entry bootstraps, which one that
   * imports an entry that awaits its bootstrap never does: see
   * {@link afterAppEntryDefines}. It runs each call held for one of its
   * values.
   */
  loading?: Set<() => void>;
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
 * Whether the app's entry has bootstrapped on this thread, in any round.
 *
 * A hot update runs the background entry again, which starts a round of its
 * own, but an entry the update didn't change isn't run again: its `import()`
 * gives back the first round's, which never settles when it awaits its
 * bootstrap, and it doesn't bootstrap a second time. So a round that starts
 * after a bootstrap takes the entry as bootstrapped from the start, rather
 * than holding every call for a signal that never comes.
 *
 * An update that replaces the entry clears it (see
 * {@link ɵnoteAppEntryReplaced}): that round runs the entry again, which
 * bootstraps again. Until then its IDs hold nothing, since the update took
 * away the old run's functions and refs (see {@link noteBackgroundValueRun}),
 * and the new run may not have defined them yet.
 */
let appEntryHasBootstrapped = false;

/**
 * Tells the loader that a hot update is replacing the app's entry on the
 * background thread. In a development build, the build plugin calls it from
 * the entry's dispose handler, which webpack runs before it runs the updated
 * modules again, and so before the background entry starts its next round.
 *
 * That round then waits for the new entry to bootstrap, as the first round
 * waited for the first: a call that arrived before would find none of the
 * entry's functions and `MainThreadRef`s, which the update took away with the
 * old run (see {@link noteBackgroundValueRun}).
 */
export const ɵnoteAppEntryReplaced = (): void => {
  appEntryHasBootstrapped = false;
};

/**
 * Tells the loader that the app's entry has called `bootstrapApplication()`
 * on the background thread, where its promise never settles.
 *
 * An entry that awaits it at top level (`await bootstrapApplication(...)`)
 * never finishes loading there, so calls that waited for it would wait
 * forever. By this call its imports have run, and so has its top-level code
 * above the bootstrap, which is where its background functions usually
 * register; below an awaited bootstrap, the code never runs on this thread.
 * So the wait for the entry ends here. An entry that doesn't await it may
 * still define a function further down, after awaiting something else: a call
 * to one it hasn't defined yet waits for it (see
 * {@link afterAppEntryDefines}).
 *
 * A call from a run of the entry that a hot update has replaced doesn't count
 * (issue #1591): one that awaited something before bootstrapping can resume
 * after the update, and ended the wait for the updated entry before that had
 * bootstrapped.
 *
 * The wait for every other module still loading ends here too (issue #1578).
 * One that imports such an entry, directly or through another file, never
 * finishes loading either, as its code runs only once the entry's has, and
 * held every call to every module for good. The build doesn't know which
 * modules import the entry, so a call to a value of one still loading waits
 * for that module alone, with the entry's time limit: one that awaits
 * something of its own at top level still finishes, and its functions run
 * once it has, as they did before, so one that reads a binding set below the
 * `await` finds it.
 */
export const markAppEntryBootstrapped = (run?: ɵModuleRun): void => {
  if (isSupersededRun(run)) return;
  appEntryHasBootstrapped = true;
  entryBootstrapped?.();
};

/**
 * How long a call to a value the app's entry, or another module still
 * loading, hasn't defined yet waits for it, once the entry has bootstrapped:
 * see {@link afterAppEntryDefines}.
 */
export const APP_ENTRY_DEFINE_TIMEOUT_MS = 10_000;

/** The calls held for each value a module hasn't defined yet, by ID. */
const awaitingDefinition = new Map<string, Set<() => void>>();

/**
 * Runs `run` once the module that defines the value with `id` can give it,
 * when that module is still loading past the app's `bootstrapApplication()`
 * call: the app's entry, or any other module still loading then. Otherwise
 * at once.
 *
 * Calls stop waiting for the modules when the entry bootstraps (see
 * {@link markAppEntryBootstrapped}), as one that awaits its bootstrap never
 * finishes loading here, nor does any module that imports it. One that doesn't
 * await it, then awaits something else and only then defines a background
 * function, still defines it (issue #1494): a call that arrives in that gap
 * waits for it rather than failing to find it. Any other module that awaits
 * something of its own at top level still finishes loading, and a call to one
 * of its values waits for that, as a function it defined above the `await`
 * may read what it sets up below.
 *
 * It waits until the value is defined (for the entry) or its module finishes
 * loading, or {@link APP_ENTRY_DEFINE_TIMEOUT_MS} passes, then runs. A value that never
 * gets defined, such as one below an awaited bootstrap, or in a module that
 * imports an entry that awaits it, which never run here, still fails, and the
 * error explains why (see {@link describeBackgroundModuleOf}).
 *
 * @param id - The value's cross-thread ID.
 * @param isDefined - Whether this thread has the value now.
 * @param run - Runs the call.
 */
export const afterAppEntryDefines = <T>(
  id: string,
  isDefined: () => boolean,
  run: () => T,
): T | Promise<T> => {
  const state = stateOf(id);
  const loading = state?.loading;
  if (!loading) return run();
  // The entry's values run once defined: one that awaits its bootstrap never
  // finishes loading here. Another module's wait for its whole module, which
  // may still set up below an `await` what a function it defined above reads,
  // as calls waited for every module to load before the entry bootstrapped.
  const untilDefined = state.appEntry;
  if (untilDefined && isDefined()) return run();
  return new Promise<T>((resolve, reject) => {
    const proceed = (timedOut = false): void => {
      clearTimeout(timer);
      loading.delete(proceed);
      const waiting = awaitingDefinition.get(id);
      waiting?.delete(proceed);
      if (waiting?.size === 0) awaitingDefinition.delete(id);
      // Another module that defined the value but is still loading may not
      // have set up below its `await` what the value needs: the call fails
      // rather than run it half set up. One it never defined fails in run(),
      // with the error a value that isn't there gets.
      if (timedOut && !untilDefined && isDefined()) {
        reject(
          new Error(
            `[angular-lynx] ${id} isn't ready.${describeUnsettled(state)}`,
          ),
        );
        return;
      }
      try {
        resolve(run());
      } catch (error) {
        reject(error);
      }
    };
    const timer = setTimeout(() => proceed(true), APP_ENTRY_DEFINE_TIMEOUT_MS);
    loading.add(proceed);
    if (!untilDefined) return;
    let waiting = awaitingDefinition.get(id);
    if (!waiting) {
      waiting = new Set();
      awaitingDefinition.set(id, waiting);
    }
    waiting.add(proceed);
  });
};

/**
 * The latest round's load of the module that defines the value with `id`, as
 * a token to compare: each round loads each module anew, so the token changes
 * when a hot update starts a round. A background call compares the tokens it
 * saw as it started waiting with these as it ends, and starts over when a
 * round has started meanwhile (runBackgroundCall in global-callbacks.ts).
 * `undefined` for a value no module the entry loads defines.
 */
export const backgroundModuleRoundOf = (id: string): object | undefined =>
  stateOf(id);

/**
 * One run of a module's code: the module's `import.meta.webpackHot`, which
 * the build passes to each module-level `backgroundFn()`,
 * `createMainThreadRef()` and `new MainThreadRef()` on the background thread
 * of a development build with hot updates (cross-thread-transform.ts in the
 * build plugin), and to its `bootstrapApplication()` calls (hot-updates.ts
 * there). Webpack gives each run of a module an object of its own, and when a
 * hot update replaces the module, it runs the object's dispose handlers, then
 * sets its `active` to `false`, before it runs the updated modules.
 *
 * The values a module defines live in maps every run shares, under IDs from
 * the file and the call's place, so an update's run of a module defines its
 * values under the IDs its last run used. The run tells the two apart (issue
 * #1591): see {@link isSupersededRun} and {@link noteBackgroundValueRun}.
 */
export type ɵModuleRun = {
  readonly active: boolean;
  dispose(callback: () => void): void;
};

/** The run that defined each value, by ID, for the values a run was given for. */
const runOfValue = new Map<string, ɵModuleRun>();

/**
 * Whether `run` is a module's run that a hot update has replaced. Such a run
 * can still be running: one paused at a top-level `await` resumes after the
 * update, and may then define a value or call `bootstrapApplication()`. Its
 * value would take the ID of the one the update's run defined, and its
 * bootstrap would end the wait for the updated entry's (see
 * {@link markAppEntryBootstrapped}), so neither counts.
 */
export const isSupersededRun = (run: ɵModuleRun | undefined): boolean =>
  run?.active === false;

/**
 * Records that `run` defined the value with `id`, and takes the value away
 * with `forget` once a hot update replaces the module, unless a later run has
 * defined it since.
 *
 * Without this, the value stayed under its ID after the update, and a call
 * found it: when the module's new code failed to load on the background
 * thread, or hadn't yet defined the value, the call ran the old code and
 * reported success, and a write to an old ref's `current` reached nothing.
 * Now the call finds nothing, and fails with why: the module failed to load
 * (see {@link describeBackgroundModuleOf}), or it waits for the new value as
 * it would on the first load.
 *
 * @param id - The value's cross-thread ID.
 * @param run - The run that defined it, if the build passed one.
 * @param forget - Takes the value out of its map.
 */
export const noteBackgroundValueRun = (
  id: string,
  run: ɵModuleRun | undefined,
  forget: () => void,
): void => {
  if (!run) {
    runOfValue.delete(id);
    return;
  }
  runOfValue.set(id, run);
  run.dispose(() => {
    if (runOfValue.get(id) !== run) return;
    runOfValue.delete(id);
    forget();
  });
};

/**
 * Runs the calls held for the value with `id`, now that this thread has it.
 * `registerWorklet` calls it for each function it registers, and
 * `MainThreadRef` for each ref the build gave an ID, which a call may be
 * waiting for as an argument (issue #1522).
 *
 * They run in a microtask, once the code defining the value has run on to its
 * next `await` or its end. `registerWorklet` runs inside the
 * `backgroundFn(...)` expression, before the statements below it: a function
 * that reads a `const` declared further down, or a `MainThreadRef` created
 * there, would find it uninitialized if it ran now, though a call arriving
 * after the module loaded finds it.
 */
export const noteBackgroundValueDefined = (id: string): void => {
  if (!awaitingDefinition.has(id)) return;
  queueMicrotask(() => {
    // The timeout or the entry's end may have run them meanwhile.
    const waiting = awaitingDefinition.get(id);
    if (!waiting) return;
    // Each takes itself out of the set, which a Set's iterator allows.
    for (const proceed of waiting) proceed();
  });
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
  // Once the app's entry bootstraps, calls stop waiting for any module, and
  // wait instead for the values of the ones still loading (see
  // markAppEntryBootstrapped). The flag covers a module whose load starts
  // after that, which an entry bootstrapping as its import() is called allows,
  // and every module of a round that starts after the entry bootstrapped in
  // an earlier one.
  const states: ModuleState[] = [];
  let hasBootstrapped = appEntryHasBootstrapped;
  const bootstrapped = new Promise<void>((resolve) => {
    if (hasBootstrapped) resolve();
    entryBootstrapped = () => {
      hasBootstrapped = true;
      for (const state of states) {
        if (!state.settled) state.loading ??= new Set();
      }
      resolve();
    };
  });
  const loads = list.map(([key, file, load, appEntry = false]) => {
    const state: ModuleState = { file, appEntry };
    if (appEntry || hasBootstrapped) state.loading = new Set();
    states.push(state);
    // A hot update runs the entry again, and a module that failed may load
    // now: the newest attempt is the one to report.
    modules.set(key, state);
    const loaded = load()
      .catch((error: unknown) => {
        state.error = error;
        try {
          reportFailedModule(file, error);
        } catch {
          // A reporter that throws must not reject the round: calls wait on it
          // (afterBackgroundModulesLoad), and would all fail with its error.
        }
      })
      .then(() => {
        // Whatever the module defines is there now: the calls still held for
        // one of its values run, and find it or fail.
        state.settled = true;
        const held = state.loading;
        delete state.loading;
        for (const proceed of held ?? []) proceed();
      });
    return Promise.race([loaded, bootstrapped]);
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

/**
 * The state of the module that defines the value with `id`, if the entry
 * loaded it. The runtime's own fallback IDs ('__angular_bg_0') have no key.
 */
const stateOf = (id: string): ModuleState | undefined => {
  const colon = id.indexOf(':');
  return colon < 0 ? undefined : modules.get(id.slice(0, colon));
};

/**
 * Why a module other than the app's entry hadn't finished loading when a call
 * that waited for it gave up.
 *
 * Only the entry bootstraps, so the module was still loading when it did.
 * The build doesn't know whether it imports the entry, which keeps it from
 * ever loading here, so the text names both reasons.
 */
const describeUnsettled = (state: ModuleState): string =>
  ` It's defined in ${state.file}, which hadn't finished loading on the ` +
  `background thread after the call waited ` +
  `${APP_ENTRY_DEFINE_TIMEOUT_MS / 1000} seconds for it, since the app's ` +
  `entry called bootstrapApplication(). A module that imports the app's ` +
  `entry, directly or through another file, never runs on that thread when ` +
  `the entry awaits bootstrapApplication(), whose promise never settles ` +
  `there: move what it imports from the entry into a file of its own. ` +
  `Otherwise, a top-level await in it, or in a file it imports, hasn't ` +
  `settled, and a call doesn't run what it defines before it has.`;

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/**
 * What this thread knows about the module that defines the value with `id`, a
 * cross-thread ID such as `3f9a1c2b7d:0`, for the error of a call that found
 * nothing under it. Empty when no module the entry loaded has its key: an ID
 * the build didn't give, or one from the main thread's own worklets.
 */
export const describeBackgroundModuleOf = (id: string): string => {
  const state = stateOf(id);
  if (!state) return '';
  if (state.loading) {
    // The call waited for it (afterAppEntryDefines) until it timed out. The
    // wait starts once the call may run (afterBackgroundModulesLoad), which
    // can be later than its arrival, so the text doesn't count from that.
    if (!state.appEntry) return describeUnsettled(state);
    return (
      ` It's defined in ${state.file}, which hadn't defined it on the ` +
      `background thread after the call waited ` +
      `${APP_ENTRY_DEFINE_TIMEOUT_MS / 1000} seconds for it: it has called ` +
      `bootstrapApplication() but not ` +
      `finished loading there. Code below an awaited bootstrapApplication() ` +
      `never runs on that thread, where its promise never settles: create ` +
      `background functions and MainThreadRefs above the ` +
      `bootstrapApplication() call.`
    );
  }
  if ('error' in state) {
    return (
      ` It's defined in ${state.file}, which failed to load on the ` +
      `background thread (${describeError(state.error)}): see the error ` +
      `logged when the app started.`
    );
  }
  return ` It's defined in ${state.file}.`;
};
