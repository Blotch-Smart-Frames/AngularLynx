import {
  afterAppEntryDefines,
  afterBackgroundModulesLoad,
  describeBackgroundModuleOf,
  backgroundModuleRoundOf,
  noteBackgroundValueDefined,
} from './background-modules';
import {
  applyGlobalDataUpdate,
  applyInitDataUpdate,
} from './data-flow/host-updates';
import {
  runLynxEvent,
  runNativeEvent,
} from './lynx-element/event-registration';
import { ssrEncode, ssrHydrate } from './ssr/ssr-callbacks';
import {
  __mainThreadRefMap,
  __pendingResolvers,
  __workletMap,
  answerCall,
  nextResolveId,
  refIdsIn,
  restoreRefs,
  transformParams,
} from './worklet-bridge';
import { MAY_BE_TESTING, testingEnvironment } from './testing-environment';

/**
 * Calls the worklet registered as `id` on this thread. A missing one throws,
 * which a cross-thread call sends back as its error: resolving `undefined`
 * would hide an ID that differs between the threads, such as a worklet
 * defined inside a function instead of at module level.
 *
 * The ID is a hash, so the error also names the file that defines it when the
 * background entry loaded that file, and says whether it failed to load there
 * (issue #1169): a module that throws on the background thread leaves its
 * functions unregistered, and the hash alone pointed nowhere near the cause.
 */
const findWorklet = (id: string, kind: string): Function => {
  const fn = __workletMap[id];
  if (!fn) {
    // Only the background thread's entry loads modules to describe, so the
    // main thread's script leaves the description out (issue #707). Tests
    // run both threads in one realm.
    const where =
      !__MAIN_THREAD__ || MAY_BE_TESTING ? describeBackgroundModuleOf(id) : '';
    throw new Error(`[angular-lynx] ${kind} not found: ${id}.${where}`);
  }
  return fn;
};

const callWorklet = (id: string, args: unknown[], kind: string): unknown =>
  findWorklet(id, kind)(...args);

/**
 * The IDs the build gave the MainThreadRefs among a background call's
 * arguments: the module-level refs, which the background thread creates too,
 * so the call can wait for them.
 *
 * A numbered ref fails the call instead (issue #1587). The build gives a ref
 * its ID only where `createMainThreadRef()` or `new MainThreadRef()` is called
 * by name at module level (cross-thread-transform.ts in the build plugin), so
 * a numbered one exists only on the main thread, and nothing it waits for
 * will create it. Running the call gave the function the ref's marker, where
 * a write to `current` changed nothing, or the unrelated ref the background
 * thread numbered the same: each thread counts from 0.
 */
const moduleRefIdsOf = (params: unknown[]): string[] => {
  const ids = refIdsIn(params);
  const numbered = ids.find((ref) => typeof ref === 'number');
  if (numbered !== undefined) {
    throw new Error(
      `[angular-lynx] MainThreadRef not found on the background thread: ` +
        `${numbered}. Only the main thread has it: the build gives a ref an ` +
        `ID both threads share only where createMainThreadRef() or new ` +
        `MainThreadRef() is called by name at module level, so a ref created ` +
        `in a component or a service, or through an alias of either, has ` +
        `none. Create it that way, next to the functions that use it.`,
    );
  }
  return ids.filter((ref): ref is string => typeof ref === 'string');
};

/**
 * Runs the background function `id` with `params` once this thread has it and
 * each module-level MainThreadRef among the arguments: at once when it has
 * them all, or when none can still come.
 *
 * The app's entry counts as loaded once it bootstraps, so a function it
 * defines further down may still be on its way (issue #1494). So may a ref it
 * creates: the background thread swaps each ref's `{ _wvid }` marker for its
 * own copy (restoreRefs), and a call that arrived before the copy ran with the
 * marker, where a write to `current` changed nothing and the call still
 * reported success (issue #1522). So the call waits for the function and each
 * ref (afterAppEntryDefines), then fails, naming the one that never came,
 * rather than running without it.
 *
 * The waits run side by side, so the call waits once, not once per value:
 * each ends when its value is defined, the entry finishes loading, or the
 * same timeout passes. A missing function fails as soon as its own wait ends,
 * without waiting on the refs'. It's looked up again after the waits, so a hot
 * update that runs the entry again during them gives the call the new
 * function along with the new refs.
 *
 * `refIds` are the module-level refs among the arguments (moduleRefIdsOf).
 * `readmit` passes a start-over back through the hot update client's gate
 * (see HotUpdateHooks), which admitted the call when it arrived.
 */
