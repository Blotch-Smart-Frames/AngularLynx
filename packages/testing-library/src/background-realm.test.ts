/**
 * `ng test`'s background realm (issue #1276): the modules the background
 * thread loads run with only that thread's globals, and the calls to their
 * functions run there.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backgroundFn } from '@blotch/angular-lynx';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  BACKGROUND_REALM_VARIABLE,
  type BackgroundRealm,
  backgroundRealmFromBuilder,
  createBackgroundRealm,
  registerPackageHooks,
} from './background-realm.js';

const env = () => (globalThis as any).lynxTestingEnv;

let directory: string;
beforeAll(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-realm-'));
});
afterAll(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});
afterEach(() => {
  env().backgroundRealm = undefined;
  delete process.env[BACKGROUND_REALM_VARIABLE];
  vi.useRealTimers();
});

let scripts = 0;
/**
 * Writes a realm script, and makes it the environment's realm.
 */
const useRealm = (
  code: string,
  keys: string[] = ['realm'],
): BackgroundRealm => {
  const script = path.join(directory, `script-${scripts++}.js`);
  fs.writeFileSync(script, code);
  const realm = createBackgroundRealm({ script, keys }, env())!;
  env().backgroundRealm = realm;
  return realm;
};

/**
 * A realm script that answers runOnBackground() as the runtime does, by
 * running `answer` with the call's arguments.
 */
const answering = (answer: string) => `
lynx.getCoreContext().addEventListener('Lynx.Worklet.runOnBackground', (event) => {
  const { params, resolveId } = JSON.parse(event.data);
  Promise.resolve((${answer})(...params)).then((returnValue) => {
    lynx.getCoreContext().dispatchEvent({
      type: 'Lynx.Worklet.BgFunctionCallRet',
      data: JSON.stringify({ resolveId, returnValue }),
    });
  });
});
`;

const call = (id: string, ...args: unknown[]): Promise<any> =>
  runOnBackground({ _wkltId: id } as never, ...(args as never[]));

describe('the background realm', () => {
  it('runs with the background thread’s globals and not the main thread’s', async () => {
    useRealm(
      answering(`() => ({
        thread: __MAIN_THREAD__ ? 'main' : 'background',
        createView: typeof __CreateView,
        document: typeof document,
        window: typeof window,
        performance: typeof performance,
        queueMicrotask: typeof queueMicrotask,
        nativeModules: typeof NativeModules,
        systemInfo: SystemInfo.platform,
        timers: [typeof setTimeout, typeof setInterval, typeof fetch],
      })`),
    );

    await expect(call('realm:0')).resolves.toEqual({
      thread: 'background',
      createView: 'undefined',
      document: 'undefined',
      window: 'undefined',
      performance: 'undefined',
      queueMicrotask: 'undefined',
      nativeModules: 'object',
      systemInfo: 'iOS',
      timers: ['function', 'function', 'function'],
    });
  });

  it('answers only for its own modules', () => {
    const realm = useRealm('', ['3f9a1c2b7d']);
    expect(realm.owns('3f9a1c2b7d:0')).toBe(true);
    expect(realm.owns('0000000000:0')).toBe(false);
    // The runtime's fallback IDs have no key.
    expect(realm.owns('__angular_bg_0')).toBe(false);
    expect(realm.owns(':0')).toBe(false);
  });

  it('runs the script once, on the first call', async () => {
    useRealm(`globalThis.loads = (globalThis.loads ?? 0) + 1;
${answering('() => loads')}`);

    await expect(call('realm:0')).resolves.toBe(1);
    await expect(call('realm:0')).resolves.toBe(1);
  });

  it('runs the timers a spec fakes', async () => {
    vi.useFakeTimers();
    useRealm(
      answering(
        `() => new Promise((resolve) => setTimeout(() => resolve('later'), 1000))`,
      ),
    );

    const answer = call('realm:0');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(answer).resolves.toBe('later');
  });

  it('keeps what it sets on lynx to itself, and reads the rest of the thread’s', async () => {
    useRealm(`lynx.mine = 'realm';
${answering(`() => [lynx.mine, 'getJSModule' in lynx, 'mine' in lynx, 'other' in lynx]`)}`);

    await expect(call('realm:0')).resolves.toEqual([
      'realm',
      true,
      true,
      false,
    ]);
    expect(env().backgroundThread.globalThis.lynx.mine).toBeUndefined();
  });

  it('reads the background thread’s globals as they are now, and writes them there', async () => {
    useRealm(
      answering(`() => {
        Shared = 'from the realm';
        return NativeModules.Probe;
      }`),
    );
    env().backgroundThread.globalThis.Shared = 'before';
    env().backgroundThread.globalThis.NativeModules = { Probe: 'first' };
    await expect(call('realm:0')).resolves.toBe('first');

    env().backgroundThread.globalThis.NativeModules = { Probe: 'second' };
    await expect(call('realm:0')).resolves.toBe('second');
    expect(env().backgroundThread.globalThis.Shared).toBe('from the realm');
  });

  it('gives the realm its own JS context, which delivers to itself', async () => {
    useRealm(`const heard = [];
const context = lynx.getJSContext();
const listener = (event) => heard.push(event.data);
context.addEventListener('ping', listener);
context.addEventListener('ping', (event) => heard.push('again ' + event.data));
context.dispatchEvent({ type: 'ping', data: 'one' });
context.removeEventListener('ping', listener);
context.removeEventListener('pong', listener);
context.dispatchEvent({ type: 'ping', data: 'two' });
context.dispatchEvent({ type: 'pong', data: 'three' });
${answering('() => heard')}`);

    await expect(call('realm:0')).resolves.toEqual([
      'one',
      'again one',
      'again two',
    ]);
  });

  it('fails the calls with why, when its script throws as it starts', async () => {
    useRealm(`throw new TypeError('no runtime');`);
    await expect(call('realm:0')).rejects.toThrow(
      "ng test's background thread failed to start, so its background functions aren't there: TypeError: no runtime",
    );
    // A value that isn't an Error.
    useRealm(`throw 'no runtime';`);
    await expect(call('realm:0')).rejects.toThrow("aren't there: no runtime");
  });

  it("isn't there without a script", () => {
    expect(createBackgroundRealm({ keys: ['realm'] }, env())).toBeUndefined();
  });
});

