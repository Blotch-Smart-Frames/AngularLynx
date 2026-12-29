/** The shells' event for a change to data a module reads. */
const EVENT = 'angularLynxDataChange';

/**
 * What a fake module that reads the person's data has for its service's
 * `changes`: the watches the app has open, by id.
 */
export type FakeWatches = {
  readonly watches: Map<number, unknown>;
  watch(id: number, options?: unknown): void;
  unwatch(id: number): void;
};

/**
 * Makes a fake module's {@link FakeWatches}, to spread into it.
 */
export const fakeWatches = (): FakeWatches => ({
  watches: new Map(),
  watch(id, options) {
    this.watches.set(id, options);
  },
  unwatch(id) {
    this.watches.delete(id);
  },
});

/**
 * Tells the app that the data the fake `module` reads has changed, as the
 * shells do, for each watch whose options `concerns` picks. It arrives on the
 * background thread, whose listener calls the app's on the main thread, so
 * it's sent from there.
 */
export const tellWatches = (
  name: string,
  module: FakeWatches,
  concerns: (options: any) => boolean = () => true,
): void => {
  const env = (globalThis as any).lynxTestingEnv;
  for (const [id, options] of Array.from(module.watches)) {
    if (!concerns(options)) continue;
    env.switchToBackgroundThread();
    try {
      env.backgroundThread.globalThis.lynx
        .getJSModule('GlobalEventEmitter')
        .emit(EVENT, [{ module: name, id }]);
    } finally {
      env.switchToMainThread();
    }
  }
};
