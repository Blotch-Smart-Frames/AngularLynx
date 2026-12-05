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
 * Builds an app with two modules that define a background function, the first
 * of which imports a module calling the main-thread-only `__CreateView()` at
 * top level, and runs its background bundle (issue #1169). The build warns
 * about that module first (issue #1172).
 */
describe('a build whose background module throws as it loads', () => {
  let root: string;
  let appDir: string;

  beforeAll(() => {
    // The real path: the Angular compile's output is looked up by the path
    // it was compiled from, and rspack resolves modules to theirs.
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-background-entry-')),
    );
    appDir = path.join(root, 'app');
    const files: Record<string, string> = {
      'app/angular.json': JSON.stringify({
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
      'app/tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ES2022',
          moduleResolution: 'bundler',
        },
        files: ['src/main.ts', 'src/runtime.d.ts'],
      }),
      'app/src/runtime.js': RUNTIME,
      'app/src/runtime.d.ts': `declare module '@blotch/angular-lynx' {
  export const backgroundFn: <T>(fn: T) => T;
}
`,
      'app/src/main.ts': `import { first } from './a-first';
import { second } from './b-second';

console.info(first, second);
`,
      'app/src/a-first.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import './element';

export const first = backgroundFn(() => 'first');
`,
      'app/src/element.ts': `declare const __CreateView: (parentComponentUniqueId: number) => unknown;

__CreateView(0);
`,
      'app/src/b-second.ts': `import { backgroundFn } from '@blotch/angular-lynx';

export const second = backgroundFn(() => 'second');
`,
    };
    for (const [file, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), contents);
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs the background thread's code as Lynx does: the runtime wrapper
   * defines it with `tt.define()` as a function of Lynx's injected globals,
   * which are passed in by name.
   */
  const runBackgroundThread = async (code: string): Promise<string[]> => {
    const events: string[] = [];
    const defined = new Map<string, (...args: unknown[]) => unknown>();
    const injected: Record<string, unknown> = {
      // The wrapper's webpack runtime takes its Promise from `lynx`.
      lynx: { Promise },
      // The dev server's log client binds each of console's methods.
      console: Object.fromEntries(
        ['debug', 'error', 'info', 'log', 'warn'].map((name) => [
          name,
          () => {},
        ]),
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
    return events;
  };

  it('starts the background thread, and registers the background functions after the module that throws', async () => {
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

    // The build says so before the device does (issue #1172).
    const backgroundGlobals = warnings.filter((warning) =>
      warning.includes('only exists on the main thread'),
    );
    expect(backgroundGlobals).toEqual([
      expect.stringContaining(
        'src/element.ts uses __CreateView at module level, which only exists on the main thread, but the background thread loads it, as src/a-first.ts imports it',
      ),
    ]);

    const events = await runBackgroundThread(
      fs.readFileSync(
        path.join(appDir, 'dist/.lynx/main/background-thread.js'),
        'utf8',
      ),
    );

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
