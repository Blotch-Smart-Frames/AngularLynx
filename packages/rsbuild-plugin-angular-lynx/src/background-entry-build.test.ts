import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRspeedy, type RsbuildPlugin } from '@lynx-js/rspeedy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pluginAngularCliContext } from './angular-cli-context.js';
import { keyForFile } from './cross-thread-transform.js';
import { pluginAngularLynx } from './plugin-angular-lynx.js';

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Stands in for @blotch/angular-lynx, which is built after this package's
 * tests run. It keeps the runtime's contract with the generated entry: each
 * `ɵloadBackgroundModules()` entry is started in order, and one that rejects
 * is recorded without stopping the rest.
 */
const RUNTIME = `export const started = [];
export const ɵstartBackgroundThread = () => {
  globalThis.events.push('started');
};
export const backgroundFn = (fn, id) => {
  globalThis.events.push('registered ' + id);
  return fn;
};
export const ɵloadBackgroundModules = (modules) => {
  for (const [key, file, load] of modules) {
    load().catch((error) => {
      globalThis.events.push('failed ' + key + ' ' + file + ': ' + error.name);
    });
  }
};
`;

/**
 * Writes an app to a new temporary folder: an angular.json, a tsconfig.json
 * compiling `src/main.ts`, the stand-in runtime and its types, and `files`
 * under `src/`.
 *
 * @returns The temporary folder, to remove after the tests, and the app's
 *   folder in it.
 */
const writeApp = (
  files: Record<string, string>,
): { root: string; appDir: string } => {
  // The real path: the Angular compile's output is looked up by the path
  // it was compiled from, and rspack resolves modules to theirs.
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-background-entry-')),
  );
  const appDir = path.join(root, 'app');
  const all: Record<string, string> = {
    'angular.json': JSON.stringify({
      version: 1,
      projects: {
        app: {
          projectType: 'application',
          root: '',
          sourceRoot: 'src',
          architect: {
            build: { builder: '@blotch/angular-lynx-build:application' },
          },
        },
      },
    }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ES2022',
        moduleResolution: 'bundler',
      },
      files: ['src/main.ts', 'src/runtime.d.ts'],
    }),
    'src/runtime.js': RUNTIME,
    'src/runtime.d.ts': `declare module '@blotch/angular-lynx' {
  export const backgroundFn: <T>(fn: T) => T;
}
`,
    ...Object.fromEntries(
      Object.entries(files).map(([file, contents]) => [
        `src/${file}`,
        contents,
      ]),
    ),
  };
  for (const [file, contents] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
    fs.writeFileSync(path.join(appDir, file), contents);
  }
  return { root, appDir };
};

/**
 * Runs the background thread's code as Lynx does: the runtime wrapper
 * defines it with `tt.define()` as a function of Lynx's injected globals,
 * which are passed in by name.
 *
 * @returns What the code recorded in `events`, and the app object
 *   `lynx.getApp()` gave it, whose `publishEvent()` records each event it
 *   receives.
 */
const runBackgroundThread = async (
  code: string,
): Promise<{
  events: string[];
  app: { publishEvent: (name: string) => void };
}> => {
  const events: string[] = [];
  const app = {
    publishEvent: (name: string) => {
      events.push(`published ${name}`);
    },
  };
  const defined = new Map<string, (...args: unknown[]) => unknown>();
  const injected: Record<string, unknown> = {
    // The wrapper's webpack runtime takes its Promise from `lynx`. Lynx's
    // cache-events plugin, when the bundle has one, holds the app's methods
    // from `lynx.getApp()` until the entry has started.
    lynx: { Promise, getApp: () => app },
    // The dev server's log client binds each of console's methods.
    console: Object.fromEntries(
      ['debug', 'error', 'info', 'log', 'warn'].map((name) => [name, () => {}]),
    ),
  };
  const tt = {
    define: (id: string, fn: (...args: unknown[]) => unknown) =>
      defined.set(id, fn),
    require: (id: string) => {
      const fn = defined.get(id)!;
      const names = /^function\s*\(([^)]*)\)/
        .exec(fn.toString())![1]!
        .split(',')
        .map((name) => name.trim());
      return fn(...names.map((name) => injected[name]));
    },
  };
  vm.runInNewContext(code, { tt, events, Promise });
  // Each module loads in a microtask of its own.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { events, app };
};

/**
 * Builds the app in `appDir` for the lynx environment, in development mode,
 * with the plugin run from source.
 *
 * @returns The build's warnings, from each environment's compile, and the
 *   background thread's code.
 */
