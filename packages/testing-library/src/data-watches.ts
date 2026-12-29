/** The shells' event for a change to data a module reads. */
const EVENT = 'angularLynxDataChange';

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: {
      readonly lynx: {
        getJSModule(name: string): {
          emit(event: string, args: readonly unknown[]): void;
        };
      };
    };
  };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

/**
 * What a fake module that reads the person's data has for its service's
 * `changes`: the watches the app has open, by id, each with the options the
 * service gives it.
 */
export type FakeWatches<Options = unknown> = {
  readonly watches: Map<number, Options>;
  watch(id: number, options: Options): void;
  unwatch(id: number): void;
};

/**
 * Makes a fake module's {@link FakeWatches}, to spread into it.
 */
export const fakeWatches = <Options = unknown>(): FakeWatches<Options> => ({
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
export const tellWatches = <Options>(
  name: string,
  module: FakeWatches<Options>,
  concerns: (options: Options) => boolean = () => true,
): void => {
  const env = (globalThis as unknown as { lynxTestingEnv: TestingEnvironment })
    .lynxTestingEnv;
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