// The specs run in a `vm` context, which can't import natively, so the
// kitchen sink's `ng test` is where the hooks load a package (issue #1296).
describe('registerPackageHooks', () => {
  it('registers the hooks once a worker', () => {
    const register = vi.fn();
    registerPackageHooks(path.join(directory, 'hooks.mjs'), register);
    // Each spec file runs the setup again, and Node would stack a second set.
    registerPackageHooks(path.join(directory, 'other-hooks.mjs'), register);

    expect(register).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledWith(
      pathToFileURL(path.join(directory, 'hooks.mjs')),
    );
  });
});

describe('backgroundRealmFromBuilder', () => {
  it('registers the module hooks it names, before the specs import packages', () => {
    // Hooks that change nothing, as the worker may register them.
    const hooks = path.join(directory, 'pass-through-hooks.mjs');
    fs.writeFileSync(
      hooks,
      'export const load = (url, context, nextLoad) => nextLoad(url, context);\n',
    );
    const manifest = path.join(directory, 'manifest.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        script: path.join(directory, 'none.js'),
        keys: ['a'],
        hooks,
      }),
    );
    process.env[BACKGROUND_REALM_VARIABLE] = manifest;
    expect(backgroundRealmFromBuilder(env())?.owns('a:0')).toBe(true);
  });

  it('is the realm the manifest describes', () => {
    const manifest = path.join(directory, 'manifest.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({ script: path.join(directory, 'none.js'), keys: ['a'] }),
    );
    process.env[BACKGROUND_REALM_VARIABLE] = manifest;
    expect(backgroundRealmFromBuilder(env())?.owns('a:0')).toBe(true);
  });

  it('is none under plain Vitest, or when the manifest can’t be read', () => {
    expect(backgroundRealmFromBuilder(env())).toBeUndefined();
    process.env[BACKGROUND_REALM_VARIABLE] = path.join(directory, 'missing');
    expect(backgroundRealmFromBuilder(env())).toBeUndefined();
  });
});