const runBackgroundCall = (
  id: string,
  params: unknown[],
  refIds: string[],
  readmit: (start: () => unknown) => unknown,
): unknown => {
  const ids = [id, ...refIds];
  const rounds = ids.map(backgroundModuleRoundOf);
  // The function's wait checks for it as it ends, so a missing one fails
  // then, at once when it isn't on its way, rather than after the refs'
  // waits: Promise.all rejects as soon as it does. The refs' waits end
  // without throwing, so none rejects unheard; run() checks them.
  const fnWait = afterAppEntryDefines(
    id,
    () => id in __workletMap,
    () => {
      findWorklet(id, 'Background function');
    },
  );
  const isRef = (ref: string): boolean => ref in __mainThreadRefMap;
  const held = [
    fnWait,
    ...refIds.map((ref) =>
      afterAppEntryDefines(
        ref,
        () => isRef(ref),
        () => undefined,
      ),
    ),
  ].filter((wait) => wait instanceof Promise);
  /**
   * A hot update can start a round while the call waits, such as for a ref
   * it's passed or a module's top-level `await`, and run one of the modules
   * it waits for again, or replace the entry, which holds the round until it
   * bootstraps again. Then neither how the call's waits ended nor what's
   * registered under its IDs says whether the new round is ready, so the
   * call starts over, as if it had just arrived: from the wait for the
   * modules to load (afterBackgroundModulesLoad), which holds it until that
   * round's entry bootstraps or its modules settle, then waits for each module
   * again. Only for a round newer than the one the call waited for: a ref
   * whose wait timed out in that one reaches its error below. Each start
   * records the rounds it sees, so this ends once no round starts.
   *
   * The round may be a hot update's that the main thread hasn't applied yet,
   * so the start-over goes back through the gate that admitted the call
   * (issue #1592): it would otherwise run the edited function before the
   * update reaches the main thread, or after it fell back to a reload.
   */
  const roundChanged = (): boolean =>
    ids.some((value, i) => backgroundModuleRoundOf(value) !== rounds[i]);
  const startOver = (): unknown =>
    readmit(() =>
      afterBackgroundModulesLoad(() =>
        runBackgroundCall(id, params, refIds, readmit),
      ),
    );
  const run = (): unknown => {
    if (roundChanged()) return startOver();
    const fn = findWorklet(id, 'Background function');
    const missing = refIds.find((ref) => !isRef(ref));
    if (missing !== undefined) {
      throw new Error(
        `[angular-lynx] MainThreadRef not found on the background thread: ` +
          `${missing}.${describeBackgroundModuleOf(missing)}`,
      );
    }
    return fn(...params.map(restoreRefs));
  };
  // A wait that gave up in an old round, such as at its time limit, doesn't
  // decide a call that a newer round may answer.
  return held.length > 0
    ? Promise.all(held).then(run, (error: unknown) => {
        if (roundChanged()) return startOver();
        throw error;
      })
    : run();
};

/**
 * Global callbacks the Lynx engine (and our own DI-instantiated services) invoke
 * by name. Grouped here — separate from bootstrapApplication and the environment
 * polyfills — because they share the worklet registry from worklet-bridge.ts and
 * are all installed as module-load side effects: the engine may call any of them
 * before Angular's bootstrap resolves. Imported for its side effects; only
 * `pageReady` is re-exported (bootstrapApplication awaits it).
 */

/** Resolves pageReady; renderPage (below) calls it. */
let resolvePageReady: () => void;

/**
 * Resolves when the Lynx engine signals the page is ready to render.
 * `renderPage` (below) resolves it; bootstrapApplication awaits it on the main
 * thread before handing control to Angular.
 *
 * A promise, because it settles once and stays settled: the engine calls
 * renderPage once per page, and a hot update can bootstrap the app again
 * after that. That includes after a first bootstrap that failed, which leaves
 * no app to tell a re-bootstrap from a first boot by. Its await resumes in the
 * microtask renderPage queues, so the first frame is still built in
 * renderPage's turn.
 */
export const pageReady = new Promise<void>((resolve) => {
  resolvePageReady = resolve;
});

