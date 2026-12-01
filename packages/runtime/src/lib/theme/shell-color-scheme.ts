import { callOnBackground } from '../background-call';
import type { LynxColorScheme } from './color-scheme';

/**
 * The native module of the apps `ng build --platform` makes (`ShellModule` in
 * `packages/native/templates`), whose `setColorScheme(scheme)` tells Lynx.
 */
const SHELL_MODULE = 'AngularLynxShell';

/** A module as main-thread code sees it (`lynx.module(name)`). */
type MainThreadModule = { invoke(method: string, ...args: unknown[]): unknown };

/**
 * What the shell was last told. The shell starts at `'system'`, and goes back
 * to it whenever it loads the bundle again, as a development build does after
 * every edit, so a new app starts from `'system'` too.
 */
let told: LynxColorScheme = 'system';

/**
 * Tells the shell the app's choice, so Lynx answers `prefers-color-scheme`
 * in the media queries it evaluates itself (one that combines the color
 * scheme with another condition, which the build leaves to Lynx) with the
 * appearance the app is drawn in. The shells give Lynx the phone's appearance
 * themselves, from before the first frame and on every switch: with
 * `'light'` or `'dark'` they give it the app's instead, until it's
 * `'system'` again.
 *
 * Only a change is sent, so an app that follows the phone never calls the
 * shell. It goes straight to the shell's module from Lynx's main thread,
 * where Angular runs, or through the background thread in a host without
 * main-thread modules. Lynx Explorer, the web and tests have no shell to
 * tell, and there it does nothing.
 */
export const tellShellColorScheme = (scheme: LynxColorScheme): void => {
  if (scheme === told) return;
  told = scheme;
  if ((globalThis as { lynxTestingEnv?: unknown }).lynxTestingEnv) return;
  const module = shellModule();
  if (module) {
    try {
      module.invoke('setColorScheme', scheme);
      return;
    } catch {
      // A shell from before setColorScheme: the background call is rejected
      // the same way, and ignored.
    }
  }
  callOnBackground('callModule', 'native', SHELL_MODULE, 'setColorScheme', [
    scheme,
  ]).catch(() => {});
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

/** Lets a test start from `'system'`, as a new app does. */
export const resetShellColorSchemeForTesting = (): void => {
  told = 'system';
};
