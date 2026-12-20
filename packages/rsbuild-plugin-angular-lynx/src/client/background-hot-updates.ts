import {
  type CheckRequest,
  type CheckResult,
  type FetchRequest,
  type FetchResult,
  formatError,
  HMR_CHECK,
  HMR_CHECK_RESULT,
  HMR_FETCH,
  HMR_FETCH_RESULT,
  HMR_RELOAD,
  type HotApi,
  listen,
  type ReloadRequest,
  send,
  type ThreadContext,
} from './hmr-protocol.js';

/**
 * How long the background thread waits for the main thread to apply an
 * update. A main thread without the client, or one stuck in a module that
 * never returns, would otherwise block every later update.
 */
export const MAIN_THREAD_TIMEOUT_MS = 60_000;

type Log = (level: 'info' | 'warning', message: string) => void;

/**
 * Lets a background call from the main thread run, or holds it while a hot
 * update is half applied: see {@link startBackgroundHotUpdates}. The runtime
 * calls it from its `runOnBackground()` listener (global-callbacks.ts), as
 * `globalThis.__LYNX_ANGULAR_ADMIT_CALL__`.
 *
 * @param build - The hash of the build the main thread ran when it made the
 *   call, which hmr-main-thread.js stamps on it.
 * @param run - Runs the call and replies to it.
 * @param refuse - Replies to the call with this error instead, without
 *   running it.
 */
export type AdmitCall = (
  build: string,
  run: () => void,
  refuse: (reason: string) => void,
) => void;

export type BackgroundHotUpdatesOptions = {
  /** The background thread's `import.meta.webpackHot`. */
  hot: HotApi;
  /** Where the dev transport announces each new build's hash. */
  emitter: {
    on(event: 'webpackHotUpdate', listener: (hash: string) => void): void;
  };
  /** The hash of the code the background thread runs, `__webpack_hash__`. */
  currentHash: () => string;
  /** Lynx's `getCoreContext()`, which reaches the main thread. */
  context: ThreadContext;
  fetch: (url: string) => Promise<{ status: number; text(): Promise<string> }>;
  /** Reloads the whole page, through Lynx DevTool. */
  reloadPage: () => void;
  log: Log;
  logApplyResult: (
    updatedModules: (string | number)[],
    renewedModules: (string | number)[],
  ) => void;
};

/**
 * Applies hot updates on both threads, replacing `@rspack/core/hot/dev-server`
 * on the background thread.
 *
 * Webpack's hot update client runs on the background thread, where the dev
 * server's connection is, and only updates the code there. But on Lynx the
 * app runs on the main thread, which has no network access of its own (its
 * `fetch` is the runtime's relay to this thread). So for each new
 * build this:
 *
 * 1. applies the update on the background thread, which registers the
 *    updated modules' background functions again;
 * 2. asks the main thread to apply its own half of the update (see
 *    main-thread-hot-updates.ts), and fetches the files it needs for it;
 * 3. falls back to a full page reload if either thread can't apply it, so the
 *    screen never keeps showing old code.
 *
 * The background thread goes first so that a background function the updated
 * app calls straight away is already the new one.
 *
 * Between the two halves, the main thread still runs the old build, and its
 * background calls name a function and its refs by IDs that a module keeps
 * across edits (cross-thread-transform.ts). Run then, a call from the old
 * build would run the edited function with the edited module's refs, and if
 * the main thread's half failed, a write it made, such as to storage, would
 * outlive the reload that throws the rest of that build away (issue #1592).
 * So the returned {@link AdmitCall} holds a call made on an older build than
 * this thread's until the main thread has applied its half, then runs it, or
 * refuses it if the update falls back to a reload. A call the updated main
 * thread makes carries the new hash and runs at once, which the main thread's
 * half may wait on: it waits for the updated app to bootstrap.
 *
 * @returns The gate for the main thread's background calls.
 */