/**
 * Lynx lifecycle callbacks. The engine calls these globals at specific points:
 * - renderPage: called once when the page is ready to render, with the page's
 *   InitData. On the main thread, bootstrapApplication() awaits this before
 *   calling Angular's bootstrap.
 * - updatePage: called when the host app sends updated InitData.
 * - updateGlobalProps: called when the host app changes the GlobalData.
 * - processData: called before data delivery for transformation. Overridden by
 *   registerDataProcessors() if the app needs custom data processing.
 *
 * The engine calls renderPage, updatePage and updateGlobalProps on the main
 * thread only. The background thread hears about host updates through hooks
 * on lynx.getApp() instead (further down).
 *
 * Lynx stores InitData nowhere the app can read it, so the runtime keeps it as
 * `lynx.__initData`, where React Lynx keeps it and LynxInitData seeds from.
 * Each thread receives it differently: the main thread through renderPage(data)
 * (below), the background thread through the loadCard params (further down).
 */
// @ts-expect-error
globalThis.renderPage = (data?: Record<string, unknown>) => {
  if (typeof lynx !== 'undefined') {
    (lynx as any).__initData = data ?? {};
  }
  resolvePageReady();
};

// The main thread is where the UI is drawn, so its copy of LynxInitData must
// hear about updates. `resetPageData` is set when the host resets the data
// instead of updating it. React Lynx's updatePage merges the same way.
// @ts-expect-error
globalThis.updatePage = (
  data?: Record<string, unknown>,
  options?: { resetPageData?: boolean },
) => {
  if (typeof lynx !== 'undefined') {
    applyInitDataUpdate(data, !!options?.resetPageData);
  }
};

// Native Lynx calls this global unless an engine listener (below) is
// registered for the same event. Native has already set lynx.__globalProps
// to `data` by then; applyGlobalDataUpdate() sets it too, for the web.
(globalThis as any).updateGlobalProps = (data?: Record<string, unknown>) => {
  if (typeof lynx !== 'undefined') {
    applyGlobalDataUpdate(data);
  }
};

// @lynx-js/web-core never calls the updateGlobalProps global. It only
// dispatches `__UpdateGlobalProps` to listeners on lynx.getEngine(), with the
// call's arguments as `data`. Newer native engines do the same once a listener
// exists, instead of calling the global. Either way the update arrives once.
if (
  __MAIN_THREAD__ &&
  typeof lynx !== 'undefined' &&
  typeof (lynx as any).getEngine === 'function'
) {
  (lynx as any)
    .getEngine()
    .addEventListener('__UpdateGlobalProps', (event: { data?: unknown[] }) =>
      applyGlobalDataUpdate(event.data?.[0]),
    );
}

// The engine hands processData's return value to renderPage and to the
// background thread, so the default must pass the data through unchanged, as
// React Lynx's default processor does. Native Lynx falls back to the original
// data when the result isn't an object, but @lynx-js/web-core doesn't, so a
// no-op that returned undefined dropped every app's InitData on the web.
// @ts-expect-error
globalThis.processData = (data?: Record<string, unknown>) => data;

// The background thread gets no renderPage call. lynx-core keeps the params it
// loaded the page with on the app instead: `initData`, plus any `updateData`
// the host sent before the page loaded, which wins. React Lynx merges them the
// same way. `getApp` is checked because it's missing outside a real Lynx
// host, such as in unit tests.
if (
  !__MAIN_THREAD__ &&
  typeof lynx !== 'undefined' &&
  typeof (lynx as any).getApp === 'function'
) {
  const app = (lynx as any).getApp();
  const params = app._params;
  (lynx as any).__initData = { ...params?.initData, ...params?.updateData };

  /**
   * Host updates reach the background thread through the updateCardData and
   * updateGlobalProps hooks below, which lynx-core leaves for the framework to
   * define, as React Lynx does. Lynx emits no GlobalEventEmitter event for
   * them itself, so the hooks emit React Lynx's `onDataChanged` and
   * `onGlobalPropsChanged` through this, for app code that listens for them.
   */
  const emit = (eventName: string, args: unknown[]): void =>
    lynx.getJSModule?.('GlobalEventEmitter')?.emit?.(eventName, args);

  app.updateCardData = (
    data?: Record<string, unknown>,
    options?: { type?: number },
  ) => {
    // `__lynx_timing_flag` only marks the update for performance timing; it
    // isn't page data. React Lynx drops it too.
    const { __lynx_timing_flag: _timingFlag, ...patch } = data ?? {};
    // Type 1 is a reset (NativeUpdateDataType.RESET in React Lynx).
    applyInitDataUpdate(patch, options?.type === 1);
    emit('onDataChanged', [patch]);
  };
  app.updateGlobalProps = (data?: Record<string, unknown>) => {
    emit('onGlobalPropsChanged', [applyGlobalDataUpdate(data)]);
  };
}

