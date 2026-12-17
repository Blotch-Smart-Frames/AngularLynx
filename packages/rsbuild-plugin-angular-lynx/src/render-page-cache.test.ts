import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRspeedy } from '@lynx-js/rspeedy';
import type { RsbuildPluginAPI } from '@rsbuild/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pluginAngularCliContext } from './angular-cli-context.js';
import { pluginAngularLynx } from './plugin-angular-lynx.js';
import {
  applyRenderPageWithoutCache,
  withoutRenderPageCache,
} from './render-page-cache.js';

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Entries of a setup list, as Lynx's cache-events plugin writes them. */
const RENDER_PAGE = `{
      name: 'renderPage',
      setup: () => {},
    }`;
const PROCESS_DATA = `{
      name: 'processData',
      setup: () => () => {},
    }`;
const TT_METHOD = `{
      name: 'ttMethod',
      setup: () => () => {},
    }`;

describe('withoutRenderPageCache', () => {
  it("drops the main thread's renderPage cache and keeps its processData passthrough", () => {
    expect(withoutRenderPageCache([RENDER_PAGE, PROCESS_DATA])).toEqual([
      PROCESS_DATA,
    ]);
  });

  it("leaves a background script's list as it is", () => {
    expect(withoutRenderPageCache([TT_METHOD])).toEqual([TT_METHOD]);
  });
});

/**
 * The plugin's tap of Lynx's cache-events plugin, run on a stand-in for the
 * bundler chain that holds the plugin with `args`, or doesn't hold it.
 */
const tapOf = (args?: unknown[]): unknown[] | undefined => {
  let tapped: unknown[] | undefined;
  const chain = {
    plugins: {
      has: (id: string) => args !== undefined && id === 'lynx:cache-events',
    },
    plugin: () => ({
      tap: (fn: (args: unknown[]) => unknown[]) => {
        tapped = fn(args!);
      },
    }),
  };
  applyRenderPageWithoutCache({
    modifyBundlerChain: ({ handler }: { handler: (chain: unknown) => void }) =>
      handler(chain),
  } as unknown as RsbuildPluginAPI);
  return tapped;
};

/** The transformer the tap leaves in Lynx's options, as Lynx calls it. */
type Transformer = (
  setupList: string[],
  context: { isMainThread: boolean },
) => string[];

const MAIN_THREAD = { isMainThread: true };
const BACKGROUND = { isMainThread: false };

describe('applyRenderPageWithoutCache', () => {
  it("runs a transformer the plugin was given before taking out the renderPage cache, and keeps the plugin's other options", () => {
    const [options] = tapOf([
      {
        other: true,
        setupListTransformer: (list: string[]) => [...list, TT_METHOD],
      },
    ]) as [{ other: boolean; setupListTransformer: Transformer }];
    expect(options.other).toBe(true);
    expect(
      options.setupListTransformer([RENDER_PAGE, PROCESS_DATA], MAIN_THREAD),
    ).toEqual([PROCESS_DATA, TT_METHOD]);
  });

  it('passes the thread on to a transformer the plugin was given, which Lynx documents per-thread ones reading', () => {
    const [options] = tapOf([
      {
        setupListTransformer: (
          list: string[],
          { isMainThread }: { isMainThread: boolean },
        ) => (isMainThread ? list : [...list, TT_METHOD]),
      },
    ]) as [{ setupListTransformer: Transformer }];
    expect(options.setupListTransformer([], BACKGROUND)).toEqual([TT_METHOD]);
    expect(
      options.setupListTransformer([RENDER_PAGE, PROCESS_DATA], MAIN_THREAD),
    ).toEqual([PROCESS_DATA]);
  });

  it("takes the renderPage cache out of the main thread's list only", () => {
    const [options] = tapOf([{}]) as [{ setupListTransformer: Transformer }];
    expect(
      options.setupListTransformer([RENDER_PAGE, PROCESS_DATA], MAIN_THREAD),
    ).toEqual([PROCESS_DATA]);
    expect(options.setupListTransformer([RENDER_PAGE], BACKGROUND)).toEqual([
      RENDER_PAGE,
    ]);
  });

  it('changes nothing where the build has no cache-events plugin', () => {
    expect(tapOf()).toBeUndefined();
  });
});