export const startBackgroundHotUpdates = ({
  hot,
  emitter,
  currentHash,
  context,
  fetch,
  reloadPage,
  log,
  logApplyResult,
}: BackgroundHotUpdatesOptions): AdmitCall => {
  listen<FetchRequest>(context, HMR_FETCH, ({ id, url }) => {
    fetch(url)
      .then(async (response) => ({
        id,
        status: response.status,
        text: await response.text(),
      }))
      .catch((error: unknown) => ({ id, error: formatError(error) }))
      .then((result: FetchResult) => send(context, HMR_FETCH_RESULT, result));
  });

  const checks = new Map<number, (result: CheckResult) => void>();
  let nextCheckId = 0;
  listen<CheckResult>(context, HMR_CHECK_RESULT, (result) => {
    checks.get(result.id)?.(result);
  });

  const checkMainThread = (hash: string): Promise<CheckResult> => {
    const id = nextCheckId++;
    return new Promise<CheckResult>((resolve) => {
      const timer = setTimeout(
        () =>
          finish({
            id,
            ok: false,
            reason: `The main thread didn't apply the update within ${MAIN_THREAD_TIMEOUT_MS / 1000}s.`,
          }),
        MAIN_THREAD_TIMEOUT_MS,
      );
      const finish = (result: CheckResult) => {
        clearTimeout(timer);
        checks.delete(id);
        resolve(result);
      };
      checks.set(id, finish);
      send(context, HMR_CHECK, { id, hash } satisfies CheckRequest);
    });
  };

  // The calls held while an update is half applied, in the order they came.
  let held: Array<{ run: () => void; refuse: (reason: string) => void }> = [];
  // Whether an update is under way: from this thread's check until the main
  // thread has answered. Only then does a call from another build wait, so a
  // hash the two threads didn't share couldn't hold calls for good.
  let updating = false;
  // Set once the page is reloading, which throws the main thread's build
  // away: from then on no call runs, whatever its build. One from the build
  // this thread runs is refused too, since a check that failed with `abort` or
  // `fail` can leave this thread's modules part updated under the old hash.
  // Cleared once both threads apply a later update, in case the page didn't
  // reload: they run the same build again then.
  let reloading = false;

  /**
   * Ends the update in progress, and runs the calls it held.
   */
  const finishUpdate = () => {
    updating = false;
    const calls = held;
    held = [];
    for (const call of calls) call.run();
  };

  const fullReload = (reason: string) => {
    log('warning', '[HMR] Cannot apply update. Need to do a full reload!');
    log('warning', `[HMR] ${reason}`);
    // The held calls came from the build the reload replaces, so none runs.
    // They're refused rather than dropped in case the reload doesn't happen,
    // such as with no DevTool connection, so no caller waits forever.
    reloading = true;
    updating = false;
    const calls = held;
    held = [];
    for (const call of calls) call.refuse(refusal);
    reloadPage();
  };
  listen<ReloadRequest>(context, HMR_RELOAD, ({ reason }) =>
    fullReload(`Main thread: ${reason}`),
  );

  // The hash of the newest build the dev transport announced.
  let lastHash = '';
  let checking = false;
  const upToDate = () => lastHash.includes(currentHash());

  const check = async (): Promise<void> => {
    const hash = lastHash;
    updating = true;
    let updatedModules: (string | number)[] | null;
    try {
      updatedModules = await hot.check(true);
    } catch (error) {
      // `abort` and `fail` are terminal: this thread can never apply another
      // update, so only a reload brings it back. Other errors leave both
      // threads on the old build, which is still consistent.
      const status = hot.status();
      if (status === 'abort' || status === 'fail') {
        fullReload(formatError(error));
      } else {
        log('warning', `[HMR] Update failed: ${formatError(error)}`);
        finishUpdate();
      }
      return;
    }
    if (!updatedModules) {
      // Usually because the dev server restarted, so it doesn't have the
      // update from the hash this page runs.
      fullReload('Cannot find update.');
      return;
    }
    const mainThread = await checkMainThread(hash);
    if (!mainThread.ok) {
      fullReload(`Main thread: ${mainThread.reason}`);
      return;
    }
    // The main thread runs this thread's build now, so the calls it made on
    // the old one run with the code they'll run with from now on.
    reloading = false;
    finishUpdate();
    logApplyResult(updatedModules, updatedModules);
    if (!upToDate()) {
      await check();
      return;
    }
    log('info', '[HMR] App is up to date.');
  };

  emitter.on('webpackHotUpdate', (hash) => {
    lastHash = hash;
    if (upToDate() || checking || hot.status() !== 'idle') return;
    log('info', '[HMR] Checking for updates on the server...');
    checking = true;
    void check().finally(() => {
      checking = false;
    });
  });
  log('info', '[HMR] Waiting for update signal from WDS...');

  return (build, run, refuse) => {
    if (reloading) {
      refuse(refusal);
    } else if (build === currentHash()) {
      run();
    } else if (updating) {
      held.push({ run, refuse });
    } else {
      run();
    }
  };
};

/** The error a call held for an update that fell back to a reload gets. */
const refusal =
  "[HMR] The page is reloading for a hot update that couldn't be applied, so the main thread's call didn't run.";