// SSR (Instant First-Frame Rendering) callbacks — called by the Lynx engine
// to snapshot the element tree after the first render (encode) and to reconnect
// Angular to pre-existing native elements on subsequent loads (hydrate). The
// callback bodies live in ssr/ssr-callbacks.ts (unit-tested there); this only
// wires them onto the engine globals when SSR is enabled.
//
// Main thread only: the engine calls ssrHydrate on the main thread's VM
// (PageProxy in Lynx's core), where the element tree is, and React Lynx
// installs both from its main-thread entry. On the background thread the two
// assignments were side effects the minifier had to keep, and through them the
// runtime's element layer, event layer and opcode serializer stayed in the
// background script for nothing (issue #742).
if (__ENABLE_SSR__ && __MAIN_THREAD__) {
  (globalThis as any).ssrEncode = ssrEncode;
  (globalThis as any).ssrHydrate = ssrHydrate;
}

globalThis.registerWorklet = (
  _type: string,
  id: string,
  fn: Function,
): void => {
  __workletMap[id] = fn;
  // A call may be waiting for it: see afterAppEntryDefines. Only on the
  // background thread, or in a test, which runs both (issue #707).
  if (!__MAIN_THREAD__ || MAY_BE_TESTING) noteBackgroundValueDefined(id);
};

globalThis.__workletRefMap = __mainThreadRefMap;

/**
 * Runs a worklet: how Lynx hands an event to main-thread code (see
 * runWorklet below).
 */
const runWorklet = (ctx: unknown, params: unknown[]): unknown => {
  // Legacy path: direct function callbacks (existing event handlers registered
  // via __AddEvent with a raw function value).
  if (typeof ctx === 'function') {
    return ctx(...params);
  }
  // Direct main-thread function handle: `{ _fn }`. Fiber-arch gesture callbacks
  // MUST be objects, not raw functions — the native binding stores a callable
  // callback in GestureCallback.lepus_function_, but the fiber-arch dispatch
  // (touch_event_handler.cc TriggerFiberElementWorklet) only reads
  // lepus_object_, so a function callback is silently dropped and the gesture
  // never fires. The LynxGestureDetector directive therefore wraps each callback
  // as `{ _fn }` (an object → lands in lepus_object_); we unwrap it here. Params
  // are forwarded as-is (like the raw-function path) — the native engine already
  // passes plain event objects.
  if (
    ctx &&
    typeof ctx === 'object' &&
    typeof (ctx as any)._fn === 'function'
  ) {
    return (ctx as any)._fn(...params);
  }
  // Worklet context path: look up by _wkltId
  if (ctx && typeof ctx === 'object' && '_wkltId' in ctx) {
    const fn = __workletMap[(ctx as { _wkltId: string })._wkltId];
    if (fn) {
      const transformed = params.map(transformParams);
      return fn(...transformed);
    }
    if (__DEV__) {
      console.warn(
        `[angular-lynx] Worklet not found: ${(ctx as { _wkltId: string })._wkltId}`,
      );
    }
  }
  return undefined;
};

// Lynx for Web counts the events it's running, so an event's code that
// starts or stops listening to one doesn't change web-core's handlers in the
// middle of it (see addNativeEvent). iOS and Android mark the task they hand
// an event in, so a handler that event's code replaces isn't freed while
// Lynx still holds it (see runNativeEvent).
//
// Main thread only: Lynx calls runWorklet on the main thread's VM, where the
// events and the elements are, and React Lynx installs it from its
// main-thread worklet runtime. A background function comes in through
// listenForCalls() below instead. On the background thread the assignment
// kept MainThreadElement and LynxAnimation (transformParams wraps element
// handles in them) in the script for nothing (issue #717).
if (__MAIN_THREAD__) {
  // @ts-expect-error
  globalThis.runWorklet = (ctx: unknown, params: unknown[]) =>
    __WEB__
      ? runLynxEvent(() => runWorklet(ctx, params))
      : runNativeEvent(() => runWorklet(ctx, params));
}

const RUN_ON_BACKGROUND_EVENT = 'Lynx.Worklet.runOnBackground';
const RETURN_EVENT = 'Lynx.Worklet.BgFunctionCallRet';

type ThreadContext = {
  addEventListener(
    type: string,
    listener: (event: { data: string }) => void,
  ): void;
  dispatchEvent(event: { type: string; data: string }): void;
};