const buildApp = async (
  appDir: string,
): Promise<{ warnings: string[]; backgroundThread: string }> => {
  // The build's warnings, from each environment's compile.
  const warnings: string[] = [];
  const rspeedy = await createRspeedy({
    cwd: appDir,
    rspeedyConfig: {
      // A development build (`optimization: false`) keeps each thread's
      // code in its own file, in the intermediate folder.
      mode: 'development',
      // No hot update or reload clients: run from source, the hot update
      // clients are TypeScript only the package's own build compiles, and
      // the reload client connects to a dev server through Lynx's APIs.
      dev: { hmr: false, liveReload: false },
      source: { entry: path.join(appDir, 'src/main.ts') },
      environments: { lynx: {} },
      resolve: {
        alias: {
          '@blotch/angular-lynx': path.join(appDir, 'src/runtime.js'),
          // The plugin adds its polyfills by their path in its build
          // output. Run from source, that path is next to
          // angular-config.ts instead.
          [path.join(SOURCE_DIR, 'utils/angular/polyfills')]: path.join(
            SOURCE_DIR,
            'polyfills.js',
          ),
        },
      },
      plugins: [
        pluginAngularCliContext({
          workspaceRoot: appDir,
          project: 'app',
          buildOptions: {
            browser: 'src/main.ts',
            tsConfig: 'tsconfig.json',
            optimization: false,
          },
        }),
        pluginAngularLynx(),
        {
          name: 'test:warnings',
          setup: (api: Parameters<RsbuildPlugin['setup']>[0]) => {
            api.onAfterEnvironmentCompile(({ stats }) => {
              for (const warning of stats?.compilation.warnings ?? []) {
                warnings.push(warning.message);
              }
            });
          },
        },
      ],
    },
  });
  const { close } = await rspeedy.build();
  await close();
  return {
    warnings,
    backgroundThread: fs.readFileSync(
      path.join(appDir, 'dist/.lynx/main/background-thread.js'),
      'utf8',
    ),
  };
};

/**
 * Builds an app with two modules that define a background function, the first
 * of which imports a module calling the main-thread-only `__CreateView()` at
 * top level, and runs its background bundle (issue #1169). The build warns
 * about that module first (issue #1172).
 */
describe('a build whose background module throws as it loads', () => {
  let root: string;
  let appDir: string;

  beforeAll(() => {
    ({ root, appDir } = writeApp({
      'main.ts': `import { first } from './a-first';
import { second } from './b-second';

console.info(first, second);
`,
      'a-first.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import './element';

export const first = backgroundFn(() => 'first');
`,
      'element.ts': `declare const __CreateView: (parentComponentUniqueId: number) => unknown;

__CreateView(0);
`,
      'b-second.ts': `import { backgroundFn } from '@blotch/angular-lynx';

export const second = backgroundFn(() => 'second');
`,
    }));
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('starts the background thread, and registers the background functions after the module that throws', async () => {
    const { warnings, backgroundThread } = await buildApp(appDir);

    // The build says so before the device does (issue #1172).
    const backgroundGlobals = warnings.filter((warning) =>
      warning.includes('only exists on the main thread'),
    );
    expect(backgroundGlobals).toEqual([
      expect.stringContaining(
        'src/element.ts uses __CreateView at module level, which only exists on the main thread, but the background thread loads it, as src/a-first.ts imports it',
      ),
    ]);

    const { events } = await runBackgroundThread(backgroundThread);

    const first = keyForFile(path.join(appDir, 'src/a-first.ts'), appDir);
    const second = keyForFile(path.join(appDir, 'src/b-second.ts'), appDir);
    // With static imports, `__CreateView` threw before `b-second.ts` loaded
    // and before the background thread started. The failure is recorded a
    // microtask after `b-second.ts` loads, as the import's rejection reaches
    // its handler.
    expect(events).toEqual([
      'started',
      `registered ${second}:0`,
      `failed ${first} src/a-first.ts: ReferenceError`,
    ]);
  }, 120_000);
});

/**
 * Builds an app whose `main.ts` defines a background function and has a
 * top-level `await`, in each order issue #1509 found, and runs its background
 * bundle. The `await` makes `main.ts` an async module, which the background
 * entry imports, so Lynx's cache-events plugin wraps the entry's startup to
 * release what it held once startup settles. Before cache-events 0.2.7, that
 * wrapper called `.finally()` on whatever startup returned, and the entry's
 * startup returns its exports rather than a promise, so the background thread
 * threw `TypeError: r(...).finally is not a function` as it started, and
 * never released the app's methods, so an event the main thread published
 * waited in the cache for good.
 */
describe('a build whose main.ts defines a background function and has a top-level await', () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    {
      order: 'before the await',
      main: `import { backgroundFn } from '@blotch/angular-lynx';

export const ping = backgroundFn(() => 'pong');
await Promise.resolve();
`,
    },
    {
      order: 'after the await',
      main: `import { backgroundFn } from '@blotch/angular-lynx';

await Promise.resolve();
export const ping = backgroundFn(() => 'pong');
`,
    },
  ])(
    'starts the background thread and registers a function defined $order',
    async ({ main }) => {
      const { root, appDir } = writeApp({ 'main.ts': main });
      roots.push(root);
      const { backgroundThread } = await buildApp(appDir);

      const { events, app } = await runBackgroundThread(backgroundThread);
      // Published once the entry has started, an event reaches the app's own
      // handler rather than the cache.
      app.publishEvent('tap');

      const key = keyForFile(path.join(appDir, 'src/main.ts'), appDir);
      expect(events).toEqual([
        'started',
        `registered ${key}:0`,
        'published tap',
      ]);
    },
    120_000,
  );
});
