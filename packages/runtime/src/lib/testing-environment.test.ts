import { afterEach, describe, expect, it, vi } from 'vitest';

const env = {
  backgroundThread: {
    globalThis: { lynx: { getCoreContext: () => ({}) } },
  },
};

/**
 * Loads the module afresh, as a bundle does with the flag in place.
 */
const load = async () => {
  vi.resetModules();
  return import('./testing-environment');
};

describe('testing environment', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('may be testing in a test, where nothing defines the flag', async () => {
    vi.stubGlobal('lynxTestingEnv', env);
    const { MAY_BE_TESTING, testingEnvironment } = await load();

    expect(MAY_BE_TESTING).toBe(true);
    expect(testingEnvironment()).toBe(env);
  });

  it('may be testing while the flag is true', async () => {
    vi.stubGlobal('__LYNX_TESTING_ENV__', true);

    expect((await load()).MAY_BE_TESTING).toBe(true);
  });

  it("isn't testing in an app's bundle, where the build defines the flag false", async () => {
    vi.stubGlobal('__LYNX_TESTING_ENV__', false);

    expect((await load()).MAY_BE_TESTING).toBe(false);
  });

  it('finds no environment outside one', async () => {
    expect((await load()).testingEnvironment()).toBeUndefined();
  });
});