/**
 * The hooks the build plugin's hot update clients install in a development
 * build with hot updates (hmr-main-thread.js and hmr-background.js there).
 * Unset in any other build, where a call carries no build and runs at once.
 */
type HotUpdateHooks = {
  /** Main thread: the hash of the build it runs, `__webpack_hash__`. */
  __LYNX_ANGULAR_HOT_BUILD__?: () => string;
  /**
   * Background thread: runs a call from the main thread now, or holds it
   * while a hot update is half applied, and refuses it if the update falls
   * back to a reload (issue #1592). The background thread applies its half
   * of an update first, and until the main thread has applied its own, a call
   * from the old build would find the edited function and refs under the IDs
   * it names.
   */
  __LYNX_ANGULAR_ADMIT_CALL__?: (
    build: string,
    run: () => void,
    refuse: (reason: string) => void,
  ) => void;
};

const hotUpdateHooks = (): HotUpdateHooks => globalThis as HotUpdateHooks;

/** The contexts listening for runOnBackground() traffic, so none listens twice. */
const listeningContexts = new WeakSet<object>();

/**
 * Main thread: settles each runOnBackground() promise with the background
 * thread's reply, which arrives on getJSContext().
 */
const listenForReturns = (context: ThreadContext): void => {
  if (listeningContexts.has(context)) return;
  listeningContexts.add(context);
  context.addEventListener(RETURN_EVENT, (event) => {
    const { resolveId, returnValue, error } = JSON.parse(event.data);
    const resolver = __pendingResolvers[resolveId];
    if (resolver) {
      delete __pendingResolvers[resolveId];
      if (error) {
        resolver.reject(new Error(error));
      } else {
        resolver.resolve(returnValue);
      }
    }
  });
};

/**
 * Background thread: runs the main thread's runOnBackground() requests, which
 * arrive on getCoreContext(), and replies on the same context.
 *
 * The background thread reaches the main thread through getCoreContext(), not
 * getJSContext(): each thread talks to the *other* thread's context (see the
 * "RuntimeProxy API summary" in investigations/lynx-vs-web-differences.md, and
 * React Lynx's runtime/src/worklet/call/runOnBackground.ts). Listening on
 * getJSContext() here meant native runOnBackground() requests never arrived, so
 * main-thread code (every Angular event handler) could not reach
 * background-only APIs such as NativeModules.
 */
const listenForCalls = (context: ThreadContext): void => {
  if (listeningContexts.has(context)) return;
  listeningContexts.add(context);
  context.addEventListener(RUN_ON_BACKGROUND_EVENT, (event) => {
    const { worklet, params, resolveId, build } = JSON.parse(event.data);
    // `ng test` loads the modules the background thread loads in a realm of
    // their own too, with only that thread's globals, and the realm runs
    // their functions: so a file the background thread can't load fails
    // there, as it would on a device, and each function sees the background
    // thread's copy of its module (issue #1276). Any other function, such as
    // one a spec defines, still runs here.
    if (MAY_BE_TESTING) {
      const realm = testingEnvironment()?.backgroundRealm;
      if (realm?.owns(worklet._wkltId)) {
        realm.call(event.data);
        return;
      }
    }
    // answerCall awaits an async function, such as one that fetches, before
    // replying. The reply goes out on the context the call came in on, not
    // `lynx`'s at that moment: in the testing library's environment, `lynx`
    // is the main thread's again by the time an async function settles.
    // After the background entry's modules load (background-modules.ts):
    // the function, and any MainThreadRef among the arguments, may be defined
    // in one that hasn't run yet, or further down the app's entry
    // (runBackgroundCall). Inside answerCall, so a call whose arguments it
    // can't read still gets an answer.
    const id: string = worklet._wkltId;
    const send = (data: string) =>
      context.dispatchEvent({ type: RETURN_EVENT, data });
    /**
     * A call that starts over, when a hot update starts a round while it
     * waits (runBackgroundCall), asks the gate again, with the build it came
     * from. The gate is read then, not now: it's what decides that moment.
     */
    const readmit = (start: () => unknown): unknown => {
      const admitAgain = hotUpdateHooks().__LYNX_ANGULAR_ADMIT_CALL__;
      if (typeof build !== 'string' || !admitAgain) return start();
      return new Promise((resolve, reject) =>
        admitAgain(
          build,
          // A start that throws, for a function no round defines, rejects
          // rather than throwing into the gate.
          () => resolve(new Promise((settle) => settle(start()))),
          (reason) => reject(new Error(reason)),
        ),
      );
    };
    const run = () =>
      answerCall(
        resolveId,
        () => {
          // Read first, before any wait: arguments it can't read, or a
          // MainThreadRef no wait will bring (moduleRefIdsOf), fail the call
          // at once, and no wait is left to reject later with nothing
          // listening.
          const refIds = moduleRefIdsOf(params);
          return afterBackgroundModulesLoad(() =>
            runBackgroundCall(id, params, refIds, readmit),
          );
        },
        send,
      );
    // In a development build with hot updates, the hot update client decides
    // when a call may run: see HotUpdateHooks.
    const admit = hotUpdateHooks().__LYNX_ANGULAR_ADMIT_CALL__;
    if (typeof build === 'string' && admit) {
      admit(build, run, (error) => send(JSON.stringify({ resolveId, error })));
    } else {
      run();
    }
  });
};

