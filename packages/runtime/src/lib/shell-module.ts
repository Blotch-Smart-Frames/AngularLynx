import { callOnBackground } from './background-call';

/**
 * The native module of the apps `ng build --platform` makes (`ShellModule` in
 * `packages/native/templates`).
 */
const SHELL_MODULE = 'AngularLynxShell';

/** A module as main-thread code sees it (`lynx.module(name)`). */
type MainThreadModule = { invoke(method: string, ...args: unknown[]): unknown };

/**
 * Calls one of the shell's methods that takes nothing and returns nothing,
 * for the moments of a launch where a wait shows: the splash screen going,
 * and the app being fully drawn.
 *
 * It's called straight from Lynx's main thread, where Angular runs. Through
 * the background thread, where `NativeModules` lives, the call would wait for
 * whatever that thread is doing, and a launch is when it's busiest: it starts
 * its JavaScript engine, runs the app's bundle and fetches the first screen's
 * data.
 *
 * A host without main-thread modules gets the call through the background
 * thread, and one without the shell's module (Lynx Explorer, the web) rejects
 * it, which is ignored: it has nothing to tell.
 */
export const callShell = (
  method: 'hideSplashScreen' | 'reportFullyDrawn',
): void => {
  const module = shellModule();
  if (module) {
    try {
      module.invoke(method);
      return;
    } catch {
      // A shell from before the method: fall through, the background call is
      // rejected the same way, and ignored.
    }
  }
  callOnBackground('callModule', 'native', SHELL_MODULE, method, []).catch(
    () => {},
  );
};

/**
 * The shell's module as main-thread code calls it, which the shells allow
 * (`enableMTSModule`, for WebGL), or null where the host has no such thing.
 */
const shellModule = (): MainThreadModule | null => {
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return null;
  try {
    const module = (lynxGlobal.module as (name: string) => unknown)(
      SHELL_MODULE,
    ) as Partial<MainThreadModule> | undefined;
    return typeof module?.invoke === 'function'
      ? (module as MainThreadModule)
      : null;
  } catch {
    return null;
  }
};