/**
 * Stands in for @blotch/angular-lynx, which is built after this package's
 * tests run. It keeps the runtime's contract with Lynx: `renderPage` is
 * defined as the module loads, and `bootstrapApplication()` settles only once
 * the engine has called it (`pageReady`).
 */
const RUNTIME = `let ready;
const page = new Promise((resolve) => {
  ready = resolve;
});
globalThis.renderPage = () => {
  globalThis.events.push('renderPage');
  ready();
};
export const ɵstartBackgroundThread = () => {};
export const ɵloadBackgroundModules = () => {};
export const backgroundFn = (fn) => fn;
export const bootstrapApplication = async () => {
  await page;
  globalThis.events.push('bootstrapped');
};
`;

/**
 * Builds an app whose entry awaits its bootstrap at top level, and runs its
 * main-thread script as the engine does: the script, then `renderPage()`.
 */
describe('an entry that awaits its bootstrap at top level', () => {
  let root: string;

  /**
   * The files of an app whose `src/main.ts` is `main`.
   */
  const appFiles = (main: string): Record<string, string> => ({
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
  export const bootstrapApplication: () => Promise<void>;
  export const backgroundFn: <T>(fn: T) => T;
}
`,
    'src/main.ts': main,
  });

  /**
   * Writes an app with `main` as its entry into `root/name`.
   */
  const writeApp = (name: string, main: string): string => {
    const appDir = path.join(root, name);
    for (const [file, contents] of Object.entries(appFiles(main))) {
      fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
      fs.writeFileSync(path.join(appDir, file), contents);
    }
    return appDir;
  };

  /**
   * Builds the app in `appDir` for Lynx, in development mode.
   */
  const build = async (appDir: string): Promise<void> => {
    const rspeedy = await createRspeedy({
      cwd: appDir,
      rspeedyConfig: {
        // A development build (`optimization: false`) keeps each thread's
        // code in its own file, in the intermediate folder.
        mode: 'development',
        // No hot update or reload clients: run from source, the hot update
        // clients are TypeScript only the package's own build compiles.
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
        ],
      },
    });
    const { close } = await rspeedy.build();
    await close();
  };

  beforeAll(() => {
    // The real path: the Angular compile's output is looked up by the path
    // it was compiled from, and rspack resolves modules to theirs.
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-render-page-')),
    );
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('bootstraps once the engine calls renderPage, where Lynx held the call until the bootstrap was done', async () => {
    const appDir = writeApp(
      'app',
      `import { bootstrapApplication } from '@blotch/angular-lynx';

await bootstrapApplication();
(globalThis as unknown as { events: string[] }).events.push('entry done');
`,
    );
    await build(appDir);

    const events: string[] = [];
    const context = vm.createContext({ events, lynx: {} });
    vm.runInContext(
      fs.readFileSync(
        path.join(appDir, 'dist/.lynx/main/main-thread.js'),
        'utf8',
      ),
      context,
    );
    events.push('script returned');
    (context as { renderPage: (data: object) => void }).renderPage({});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual([
      'script returned',
      'renderPage',
      'bootstrapped',
      'entry done',
    ]);
  }, 120_000);

  // On the background thread, bootstrapApplication()'s promise never settles,
  // so such an entry never finishes loading there. Marked, the runtime waits
  // for it only until it bootstraps (background-modules.ts).
  it("marks the entry as the app's own in the background entry when it defines a background function", async () => {
    const appDir = writeApp(
      'app-with-background-fn',
      `import { backgroundFn, bootstrapApplication } from '@blotch/angular-lynx';

export const ping = backgroundFn(() => 'pong');
await bootstrapApplication();
`,
    );
    await build(appDir);

    const entry = fs.readFileSync(
      path.join(
        appDir,
        'node_modules/.cache/angular-lynx/background-entries/lynx/main.js',
      ),
      'utf8',
    );
    expect(entry).toMatch(/"src\/main\.ts", \(\) => import\([^)]*\), true\],/);
  }, 120_000);
});