/**
 * The runtime itself, built for the realm as the unit-test builder builds
 * it: the modules load with ɵloadBackgroundModules(), and each module-level
 * backgroundFn() has its ID.
 */
describe('the runtime in the background realm', () => {
  const runtime = path.resolve(
    import.meta.dirname,
    '../../runtime/src/public-api.ts',
  );
  const repository = path.resolve(import.meta.dirname, '../../..');
  let script: string;

  beforeAll(() => {
    const files: Record<string, string> = {
      'counter.ts': `import { backgroundFn } from '@blotch/angular-lynx';

let count = 0;
export const increment = backgroundFn(() => ++count, 'counter:0');
export const thread = backgroundFn(
  () => ({
    mainThread: __MAIN_THREAD__,
    createView: typeof __CreateView,
    // The build plugin's stand-in, not jsdom's.
    createElement: typeof document.createElement,
    abortController: typeof AbortController,
  }),
  'counter:1',
);
`,
      'element.ts': `declare const __CreateView: (id: number) => unknown;
__CreateView(0);
`,
      'broken.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import './element';

export const broken = backgroundFn(() => 'broken', 'broken:0');
`,
      // As the unit-test builder's entry starts: the build plugin's
      // polyfills, then the compiler, since Angular's packages finish
      // compiling as they load.
      'entry.ts': `import ${JSON.stringify(path.join(repository, 'packages/rsbuild-plugin-angular-lynx/src/polyfills.js'))};
import '@angular/compiler';
import { ɵloadBackgroundModules, ɵstartBackgroundThread } from '@blotch/angular-lynx';
ɵstartBackgroundThread();
ɵloadBackgroundModules([
  ['counter', 'src/app/counter.ts', () => import('./counter')],
  ['broken', 'src/app/broken.ts', () => import('./broken')],
]);
`,
    };
    for (const [name, contents] of Object.entries(files)) {
      fs.writeFileSync(path.join(directory, name), contents);
    }
    script = path.join(directory, 'runtime-realm.js');
    // esbuild's JavaScript API refuses jsdom's TextEncoder, so its command
    // runs instead.
    execFileSync(
      path.join(repository, 'node_modules/.bin/esbuild'),
      [
        path.join(directory, 'entry.ts'),
        `--outfile=${script}`,
        '--bundle',
        '--format=iife',
        '--platform=browser',
        '--target=es2022',
        `--alias:@blotch/angular-lynx=${runtime}`,
        '--tsconfig-raw={"compilerOptions":{"experimentalDecorators":true}}',
        // The runtime's source files are marked side-effect free, which
        // would drop its modules that only install globals. The published
        // runtime the builder bundles is one module.
        '--ignore-annotations',
        '--log-level=error',
      ],
      // Its imports resolve from this repository's node_modules.
      {
        env: {
          ...process.env,
          NODE_PATH: path.join(repository, 'node_modules'),
        },
      },
    );
  }, 60_000);

  const useRuntimeRealm = () => {
    env().backgroundRealm = createBackgroundRealm(
      { script, keys: ['counter', 'broken'] },
      env(),
    );
  };

  it('runs the functions with the background thread’s globals, and its copy of their module', async () => {
    useRuntimeRealm();

    await expect(call('counter:1')).resolves.toEqual({
      mainThread: false,
      createView: 'undefined',
      createElement: 'undefined',
      abortController: 'function',
    });
    await expect(call('counter:0')).resolves.toBe(1);
    await expect(call('counter:0')).resolves.toBe(2);
  });

  it('fails a call to a module the background thread can’t load, as on a device', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    useRuntimeRealm();

    const failure = call('broken:0');
    await expect(failure).rejects.toThrow(
      /src\/app\/broken\.ts, which failed to load on the background thread \(ReferenceError: __CreateView is not defined\)/,
    );
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining(
        'src/app/broken.ts failed to load on the background thread',
      ),
      expect.anything(),
    );
  });

  it('still runs a spec’s own background functions in the spec’s realm', async () => {
    useRuntimeRealm();
    let ran = false;
    const own = backgroundFn(() => {
      ran = true;
    });

    await runOnBackground(own);
    expect(ran).toBe(true);
  });
});
