/**
 * Whether this host has the native button that goes with `moduleName`, one of
 * the shells' modules: a shell registers the element with its module, so the
 * module answering for it on the main thread, where Angular runs, means the
 * element is there. Lynx gives a host without the module (Lynx Explorer, or
 * an app built without the feature) no module, or one whose calls answer
 * nothing. On Android an element nothing is registered for stops the
 * elements after it rendering, so nothing may be made on a guess.
 *
 * Asked for each button rather than once: buttons are few, and the testing
 * library takes modules away and back between tests.
 */
export const shellHasButton = (moduleName: string): boolean => {
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return false;
  try {
    const module = (
      lynxGlobal.module as (
        name: string,
      ) => { invoke?: (method: string) => unknown } | undefined
    )(moduleName);
    if (typeof module?.invoke !== 'function') return false;
    const answer = module.invoke('button') as { available?: unknown } | null;
    return answer?.available === true;
  } catch {
    return false;
  }
};
