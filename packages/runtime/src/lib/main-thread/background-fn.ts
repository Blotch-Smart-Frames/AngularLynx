import {
  isSupersededRun,
  noteBackgroundValueRun,
  type ɵModuleRun,
} from '../background-modules';
import { MAY_BE_TESTING, testingEnvironment } from '../testing-environment';
import { __workletMap } from '../worklet-bridge';

/**
 * The main thread calls a background function by its `_wkltId`, and the
 * background thread finds the function it registered under the same ID. A
 * module that calls backgroundFn() at module level runs on both threads: the
 * background thread's entry imports every such module at startup
 * (background-entry.ts in the build plugin). The build gives each such call an
 * ID from its file and position (cross-thread-transform.ts there), which
 * matches on both threads whatever order their modules load in.
 *
 * A call the build doesn't tag, such as one inside a function, takes the next
 * '__angular_bg_N' instead. That only matches if both threads make the same
 * calls in the same order, and Angular code such as a constructor runs on the
 * main thread only, so its handle reaches no function.
 */
let nextBgWorkletId = 0;

/**
 * Type definition for background function handles used by {@link backgroundFn}.
 */
export type BackgroundFnHandle<
  TArgs extends unknown[] = unknown[],
  TReturn = unknown,
> = {
  readonly _wkltId: string;
  readonly _workletType: 'background';
  readonly __isBackgroundFn: true;
  readonly __args?: TArgs;
  readonly __return?: TReturn;
};

/**
 * Registers `fn` on the background thread and returns a handle that
 * `runOnBackground()` calls it with from the main thread.
 *
 * @param fn - The function to run on the background thread.
 * @param id - Set by the build for a module-level call, so the handle has the
 *   same ID on both threads. Don't pass it yourself.
 * @param run - Set by the build on the background thread of a development
 *   build with hot updates: the run of the module that makes the call (see
 *   {@link ɵModuleRun}). Don't pass it yourself.
 * @returns The handle.
 */
export const backgroundFn = <TArgs extends unknown[], TReturn>(
  fn: (...args: TArgs) => TReturn,
  id?: string,
  run?: ɵModuleRun,
): BackgroundFnHandle<TArgs, TReturn> => {
  const workletId = id ?? '__angular_bg_' + nextBgWorkletId++;

  // The testing library's environment emulates both threads in one realm, and
  // a spec's modules load once, on its main thread, so the function is
  // registered there too: the environment's background thread shares the
  // registry, and answers runOnBackground() from it (issue #467). Under
  // `ng test`, a module the background thread loads also loads in a realm of
  // its own, which answers for its functions instead (issue #1276); this copy
  // answers for the rest, such as a spec's own.
  //
  // A run a hot update has replaced registers nothing: it's one that resumed
  // from a top-level `await` after the update, and its function would take
  // the place of the updated module's (issue #1591). The update takes the
  // function a run registered away with the run, so a call can't run the old
  // code once the module has changed, such as when its new code fails to load.
  if (
    (!__MAIN_THREAD__ || (MAY_BE_TESTING && testingEnvironment())) &&
    !isSupersededRun(run)
  ) {
    noteBackgroundValueRun(workletId, run, () => {
      delete __workletMap[workletId];
    });
    globalThis.registerWorklet('background', workletId, fn);
  }

  return {
    _wkltId: workletId,
    _workletType: 'background',
    __isBackgroundFn: true,
  } as BackgroundFnHandle<TArgs, TReturn>;
};
