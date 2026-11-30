type Thread = {
  readonly globalThis: { lynx: { __globalProps?: Record<string, unknown> } };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly mainThread: Thread;
  readonly backgroundThread: Thread;
};

/**
 * Changes one of the host's global props, as a shell does when what it sends
 * changes (the app leaves the screen, the phone goes offline): the runtime
 * hears it as it does on a phone, so change detection runs on its own.
 *
 * Each test starts with the environment's own props: its reset after each
 * test gives each thread a fresh `lynx`, and each `render()` a fresh root
 * injector that reads them again, so a change can't leak into the next test.
 *
 * @param name - The global prop, as the shells send it.
 * @param value - Its new value.
 * @param caller - The public function that called this, named in the error.
 * @throws Error outside the testing library's environment, or before the
 *   runtime has loaded.
 */
export const setGlobalProp = (
  name: string,
  value: unknown,
  caller: string,
): void => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const env = (globalThis as any).lynxTestingEnv as
    | TestingEnvironment
    | undefined;
  // The runtime's callback for the engine, which it puts on the global as it
  // loads: specs run on the main thread, whose globals the environment copies
  // there.
  const update = (globalThis as any).updateGlobalProps as
    | ((data: Record<string, unknown>) => void)
    | undefined;
  if (!env || typeof update !== 'function') {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs, and the runtime, which render() loads.`,
    );
  }
  // The background thread's props, as the engine keeps both threads'. The
  // environment gives each thread a `lynx`.
  const background = env.backgroundThread.globalThis.lynx;
  background.__globalProps = { ...background.__globalProps, [name]: value };
  // What the engine calls on the main thread, where the app runs, when the
  // host sends new global props: the runtime merges them and LynxGlobalData
  // hears them.
  update({ ...env.mainThread.globalThis.lynx.__globalProps, [name]: value });
};