/**
 * Listens on both threads' contexts in the testing library's environment,
 * when this runs in it, as background-call.ts does for its relay (#200).
 *
 * The environment emulates both threads in one realm, and the runtime loads
 * there once, on the main thread, so the background thread's half below never
 * ran, and a runOnBackground() call waited forever (issue #467). The
 * environment's reset() after each test gives both threads new contexts, so
 * this runs before each call rather than once.
 */
const listenInTestingEnvironment = (): void => {
  if (!MAY_BE_TESTING) return;
  const env = testingEnvironment();
  if (!env) return;
  listenForReturns((lynx as any).getJSContext());
  listenForCalls(env.backgroundThread.globalThis.lynx.getCoreContext());
};

// Cross-thread RPC: the main thread calls background functions with
// 'Lynx.Worklet.runOnBackground', and the background thread replies with
// 'Lynx.Worklet.BgFunctionCallRet'. resolveId ties each reply to its Promise.
// There's no call the other way: Angular runs on the main thread only, so
// LynxMainThread.runOnMainThread() runs its function in place (issue #81).
if (__MAIN_THREAD__) {
  try {
    if (typeof lynx !== 'undefined' && (lynx as any).getJSContext) {
      listenForReturns((lynx as any).getJSContext());
    }
  } catch {
    // lynx.getJSContext() may not be available in all environments
  }

  /**
   * Global runOnBackground — callable from main-thread worklet functions.
   * Dispatches a function call to the background thread and returns a Promise.
   */
  (globalThis as any).runOnBackground = (
    handle: { _wkltId: string },
    ...args: unknown[]
  ): Promise<unknown> => {
    const resolveId = nextResolveId();
    return new Promise((resolve, reject) => {
      __pendingResolvers[resolveId] = { resolve, reject };
      try {
        listenInTestingEnvironment();
        (lynx as any).getJSContext().dispatchEvent({
          type: RUN_ON_BACKGROUND_EVENT,
          data: JSON.stringify({
            worklet: { _wkltId: handle._wkltId },
            params: args,
            resolveId,
            // The build this thread runs, in a development build with hot
            // updates, so the background thread can hold a call from one it
            // has replaced (HotUpdateHooks). Left out of the JSON otherwise.
            build: hotUpdateHooks().__LYNX_ANGULAR_HOT_BUILD__?.(),
          }),
        });
      } catch (e) {
        delete __pendingResolvers[resolveId];
        reject(e);
      }
    });
  };
}

// Cross-thread RPC: the background thread runs the main thread's
// runOnBackground requests.
if (!__MAIN_THREAD__) {
  try {
    if (typeof lynx !== 'undefined' && (lynx as any).getCoreContext) {
      listenForCalls((lynx as any).getCoreContext());
    }
  } catch {
    // lynx.getCoreContext() may not be available in all environments
  }
}

/**
 * Synchronously invoke a registered worklet by its _wkltId with raw,
 * already-in-process args. Used by LynxMainThread.runOnMainThread(): Angular
 * code runs on the main thread, where the worklets are, so the call needs no
 * thread hop. The args never go through JSON, so refs and element handles are
 * still the real objects. Exposed as a global (rather than imported) because
 * the __workletMap is a module-load side-effect while LynxMainThread is
 * DI-instantiated later.
 */
globalThis.__lynxRunMainThreadWorklet = (
  wkltId: string,
  args: unknown[],
): unknown => callWorklet(wkltId, args, 'Main-thread worklet');
