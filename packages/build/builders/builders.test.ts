import type { BuilderContext } from '@angular-devkit/architect';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRequire } from 'node:module';

import { ANGULAR_BUILD_OPTIONS, ASSET_LOADERS } from './angular-build';
import applicationSchema from './application/schema.json';
import { runApplication } from './application/index';
import { nativeCacheDir } from './application/native-cache';
import { importNative } from './native';
import type { pluginCheckPort } from './dev-server/check-port';
import { type DevServerBuilderDeps, runDevServer } from './dev-server/index';
import extractI18nSchema from './extract-i18n/schema.json';
import {
  type ExtractI18nBuilderDeps,
  hasLocalize,
  runExtractI18n,
} from './extract-i18n/index';
import { importFromProject } from './project-import';
import {
  addWatchIgnored,
  importRspeedy,
  loadConfigAs,
  type pluginIgnoreWatch,
  type RspeedyBuildResult,
  type RspeedyInstance,
  type RspeedyModule,
  type RspeedyPluginModule,
  modeFromOptimization,
} from './rspeedy';
import unitTestSchema from './unit-test/schema.json';
import {
  type AngularBuildModule,
  type BackgroundRealmBuild,
  createBackgroundRealmBuild,
  hasTestingLibrary,
  isDefinable,
  RUNTIME_FLAGS,
  type RspeedyConfigModule,
  runUnitTest,
  type UnitTestBuilderDeps,
} from './unit-test/index';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-builders-'));
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'my-app', version: '2.0.0' }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * A stand-in for the project's @angular/build, which only needs a version.
 */
const installAngularBuild = (version: string) => {
  const dir = path.join(root, 'node_modules/@angular/build');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@angular/build', version }),
  );
};

/**
 * The Angular CLI side of a builder run: the project, and the build target
 * `ng serve` reads its options from.
 */
const fakeContext = (
  project: string | undefined = 'my-app',
  buildTargets: Record<string, Record<string, unknown>> = {
    'my-app:build:development': {
      tsConfig: 'tsconfig.app.json',
      optimization: false,
    },
  },
) => {
  const teardowns: (() => unknown)[] = [];
  const context = {
    target: project ? { project, target: 'build' } : undefined,
    workspaceRoot: root,
    getProjectMetadata: vi.fn(async () => ({ root: '' })),
    getTargetOptions: vi.fn(
      async (target: {
        project: string;
        target: string;
        configuration?: string;
      }) => {
        const options =
          buildTargets[
            [target.project, target.target, target.configuration]
              .filter(Boolean)
              .join(':')
          ];
        if (!options) {
          throw new Error(`No options for ${JSON.stringify(target)}`);
        }
        return options;
      },
    ),
    getBuilderNameForTarget: vi.fn(
      async () => '@blotch/angular-lynx-build:application',
    ),
    // Architect fills in schema defaults here; this stands in for one.
    validateOptions: vi.fn(async (options: Record<string, unknown>) => ({
      orientation: 'portrait',
      ...options,
    })),
    reportStatus: vi.fn(),
    addTeardown: (teardown: () => unknown) => teardowns.push(teardown),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return {
    context: context as unknown as BuilderContext,
    teardowns,
    raw: context,
  };
};

/**
 * rspeedy's loadConfig/createRspeedy, recording what the builder asked for.
 * Given a config, the project has a lynx.config.ts that loads as it.
 */
const fakeRspeedy = (config?: Record<string, unknown>) => {
  if (config) {
    writeFileSync(path.join(root, 'lynx.config.ts'), 'export default {};');
  }
  const close = vi.fn(async () => {});
  const serverClose = vi.fn(async () => {});
  const afterBuild: ((result: RspeedyBuildResult) => void)[] = [];
  const instance = {
    context: { distPath: path.join(root, 'dist'), rootPath: root },
    build: vi.fn(async (_options?: { watch?: boolean }) => ({ close })),
    onAfterBuild: (callback: (result: RspeedyBuildResult) => void) =>
      afterBuild.push(callback),
    /** Reports a compile, as rspeedy does after each (re)build. */
    compiled: (hasErrors: boolean) => {
      for (const callback of afterBuild) {
        callback({ stats: { hasErrors: () => hasErrors } });
      }
    },
    startDevServer: vi.fn(async () => ({
      urls: ['http://localhost:3000'],
      port: 3000,
      server: { close: serverClose },
    })),
    // What rspeedy's Lynx plugin makes of dev.assetPrefix: the computer's
    // address on the local network, with the port to fill in.
    getNormalizedConfig: vi.fn((_options: { environment: string }) => ({
      dev: { assetPrefix: 'http://192.168.1.20:<port>/' },
    })),
  };
  const rspeedy: RspeedyModule = {
    loadConfig: vi.fn(async () => ({
      content: { ...config },
      configPath: path.join(root, 'lynx.config.ts'),
    })),
    createRspeedy: vi.fn(async () => instance),
  };
  /**
   * The config the builder handed to rspeedy.
   */
  const passedConfig = () =>
    vi.mocked(rspeedy.createRspeedy).mock.calls[0]![0].rspeedyConfig!;
  return { rspeedy, instance, close, serverClose, passedConfig };
};

/**
 * The first result a builder reports, which is all a one-shot build reports.
 */
const firstOutput = async <T>(outputs: AsyncIterable<T>): Promise<T> =>
  (await outputs[Symbol.asyncIterator]().next()).value as T;

/** What `pluginAngularLynx()` returns, as far as the builders can tell. */
const angularPlugin = { name: 'lynx:angular' };
/**
 * What `pluginAngularCliContext()` returns: a plugin carrying the context.
 */
const contextPlugin = (context: unknown) => ({
  name: 'lynx:angular-cli-context',
  context,
});
const importPlugin = async (): Promise<RspeedyPluginModule> => ({
  pluginAngularLynx: () => angularPlugin,
  pluginAngularCliContext: contextPlugin,
});

/**
 * What `pluginQRCode()` returns, as far as the dev server can tell.
 */
const qrCodePlugin = (options: unknown) => ({
  name: 'lynx:rsbuild:qrcode',
  options,
});
const importQRCodePlugin = async () => ({ pluginQRCode: qrCodePlugin });

describe('application builder', () => {
  const build = (
    options: Record<string, unknown>,
    rspeedy: RspeedyModule,
    context = fakeContext().context,
    importNative: () => Promise<never> = vi.fn(),
  ) =>
    runApplication(options as never, context, {
      importRspeedy: async () => rspeedy,
      importPlugin,
      importNative,
    });

  it('builds the bundle like `rspeedy build` without --platform', async () => {
    const { rspeedy, close } = fakeRspeedy({});
    const importNative = vi.fn();
    const options = {
      optimization: false,
      tsConfig: 'tsconfig.app.json',
      browser: 'src/main.ts',
    };
    const result = await firstOutput(
      build(options, rspeedy, fakeContext().context, importNative),
    );
    expect(result).toEqual({ success: true });
    expect(rspeedy.loadConfig).toHaveBeenCalledWith({
      cwd: root,
      configPath: undefined,
    });
    expect(rspeedy.createRspeedy).toHaveBeenCalledWith({
      cwd: root,
      rspeedyConfig: {
        mode: 'development',
        // Each environment's assets are the bundle's own, never the dev
        // server's (see "a build's asset URLs" below).
        environments: {
          lynx: { dev: { assetPrefix: '/' } },
          web: { dev: { assetPrefix: '/' } },
        },
        source: { entry: path.join(root, 'src/main.ts') },
        plugins: [
          // The options as Angular CLI merged them reach the plugin as they
          // are: the builder doesn't re-read angular.json.
          contextPlugin({
            workspaceRoot: root,
            project: 'my-app',
            buildOptions: options,
          }),
          angularPlugin,
        ],
      },
      environment: [],
    });
    expect(close).toHaveBeenCalled();
    expect(importNative).not.toHaveBeenCalled();
  });

  it('builds the app from angular.json alone when the project has no lynx.config.ts', async () => {
    const { rspeedy, passedConfig } = fakeRspeedy();
    await firstOutput(build({ browser: 'src/main.ts' }, rspeedy));
    expect(rspeedy.loadConfig).not.toHaveBeenCalled();
    expect(passedConfig()).toEqual({
      mode: 'production',
      environments: {
        lynx: { dev: { assetPrefix: '/' } },
        web: { dev: { assetPrefix: '/' } },
      },
      source: { entry: path.join(root, 'src/main.ts') },
      plugins: [expect.anything(), angularPlugin],
    });
  });

  it("keeps lynx.config.ts's entry and environments", async () => {
    const { passedConfig, rspeedy } = fakeRspeedy({
      environments: { lynx: {} },
      source: { entry: { main: './src/main.ts', settings: './src/s.ts' } },
    });
    await firstOutput(build({ browser: 'src/main.ts' }, rspeedy));
    expect(passedConfig()).toMatchObject({
      environments: { lynx: {} },
      source: { entry: { main: './src/main.ts', settings: './src/s.ts' } },
    });
  });

  it("makes baseHref the web environment's asset prefix, and leaves the lynx one alone", async () => {
    const { passedConfig, rspeedy } = fakeRspeedy();
    await firstOutput(
      build({ browser: 'src/main.ts', baseHref: '/shop/' }, rspeedy),
    );
    expect(passedConfig()).toMatchObject({
      environments: { lynx: {}, web: { output: { assetPrefix: '/shop/' } } },
    });
    expect(
      (passedConfig()['environments'] as Record<string, unknown>)['lynx'],
    ).not.toHaveProperty('output');
  });

  it('keeps the asset prefix lynx.config.ts sets over baseHref, and adds none to an app without a web environment', async () => {
    const configured = fakeRspeedy({
      environments: { lynx: {}, web: { output: { assetPrefix: '/cdn/' } } },
    });
    await firstOutput(
      build({ browser: 'src/main.ts', baseHref: '/shop/' }, configured.rspeedy),
    );
    expect(configured.passedConfig()).toMatchObject({
      environments: { web: { output: { assetPrefix: '/cdn/' } } },
    });

    const lynxOnly = fakeRspeedy({ environments: { lynx: {} } });
    await firstOutput(
      build({ browser: 'src/main.ts', baseHref: '/shop/' }, lynxOnly.rspeedy),
    );
    expect(lynxOnly.passedConfig()['environments']).toEqual({
      lynx: { dev: { assetPrefix: '/' } },
    });
  });

  it("replaces an environment's dev.assetPrefix, which is the dev server's, and keeps its other dev settings", async () => {
    const { passedConfig, rspeedy } = fakeRspeedy({
      environments: {
        lynx: { dev: { hmr: false, assetPrefix: 'http://192.168.1.20:3000/' } },
      },
    });
    await firstOutput(build({ optimization: false }, rspeedy));
    expect(passedConfig()['environments']).toEqual({
      lynx: { dev: { hmr: false, assetPrefix: '/' } },
    });
  });

  it('loads the config file the `config` option names, which rspeedy requires to exist', async () => {
    const { rspeedy } = fakeRspeedy();
    await firstOutput(build({ config: 'lynx.prod.ts' }, rspeedy));
    expect(rspeedy.loadConfig).toHaveBeenCalledWith({
      cwd: root,
      configPath: 'lynx.prod.ts',
    });
  });

  it('builds only the lynx environment, then each platform, with --platform all', async () => {
    installAngularBuild('22.2.2');
    const { rspeedy } = fakeRspeedy();
    const buildNativeApp = vi.fn(
      async ({ platform }: { platform: string }) => ({
        artifacts: [path.join(root, 'dist', platform, 'app')],
        projectDir: '',
      }),
    );
    const { context, raw } = fakeContext();
    const result = await firstOutput(
      build(
        {
          platform: 'all',
          appId: 'com.example.app',
          tsConfig: 'tsconfig.app.json',
        },
        rspeedy,
        context,
        async () => ({ buildNativeApp }) as never,
      ),
    );
    expect(result).toEqual({ success: true });
    expect(rspeedy.createRspeedy).toHaveBeenCalledWith(
      expect.objectContaining({ environment: ['lynx'] }),
    );
    expect(buildNativeApp.mock.calls.map(([options]) => options)).toEqual(
      ['ios', 'android'].map((platform) =>
        expect.objectContaining({
          platform,
          projectRoot: root,
          workDir: path.join(root, '.angular/cache/22.2.2/my-app/lynx-native'),
          projectName: 'my-app',
          packageVersion: '2.0.0',
          bundleDir: path.join(root, 'dist'),
          outputDir: path.join(root, 'dist', platform),
          app: expect.objectContaining({ appId: 'com.example.app' }),
        }),
      ),
    );
    expect(raw.logger.info).toHaveBeenCalledWith('  ✓ dist/ios/app');
  });

  it('opens the app on the --device it names with --run', async () => {
    installAngularBuild('22.2.2');
    const { rspeedy } = fakeRspeedy();
    const buildNativeApp = vi.fn(async () => ({
      artifacts: [],
      projectDir: '',
    }));
    const result = await firstOutput(
      build(
        { platform: 'ios', run: true, device: 'iPhone 18 Pro' },
        rspeedy,
        fakeContext().context,
        async () => ({ buildNativeApp }) as never,
      ),
    );
    expect(result).toEqual({ success: true });
    expect(buildNativeApp).toHaveBeenCalledWith(
      expect.objectContaining({ run: { device: 'iPhone 18 Pro' } }),
    );
  });

  it('builds without opening the app unless --run asks', async () => {
    installAngularBuild('22.2.2');
    const { rspeedy } = fakeRspeedy();
    const buildNativeApp = vi.fn(async () => ({
      artifacts: [],
      projectDir: '',
    }));
    await firstOutput(
      build(
        { platform: 'android' },
        rspeedy,
        fakeContext().context,
        async () => ({ buildNativeApp }) as never,
      ),
    );
    expect(buildNativeApp).toHaveBeenCalledWith(
      expect.objectContaining({ run: undefined }),
    );
  });

  it.each([
    [
      { run: true },
      '--run installs and opens the app that --platform builds. Add --platform ios or --platform android.',
    ],
    [
      { platform: 'ios', device: 'iPhone 18 Pro' },
      '--device picks where --run opens the app. Add --run.',
    ],
    [
      { platform: 'all', run: true, device: 'iPhone 18 Pro' },
      '--device names one simulator, emulator or phone. Use it with --platform ios or --platform android, not all.',
    ],
  ])('fails before bundling for %o', async (options, error) => {
    const { rspeedy } = fakeRspeedy();
    const importNative = vi.fn();
    expect(
      await firstOutput(
        build(options, rspeedy, fakeContext().context, importNative),
      ),
    ).toEqual({ success: false, error });
    expect(importNative).not.toHaveBeenCalled();
    expect(rspeedy.createRspeedy).not.toHaveBeenCalled();
  });

  it('fails before bundling without @angular/build, which names the cache folder', async () => {
    const { rspeedy } = fakeRspeedy({});
    const result = await firstOutput(
      build(
        { platform: 'ios' },
        rspeedy,
        fakeContext().context,
        async () => ({}) as never,
      ),
    );
    expect(result).toEqual({
      success: false,
      error: expect.stringContaining('@angular/build is not installed'),
    });
    expect(rspeedy.loadConfig).not.toHaveBeenCalled();
  });

  it('turns failures into a failed build with the message', async () => {
    const { rspeedy, instance } = fakeRspeedy();
    instance.build.mockRejectedValueOnce(new Error('Rspack build failed.'));
    expect(await firstOutput(build({}, rspeedy))).toEqual({
      success: false,
      error: 'Rspack build failed.',
    });
  });

  it('turns a config that fails to load into a failed build', async () => {
    const { rspeedy } = fakeRspeedy({});
    vi.mocked(rspeedy.loadConfig).mockRejectedValueOnce('not an Error');
    expect(await firstOutput(build({}, rspeedy))).toEqual({
      success: false,
      error: 'not an Error',
    });
  });

  it('fails before bundling when the native builder fails to load', async () => {
    const { rspeedy } = fakeRspeedy({});
    const result = await firstOutput(
      build({ platform: 'ios' }, rspeedy, fakeContext().context, async () => {
        throw new Error("Cannot find module '@blotch/angular-lynx-native'");
      }),
    );
    expect(result.success).toBe(false);
    expect(rspeedy.loadConfig).not.toHaveBeenCalled();
  });

  it('needs a project', async () => {
    expect(
      await firstOutput(runApplication({}, fakeContext(null as never).context)),
    ).toEqual({
      success: false,
      error: 'The builder needs a project target.',
    });
  });

  it('invalidates a persistent build cache when lynx.config.ts changes, as rspeedy does', async () => {
    const configPath = path.join(root, 'lynx.config.ts');
    for (const [buildCache, expected] of [
      [true, { buildDependencies: [configPath] }],
      [{ buildDependencies: ['a'] }, { buildDependencies: ['a', configPath] }],
      [{}, { buildDependencies: [configPath] }],
    ] as const) {
      const { rspeedy, passedConfig } = fakeRspeedy({
        performance: { buildCache },
      });
      await firstOutput(build({}, rspeedy));
      expect(passedConfig()['performance']).toEqual({ buildCache: expected });
    }
  });

  it("fails before bundling for a watchApp whose folder can't be built, without --platform", async () => {
    const watchApp = { path: 'native/watch' };
    const run = async (options: object = {}) => {
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { watchApp, ...options },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      return { result, bundled: vi.mocked(rspeedy.loadConfig).mock.calls };
    };
    expect(await run()).toEqual({
      result: {
        success: false,
        error:
          "watchApp has the path native/watch, which is not a folder. Give the watch app's, relative to the project root.",
      },
      bundled: [],
    });
    mkdirSync(path.join(root, 'native/watch/ios'), { recursive: true });
    writeFileSync(
      path.join(root, 'native/watch/ios/CookApp.swift'),
      '@main struct CookApp {}',
    );
    expect((await run()).result.success).toBe(true);

    // The Wear OS app is numbered by the phone app's buildNumber.
    const wear = path.join(root, 'native/watch/android');
    mkdirSync(wear);
    writeFileSync(path.join(wear, 'AndroidManifest.xml'), '<manifest />');
    writeFileSync(path.join(wear, 'Phone.kt'), 'package com.example.cook');
    expect((await run({ buildNumber: 42 })).result.success).toBe(true);
    expect((await run({ buildNumber: 2_026_122_901 })).result).toEqual({
      success: false,
      error: expect.stringContaining('Set watchApp.android.buildNumber'),
    });
  });

  describe('nativePlugins without --platform', () => {
    // The native builder's own check, which a device build runs: a web-only
    // build (a repo's verify step) catches a broken entry too.
    it('fails before bundling for an entry whose folder is missing', async () => {
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { nativePlugins: [{ path: 'native/missing' }] },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      expect(result).toEqual({
        success: false,
        error:
          'nativePlugins entry "native/missing" is not a folder. path is the plugin\'s folder, relative to the project root, e.g. "native/greeter".',
      });
      expect(rspeedy.loadConfig).not.toHaveBeenCalled();
    });

    it('fails for a key an entry does not take', async () => {
      mkdirSync(path.join(root, 'native/greeter'), { recursive: true });
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { nativePlugins: [{ path: 'native/greeter', platforms: {} }] },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      expect(result).toEqual({
        success: false,
        error:
          'nativePlugins entry "native/greeter" has "platforms". An entry takes "path", "ios", "android".',
      });
    });

    it('builds the bundle when every entry is a plugin folder', async () => {
      mkdirSync(path.join(root, 'native/greeter'), { recursive: true });
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { nativePlugins: [{ path: 'native/greeter' }] },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      expect(result).toEqual({ success: true });
    });

    // An ejected platform's device build no longer reads nativePlugins (the
    // eject keeps the entries, and the plugin's folder may be gone), so with
    // both ejected nothing reads them.
    it('leaves the entries alone once both platforms are ejected', async () => {
      for (const platform of ['android', 'ios']) {
        mkdirSync(path.join(root, platform), { recursive: true });
        writeFileSync(path.join(root, platform, '.angular-lynx-ejected'), '');
      }
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { nativePlugins: [{ path: 'native/missing' }] },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      expect(result).toEqual({ success: true });
    });

    it('still checks them while a platform is generated', async () => {
      mkdirSync(path.join(root, 'android'), { recursive: true });
      writeFileSync(path.join(root, 'android', '.angular-lynx-ejected'), '');
      const { rspeedy } = fakeRspeedy({});
      const result = await firstOutput(
        build(
          { nativePlugins: [{ path: 'native/missing' }] },
          rspeedy,
          fakeContext().context,
          importNative as never,
        ),
      );
      expect(result).toMatchObject({ success: false });
    });

    it("doesn't load the native builder for a build without entries", async () => {
      const { rspeedy } = fakeRspeedy({});
      const load = vi.fn();
      await firstOutput(
        build({ nativePlugins: [] }, rspeedy, fakeContext().context, load),
      );
      expect(load).not.toHaveBeenCalled();
    });
  });

  describe('--watch', () => {
    it('reports every rebuild and stops watching on teardown', async () => {
      const { rspeedy, instance, close } = fakeRspeedy();
      const { context, teardowns } = fakeContext();
      const outputs = build({ watch: true }, rspeedy, context)[
        Symbol.asyncIterator
      ]();
      const first = outputs.next();
      // Wait for the watch build to start, then compile twice: a broken
      // save fails that result but the watch goes on.
      await vi.waitFor(() =>
        expect(instance.build).toHaveBeenCalledWith({ watch: true }),
      );
      instance.compiled(false);
      expect((await first).value).toEqual({ success: true });
      instance.compiled(true);
      instance.compiled(false);
      expect((await outputs.next()).value).toEqual({ success: false });
      expect((await outputs.next()).value).toEqual({ success: true });
      await Promise.all(teardowns.map((teardown) => teardown()));
      expect(close).toHaveBeenCalled();
    });

    it('reports a watch build that fails to start', async () => {
      const { rspeedy, instance } = fakeRspeedy();
      instance.build.mockRejectedValueOnce(new Error('no compiler'));
      expect(await firstOutput(build({ watch: true }, rspeedy))).toEqual({
        success: false,
        error: 'no compiler',
      });
    });

    it("can't be combined with --platform", async () => {
      const { rspeedy } = fakeRspeedy();
      const result = await firstOutput(
        build({ watch: true, platform: 'ios' }, rspeedy),
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain('--platform');
      expect(rspeedy.createRspeedy).not.toHaveBeenCalled();
    });
  });
});

describe('the mode', () => {
  it("follows Angular's optimization option, as Angular's dev mode does", () => {
    expect(modeFromOptimization(undefined)).toBe('production');
    expect(modeFromOptimization(true)).toBe('production');
    expect(modeFromOptimization(false)).toBe('development');
    expect(modeFromOptimization({ scripts: true })).toBe('production');
    expect(modeFromOptimization({ styles: true })).toBe('development');
  });
});

describe("a build's asset URLs", () => {
  /**
   * The URL each environment's bundle asks for its images under (rspack's
   * `output.publicPath`) after `ng build`. This runs rspeedy itself, with only
   * the compile left out: the dev server's address comes from what rspeedy's
   * Lynx plugin does to the config, which the stand-in can't show.
   */
  const publicPaths = async (
    options: Record<string, unknown>,
    config?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (config) {
      writeFileSync(path.join(root, 'lynx.config.ts'), 'export default {};');
    }
    const real = await importRspeedy();
    type Instance = RspeedyInstance & {
      initConfigs: (options: {
        action: 'build';
      }) => Promise<{ name?: string; output?: { publicPath?: unknown } }[]>;
    };
    let instance: Instance | undefined;
    const rspeedy: RspeedyModule = {
      loadConfig: async () => ({
        content: structuredClone(config ?? {}),
        configPath: path.join(root, 'lynx.config.ts'),
      }),
      createRspeedy: async (createOptions) => {
        instance = (await real.createRspeedy(createOptions)) as Instance;
        return { ...instance, build: async () => ({ close: async () => {} }) };
      },
    };
    /**
     * Real Rsbuild plugins, which need a setup, standing in for the compiler.
     */
    const plugin = async (): Promise<RspeedyPluginModule> => ({
      pluginAngularLynx: () => ({ name: 'lynx:angular', setup: () => {} }),
      pluginAngularCliContext: () => ({
        name: 'lynx:angular-cli-context',
        setup: () => {},
      }),
    });
    const result = await firstOutput(
      runApplication(
        { browser: 'src/main.ts', ...options } as never,
        fakeContext().context,
        {
          importRspeedy: async () => rspeedy,
          importPlugin: plugin,
          // None of these builds names a platform or a native plugin, so the
          // builder never loads the native builder: a call fails the test.
          importNative: async () => {
            throw new Error(
              'a build without --platform loaded the native builder',
            );
          },
        },
      ),
    );
    expect(result).toEqual({ success: true });
    const configs = await instance!.initConfigs({ action: 'build' });
    return Object.fromEntries(
      configs.map(({ name, output }) => [name, output?.publicPath]),
    );
  };

  it.each([
    ['the defaults', {}, undefined, { lynx: '/', web: '/' }],
    [
      'baseHref',
      { baseHref: '/shop/' },
      undefined,
      { lynx: '/', web: '/shop/' },
    ],
    [
      "lynx.config.ts's prefixes",
      {},
      {
        output: { assetPrefix: 'https://cdn.example.com/app/' },
        environments: { lynx: {}, web: { output: { assetPrefix: '/web/' } } },
      },
      { lynx: 'https://cdn.example.com/app/', web: '/web/' },
    ],
    [
      "lynx.config.ts's server.base",
      {},
      { server: { base: '/base' } },
      { lynx: '/base/', web: '/base/' },
    ],
  ])(
    "are the bundle's own with %s whatever optimization is, never the dev server's",
    async (_, options, config, expected) => {
      expect(
        await publicPaths({ ...options, optimization: true }, config),
      ).toEqual(expected);
      // No server runs for an `ng build`, and a native app carries its
      // images inside it, so a development build mustn't ask the dev server
      // for them (#560).
      expect(
        await publicPaths({ ...options, optimization: false }, config),
      ).toEqual(expected);
    },
    30_000,
  );
});

describe('the AngularLynx plugin', () => {
  const pluginsPassed = async (plugins: unknown) => {
    const { rspeedy, passedConfig } = fakeRspeedy(
      plugins === undefined ? {} : { plugins },
    );
    await firstOutput(
      runApplication({}, fakeContext().context, {
        importRspeedy: async () => rspeedy,
        importPlugin,
        importNative: vi.fn(),
      }),
    );
    return passedConfig()['plugins'];
  };
  const cliContext = contextPlugin({
    workspaceRoot: expect.any(String),
    project: 'my-app',
    buildOptions: {},
  });

  it("is added after lynx.config.ts's own plugins, with the Angular CLI context first", async () => {
    const other = { name: 'lynx:other' };
    expect(await pluginsPassed([other])).toEqual([
      cliContext,
      other,
      angularPlugin,
    ]);
  });

  it('is added to a config without plugins', async () => {
    expect(await pluginsPassed(undefined)).toEqual([cliContext, angularPlugin]);
  });

  it('is not added again when lynx.config.ts lists it to pass options', async () => {
    const configured = { name: 'lynx:angular', options: { enableSSR: true } };
    for (const plugins of [
      [configured],
      [false, null, [Promise.resolve(configured)]],
    ]) {
      expect(await pluginsPassed(plugins)).toEqual([cliContext, ...plugins]);
    }
  });
});

describe('NODE_ENV', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("follows the mode: production for a production build, development for ng serve's default", async () => {
    vi.stubEnv('NODE_ENV', '');
    await firstOutput(
      runApplication({}, fakeContext().context, {
        importRspeedy: async () => fakeRspeedy().rspeedy,
        importPlugin,
        importNative: vi.fn(),
      }),
    );
    expect(process.env['NODE_ENV']).toBe('production');

    vi.stubEnv('NODE_ENV', '');
    await firstOutput(
      runDevServer({}, fakeContext().context, {
        importRspeedy: async () => fakeRspeedy().rspeedy,
        importPlugin,
        importQRCodePlugin,
      }),
    );
    expect(process.env['NODE_ENV']).toBe('development');
  });

  it('keeps one that is already set', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    await firstOutput(
      runApplication({}, fakeContext().context, {
        importRspeedy: async () => fakeRspeedy().rspeedy,
        importPlugin,
        importNative: vi.fn(),
      }),
    );
    expect(process.env['NODE_ENV']).toBe('development');
  });
});

describe("the command a function lynx.config.ts is given, rspeedy's rather than Angular CLI's", () => {
  /**
   * `process.argv[2]` as rspeedy's `loadConfig` reads it for the command,
   * while the builder loads the config, and after.
   */
  const commandFor = async (
    run: (rspeedy: RspeedyModule) => AsyncIterable<unknown>,
  ) => {
    const { rspeedy } = fakeRspeedy({});
    let loading: string | undefined;
    vi.mocked(rspeedy.loadConfig).mockImplementationOnce(async () => {
      loading = process.argv[2];
      return { content: {}, configPath: path.join(root, 'lynx.config.ts') };
    });
    const before = [...process.argv];
    await firstOutput(run(rspeedy));
    expect(process.argv).toEqual(before);
    return loading;
  };

  it('is `build` under ng build', async () => {
    expect(
      await commandFor((rspeedy) =>
        runApplication({}, fakeContext().context, {
          importRspeedy: async () => rspeedy,
          importPlugin,
          importNative: vi.fn(),
        }),
      ),
    ).toBe('build');
  });

  it('is `dev` under ng serve, where Angular CLI has `serve`', async () => {
    vi.stubEnv('PORT', '');
    try {
      expect(
        await commandFor((rspeedy) =>
          runDevServer({}, fakeContext().context, {
            importRspeedy: async () => rspeedy,
            importPlugin,
            importQRCodePlugin,
          }),
        ),
      ).toBe('dev');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('loadConfigAs', () => {
  const argv = process.argv;
  afterEach(() => {
    process.argv = argv;
  });

  /**
   * A lynx.config.mjs that exports a function, as rspeedy documents.
   */
  const writeFunctionConfig = () =>
    writeFileSync(
      path.join(root, 'lynx.config.mjs'),
      'export default ({ command }) => ({ source: { entry: `./${command}.ts` } });',
    );

  it("calls a function config with the command through rspeedy's own loadConfig", async () => {
    writeFunctionConfig();
    const rspeedy = await importRspeedy();
    process.argv = ['node', 'ng', 'serve', '--port', '4200'];
    const { content } = await loadConfigAs(rspeedy, { cwd: root }, 'dev');
    expect(content['source']).toEqual({ entry: './dev.ts' });
    expect(process.argv).toEqual(['node', 'ng', 'serve', '--port', '4200']);
  });

  it('leaves arguments that had no command as they were', async () => {
    writeFunctionConfig();
    const rspeedy = await importRspeedy();
    process.argv = ['node', 'ng'];
    const { content } = await loadConfigAs(rspeedy, { cwd: root }, 'build');
    expect(content['source']).toEqual({ entry: './build.ts' });
    expect(process.argv).toEqual(['node', 'ng']);
  });

  it("puts the arguments back when the config doesn't load", async () => {
    process.argv = ['node', 'ng', 'test'];
    const failing = new Error('lynx.config.ts threw');
    await expect(
      loadConfigAs(
        {
          loadConfig: async () => {
            throw failing;
          },
        },
        { cwd: root },
        'build',
      ),
    ).rejects.toBe(failing);
    expect(process.argv).toEqual(['node', 'ng', 'test']);
  });
});

describe('dev-server builder', () => {
  // A PORT in the shell that runs the tests would win over every port these
  // tests pass, so each starts without one; the PORT tests set their own.
  beforeEach(() => {
    vi.stubEnv('PORT', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const serve = async (
    options: Parameters<typeof runDevServer>[0],
    buildTargets?: Record<string, Record<string, unknown>>,
    config?: Record<string, unknown>,
    importCheckPort?: DevServerBuilderDeps['importCheckPort'],
  ) => {
    const fake = fakeRspeedy(config);
    const ctx = fakeContext('my-app', buildTargets);
    const outputs = runDevServer(options, ctx.context, {
      importRspeedy: async () => fake.rspeedy,
      importPlugin,
      importQRCodePlugin,
      importCheckPort,
    })[Symbol.asyncIterator]();
    const first = await outputs.next();
    return { ...fake, ...ctx, outputs, first };
  };

  /**
   * Runs the port check plugin the builder gave rspeedy on `server`, as
   * Rsbuild does before the server starts.
   */
  const checkServerPort = async (
    passedConfig: () => Record<string, unknown>,
    server: { port?: number; strictPort?: boolean },
  ) => {
    const plugin = (passedConfig()['plugins'] as { name: string }[]).find(
      ({ name }) => name === 'angular-lynx:check-port',
    ) as ReturnType<typeof pluginCheckPort> | undefined;
    expect(plugin).toBeDefined();
    let modify: ((config: { server?: object }) => Promise<void>) | undefined;
    plugin!.setup({ modifyRsbuildConfig: (fn) => (modify = fn) });
    const config = { server };
    await modify!(config);
    return config.server;
  };

  it('starts the dev server, reports its URL and closes it on teardown', async () => {
    const { first, teardowns, serverClose } = await serve({});
    expect(first.value).toEqual({
      success: true,
      baseUrl: 'http://localhost:3000',
    });
    await Promise.all(teardowns.map((teardown) => teardown()));
    expect(serverClose).toHaveBeenCalled();
  });

  it("serves the build target's development configuration by default, as Angular's dev server does", async () => {
    const { raw, rspeedy, passedConfig } = await serve(
      {},
      {
        'my-app:build:development': {
          tsConfig: 'tsconfig.app.json',
          config: 'lynx.dev.ts',
          optimization: false,
          environment: ['lynx'],
        },
      },
    );
    expect(raw.getTargetOptions).toHaveBeenCalledWith({
      project: 'my-app',
      target: 'build',
      configuration: 'development',
    });
    expect(raw.validateOptions).toHaveBeenCalledWith(
      expect.objectContaining({ tsConfig: 'tsconfig.app.json' }),
      '@blotch/angular-lynx-build:application',
    );
    // The build target's rspeedy settings apply.
    expect(rspeedy.loadConfig).toHaveBeenCalledWith({
      cwd: root,
      configPath: 'lynx.dev.ts',
    });
    expect(rspeedy.createRspeedy).toHaveBeenCalledWith(
      expect.objectContaining({ environment: ['lynx'] }),
    );
    expect(passedConfig()['mode']).toBe('development');
    // And the plugin compiles with the build target's validated options.
    expect(passedConfig()['plugins']).toContainEqual(
      contextPlugin({
        workspaceRoot: root,
        project: 'my-app',
        buildOptions: {
          orientation: 'portrait',
          tsConfig: 'tsconfig.app.json',
          config: 'lynx.dev.ts',
          optimization: false,
          environment: ['lynx'],
        },
      }),
    );
  });

  it('serves the build target it is given, e.g. `ng serve -c production`', async () => {
    const { raw, passedConfig } = await serve(
      { buildTarget: 'my-app:build:production' },
      { 'my-app:build:production': { outputHashing: 'all' } },
    );
    expect(raw.getTargetOptions).toHaveBeenCalledWith({
      project: 'my-app',
      target: 'build',
      configuration: 'production',
    });
    expect(passedConfig()['mode']).toBe('production');
  });

  it('prints the Lynx Explorer QR code in full screen, unless lynx.config.ts configures it', async () => {
    const { passedConfig } = await serve({});
    expect(passedConfig()['plugins']).toContainEqual(
      qrCodePlugin({ fullscreen: true }),
    );

    const configured = { name: 'lynx:rsbuild:qrcode', options: 'custom' };
    const second = await serve({}, undefined, { plugins: [configured] });
    expect(
      (second.passedConfig()['plugins'] as { name: string }[]).filter(
        ({ name }) => name === 'lynx:rsbuild:qrcode',
      ),
    ).toEqual([configured]);
  });

  it("never rebuilds for what's written to Angular's cache, where --platform builds the native app", async () => {
    const { passedConfig } = await serve({});
    const plugin = (
      passedConfig()['plugins'] as { name: string; setup?: unknown }[]
    ).find(({ name }) => name === 'angular-lynx:ignore-watch') as
      | ReturnType<typeof pluginIgnoreWatch>
      | undefined;
    expect(plugin).toBeDefined();
    let modify: ((config: { watchOptions?: object }) => void) | undefined;
    plugin!.setup({ modifyRspackConfig: (fn) => (modify = fn) });
    const config: { watchOptions?: { ignored?: unknown } } = {};
    modify!(config);
    expect(config.watchOptions?.ignored).toEqual([
      expect.stringMatching(/[\\/]\.angular[\\/]cache\/\*\*$/),
    ]);
  });

  it("applies its own environment, port and host over the build target's and lynx.config.ts's", async () => {
    const { rspeedy, passedConfig } = await serve(
      { environment: ['web'], port: 4300, host: '127.0.0.1' },
      { 'my-app:build:development': { environment: ['lynx'] } },
      { server: { port: 3000, base: '/app' } },
    );
    expect(rspeedy.createRspeedy).toHaveBeenCalledWith(
      expect.objectContaining({ environment: ['web'] }),
    );
    expect(passedConfig()['server']).toEqual({
      port: 4300,
      host: '127.0.0.1',
      base: '/app',
    });
  });

  describe('the PORT environment variable', () => {
    it('serves on it ahead of --port and lynx.config.ts, as Angular CLI 22 does, and says so', async () => {
      vi.stubEnv('PORT', '4400');
      const { raw, passedConfig } = await serve({ port: 4300 }, undefined, {
        server: { port: 3000 },
      });
      expect(passedConfig()['server']).toEqual({ port: 4400 });
      expect(raw.logger.info).toHaveBeenCalledWith(
        'Environment variable "PORT" detected. Using port 4400.',
      );
    });

    it('lets the system pick the port for PORT=0, as Angular does', async () => {
      vi.stubEnv('PORT', '0');
      const { passedConfig } = await serve({ port: 4300 });
      expect(passedConfig()['server']).toEqual({ port: 0 });
    });

    it('ignores one that is empty or not a number', async () => {
      for (const value of ['', 'auto']) {
        vi.stubEnv('PORT', value);
        const { passedConfig } = await serve({ port: 4300 });
        expect(passedConfig()['server']).toEqual({ port: 4300 });
      }
    });
  });

  describe('a port that is taken', () => {
    // As Angular's dev server does: it asks in a terminal, or fails, rather
    // than moving to the next free port as rspeedy does.
    it("checks the port it serves on with Angular's own check, from the project's @angular/build", async () => {
      const checkPort = vi.fn(async (port: number) => port);
      const importCheckPort = vi.fn(async () => checkPort);
      const { passedConfig } = await serve(
        { port: 4300 },
        undefined,
        undefined,
        importCheckPort,
      );
      // Not before the server starts, which a fake rspeedy never does.
      expect(importCheckPort).not.toHaveBeenCalled();
      expect(
        await checkServerPort(passedConfig, passedConfig()['server'] as object),
      ).toEqual({ port: 4300, strictPort: true });
      expect(importCheckPort).toHaveBeenCalledWith(root);
      expect(checkPort).toHaveBeenCalledWith(4300, undefined);
    });

    // A server that moved off the port whoever set PORT routes to would
    // never be reached (#1190).
    it('checks the PORT environment variable and keeps the server to it', async () => {
      vi.stubEnv('PORT', '4400');
      const checkPort = vi.fn(async (port: number) => port);
      const { passedConfig } = await serve(
        { port: 4300 },
        undefined,
        undefined,
        async () => checkPort,
      );
      expect(
        await checkServerPort(passedConfig, passedConfig()['server'] as object),
      ).toEqual({ port: 4400, strictPort: true });
      expect(checkPort).toHaveBeenCalledWith(4400, undefined);
    });

    it('says how to install @angular/build when the project has none', async () => {
      const { passedConfig } = await serve({ port: 4300 });
      await expect(
        checkServerPort(passedConfig, { port: 4300 }),
      ).rejects.toThrow('@angular/build is not installed.');
    });
  });

  it("leaves the asset prefix to rspeedy, which points it at the server, unlike ng build's", async () => {
    const { passedConfig } = await serve({});
    expect(passedConfig()['environments']).toEqual({ lynx: {}, web: {} });
  });

  it("leaves lynx.config.ts's server settings alone without port or host", async () => {
    const { passedConfig } = await serve({}, undefined, {
      server: { port: 3000 },
    });
    expect(passedConfig()['server']).toEqual({ port: 3000 });
  });

  it('reports a build target that has no such configuration', async () => {
    const { first } = await serve({}, {});
    expect(first.value).toEqual({
      success: false,
      error:
        'No options for {"project":"my-app","target":"build","configuration":"development"}',
    });
  });

  it('reports a dev server that fails to start', async () => {
    const fake = fakeRspeedy();
    fake.instance.startDevServer.mockRejectedValueOnce(
      new Error('port in use'),
    );
    const outputs = runDevServer({}, fakeContext().context, {
      importRspeedy: async () => fake.rspeedy,
      importPlugin,
      importQRCodePlugin,
    })[Symbol.asyncIterator]();
    expect((await outputs.next()).value).toEqual({
      success: false,
      error: 'port in use',
    });
    expect((await outputs.next()).done).toBe(true);
  });

  describe('--platform', () => {
    const serveApp = async (
      options: Parameters<typeof runDevServer>[0],
      buildNativeApp = vi.fn(async () => ({ artifacts: [], projectDir: '' })),
      buildTarget: Record<string, unknown> = {},
    ) => {
      installAngularBuild('22.2.2');
      const fake = fakeRspeedy();
      const ctx = fakeContext('my-app', {
        'my-app:build:development': {
          appId: 'com.example.app',
          optimization: false,
          ...buildTarget,
        },
      });
      const importNative = vi.fn(async () => ({ buildNativeApp }) as never);
      const outputs = runDevServer(options, ctx.context, {
        importRspeedy: async () => fake.rspeedy,
        importPlugin,
        importQRCodePlugin,
        importNative,
      })[Symbol.asyncIterator]();
      const first = await outputs.next();
      return { ...fake, ...ctx, first, outputs, buildNativeApp, importNative };
    };

    it("builds the development app from the build target's options and opens it, loading from the server", async () => {
      const { first, buildNativeApp, instance, raw } = await serveApp({
        platform: 'ios',
        device: 'iPhone 18 Pro',
      });
      expect(first.value).toEqual({
        success: true,
        baseUrl: 'http://localhost:3000',
      });
      // After the server is up, so the app finds it.
      expect(instance.startDevServer).toHaveBeenCalled();
      const workDir = path.join(
        root,
        '.angular/cache/22.2.2/my-app/lynx-native',
      );
      expect(buildNativeApp).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: 'ios',
          projectRoot: root,
          workDir,
          projectName: 'my-app',
          packageVersion: '2.0.0',
          outputDir: path.join(workDir, 'serve/ios'),
          app: expect.objectContaining({ appId: 'com.example.app' }),
          run: { device: 'iPhone 18 Pro' },
          devServer: {
            bundleUrl: 'http://192.168.1.20:3000/main.lynx.bundle',
          },
        }),
      );
      expect(instance.getNormalizedConfig).toHaveBeenCalledWith({
        environment: 'lynx',
      });
      expect(raw.logger.info).toHaveBeenCalledWith(
        'The ios app loads from http://192.168.1.20:3000/main.lynx.bundle and reloads on every edit.',
      );
    });

    it('opens it where --run would without --device', async () => {
      const { buildNativeApp } = await serveApp({ platform: 'android' });
      expect(buildNativeApp).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: 'android',
          run: { device: undefined },
        }),
      );
    });

    it('keeps serving the web preview and Lynx Explorer', async () => {
      // An empty list, the build target's default, builds every environment.
      const { rspeedy, passedConfig, first } = await serveApp({
        platform: 'ios',
        environment: [],
      });
      expect(first.value).toEqual(expect.objectContaining({ success: true }));
      expect(rspeedy.createRspeedy).toHaveBeenCalledWith(
        expect.objectContaining({ environment: [] }),
      );
      expect(passedConfig()['plugins']).toContainEqual(
        qrCodePlugin({ fullscreen: true }),
      );
    });

    it("tells the plugin the app it opens, not the build target's platform", async () => {
      /**
       * The platform the plugin's context gives the device-feature checks.
       */
      const pluginPlatform = (passedConfig: () => Record<string, unknown>) =>
        (
          (passedConfig()['plugins'] as unknown[]).find(
            (plugin) =>
              (plugin as { name?: string }).name === 'lynx:angular-cli-context',
          ) as { context: { buildOptions: Record<string, unknown> } }
        ).context.buildOptions['platform'];
      // The build target builds iOS, but this server opens the Android app,
      // so the device-feature checks mustn't warn about iOS's settings.
      const android = await serveApp({ platform: 'android' }, undefined, {
        platform: 'ios',
      });
      expect(pluginPlatform(android.passedConfig)).toBe('android');
      // Without --platform, the server's bundle may run in either app.
      const either = await serveApp({}, undefined, { platform: 'ios' });
      expect(pluginPlatform(either.passedConfig)).toBeUndefined();
    });

    it("doesn't load the native builder without --platform", async () => {
      const { importNative } = await serveApp({});
      expect(importNative).not.toHaveBeenCalled();
    });

    it('reports a native build that fails, and stops', async () => {
      const { first, outputs } = await serveApp(
        { platform: 'android' },
        vi.fn(async () => {
          throw new Error('No emulator is running');
        }),
      );
      expect(first.value).toEqual({
        success: false,
        error: 'No emulator is running',
      });
      expect((await outputs.next()).done).toBe(true);
    });

    it.each([
      [
        { device: 'iPhone 18 Pro' },
        '--device picks where --platform opens the app. Add --platform ios or --platform android.',
      ],
      [
        { platform: 'ios', environment: ['web'] },
        "--platform opens the app on the lynx environment's bundle, which --environment leaves out (web).",
      ],
    ])('fails before serving for %o', async (options, error) => {
      const { first, instance, buildNativeApp } = await serveApp(
        options as Parameters<typeof runDevServer>[0],
      );
      expect(first.value).toEqual({ success: false, error });
      expect(instance.startDevServer).not.toHaveBeenCalled();
      expect(buildNativeApp).not.toHaveBeenCalled();
    });

    it("fails when lynx.config.ts's dev.assetPrefix isn't the server's URL", async () => {
      installAngularBuild('22.2.2');
      const fake = fakeRspeedy();
      fake.instance.getNormalizedConfig.mockReturnValue({
        dev: { assetPrefix: '/' },
      });
      const buildNativeApp = vi.fn();
      const outputs = runDevServer({ platform: 'ios' }, fakeContext().context, {
        importRspeedy: async () => fake.rspeedy,
        importPlugin,
        importQRCodePlugin,
        importNative: async () => ({ buildNativeApp }) as never,
      })[Symbol.asyncIterator]();
      expect((await outputs.next()).value).toEqual({
        success: false,
        error:
          '--platform needs the lynx environment\'s dev.assetPrefix to be the dev server\'s URL, which the app loads from; lynx.config.ts sets it to "/".',
      });
      expect(buildNativeApp).not.toHaveBeenCalled();
    });
  });

  it('needs a project', async () => {
    const outputs = runDevServer({}, fakeContext(null as never).context)[
      Symbol.asyncIterator
    ]();
    expect((await outputs.next()).value).toEqual({
      success: false,
      error: 'The builder needs a project target.',
    });
  });
});

/**
 * A schema of @angular/build's, which its `exports` don't list.
 */
const angularSchema = (builder: string) =>
  JSON.parse(
    readFileSync(
      path.join(
        path.dirname(
          createRequire(__filename).resolve('@angular/build/package.json'),
        ),
        'src/builders',
        builder,
        'schema.json',
      ),
      'utf8',
    ),
  );

describe('unit-test builder', () => {
  /** This repository's root, which has @angular/build and its esbuild. */
  const REPOSITORY = path.resolve(import.meta.dirname, '../../..');

  /**
   * @angular/build's unit-test builder, recording what it was handed.
   */
  const fakeAngularBuild = () => {
    const calls: {
      options: Record<string, unknown>;
      context: BuilderContext;
      extensions: Parameters<AngularBuildModule['executeUnitTestBuilder']>[2];
    }[] = [];
    const angularBuild: AngularBuildModule = {
      executeUnitTestBuilder: async function* (options, context, extensions) {
        calls.push({ options: options as never, context, extensions });
        yield { success: true };
      },
    };
    return { angularBuild, calls };
  };

  /** The background realm's build, as the builder makes it for the run. */
  const REALM: BackgroundRealmBuild = {
    manifest: '/app/node_modules/.cache/realm/manifest.json',
    plugin: { name: 'angular-lynx-background-realm', setup: () => {} },
  };

  /**
   * Runs the builder as `ng test` does. `options` are what Angular CLI hands
   * it, and `configured` is the test target as angular.json has it, which
   * the builder reads to tell an empty list the user wrote from one Angular
   * CLI filled in.
   */
  const test = async (
    options: Record<string, unknown> = {},
    {
      testingLibrary = false,
      configured = {} as Record<string, unknown>,
      appPolyfills = undefined as string[] | undefined,
      metadata = { root: '' } as Record<string, unknown>,
      fileReplacements = undefined as unknown,
      browser = undefined as string | undefined,
      // The build target's `config` option; null leaves it out.
      config = 'lynx.config.ts' as string | null,
      rspeedyConfig = {} as Record<string, unknown> | Error,
      onLoadConfig = () => {},
      optimization = undefined as boolean | undefined,
      createRealm = vi.fn<UnitTestBuilderDeps['createBackgroundRealmBuild']>(
        async () => REALM,
      ),
      v8Version = '14.6.202.34',
      assertSameRelease = vi.fn<UnitTestBuilderDeps['assertSameRelease']>(
        async () => {},
      ),
    } = {},
  ) => {
    // The project's lynx.config.ts, as rspeedy loads it.
    const loadConfig = vi.fn<RspeedyModule['loadConfig']>(async () => {
      onLoadConfig();
      if (rspeedyConfig instanceof Error) {
        throw rspeedyConfig;
      }
      return {
        content: rspeedyConfig,
        configPath: path.join(root, 'lynx.config.ts'),
      };
    });
    const { mergeRspeedyConfig } = (await importRspeedy()) as unknown as {
      mergeRspeedyConfig: RspeedyConfigModule['mergeRspeedyConfig'];
    };
    const importRspeedyDep = vi.fn(async () => ({
      loadConfig,
      mergeRspeedyConfig,
    }));
    const { angularBuild, calls } = fakeAngularBuild();
    const ctx = fakeContext('my-app', {
      'my-app:build:development': {
        tsConfig: 'tsconfig.app.json',
        appId: 'com.example.app',
        platform: 'ios',
        ...(config !== null && { config }),
        environment: ['lynx'],
        ...(appPolyfills && { polyfills: appPolyfills }),
        ...(fileReplacements !== undefined && { fileReplacements }),
        ...(browser !== undefined && { browser }),
        ...(optimization !== undefined && { optimization }),
      },
      'my-app:lib:development': { project: 'ng-package.json' },
      'my-app:test': configured,
    });
    ctx.raw.target = { project: 'my-app', target: 'test' };
    ctx.raw.getProjectMetadata = vi.fn(async () => metadata) as never;
    const result = await firstOutput(
      runUnitTest(options as never, ctx.context, {
        importAngularBuild: async () => angularBuild,
        hasTestingLibrary: () => testingLibrary,
        assertSameRelease,
        createBackgroundRealmBuild: createRealm,
        importRspeedy: importRspeedyDep,
        // This repository's esbuild, which Angular's build runs here.
        isDefinable: (_, name, code) => isDefinable(REPOSITORY, name, code),
        v8Version,
      }),
    );
    return {
      ...ctx,
      result,
      createRealm,
      loadConfig,
      importRspeedy: importRspeedyDep,
      assertSameRelease,
      ...calls[0]!,
    };
  };

  const buildTarget = {
    project: 'my-app',
    target: 'build',
    configuration: 'development',
  };
  const LYNX_GLOBALS = '@blotch/angular-lynx-build/unit-test/lynx-globals';

  describe('the release check (issue #1529)', () => {
    it("checks the runtime, which the specs' transforms import, is the builders' release", async () => {
      const { assertSameRelease, result } = await test();
      expect(result).toEqual({ success: true });
      expect(assertSameRelease).toHaveBeenCalledWith(path.join(root, ''), [
        '@blotch/angular-lynx',
      ]);
    });

    it('checks the testing library too when the project has it', async () => {
      const { assertSameRelease } = await test({}, { testingLibrary: true });
      expect(assertSameRelease).toHaveBeenCalledWith(expect.any(String), [
        '@blotch/angular-lynx',
        '@blotch/angular-lynx-testing-library',
      ]);
    });

    it("fails the run with the check's message, before Angular's test build starts", async () => {
      const { result, createRealm, loadConfig } = await test(
        {},
        {
          assertSameRelease: vi.fn<UnitTestBuilderDeps['assertSameRelease']>(
            async () => {
              throw new Error('the app has @blotch/angular-lynx 0.0.1');
            },
          ),
        },
      );
      expect(result).toEqual({
        success: false,
        error: 'the app has @blotch/angular-lynx 0.0.1',
      });
      expect(createRealm).not.toHaveBeenCalled();
      expect(loadConfig).not.toHaveBeenCalled();
    });

    it('reports a thrown value that is not an Error', async () => {
      const { result } = await test(
        {},
        {
          assertSameRelease: vi.fn<UnitTestBuilderDeps['assertSameRelease']>(
            async () => {
              throw 'mismatch';
            },
          ),
        },
      );
      expect(result).toEqual({ success: false, error: 'mismatch' });
    });
  });

  it("runs Angular's unit-test builder with the options it was given", async () => {
    const { result, options } = await test({
      include: ['src/**/*.test.ts'],
      setupFiles: ['src/test-setup.ts'],
    });
    expect(result).toEqual({ success: true });
    expect(options).toEqual({
      include: ['src/**/*.test.ts'],
      setupFiles: ['src/test-setup.ts'],
    });
  });

  it('leaves out the empty lists Angular CLI fills in for options the user left out', async () => {
    const { options } = await test({
      reporters: [],
      browsers: [],
      coverageWatermarks: { lines: [], statements: [80, 95] },
      coverageThresholds: {},
      include: ['src/**/*.test.ts'],
    });
    expect(options).toEqual({
      coverageWatermarks: { statements: [80, 95] },
      coverageThresholds: {},
      include: ['src/**/*.test.ts'],
    });
  });

  it("loads the Lynx globals, then the testing library's setup when the project has it, after the app's polyfills", async () => {
    const without = await test();
    expect(
      (await without.context.getTargetOptions(buildTarget))['polyfills'],
    ).toEqual([LYNX_GLOBALS]);

    const { context, raw } = await test({}, { testingLibrary: true });
    raw.getTargetOptions.mockImplementation(async () => ({
      polyfills: '@angular/localize/init',
    }));
    expect((await context.getTargetOptions(buildTarget))['polyfills']).toEqual([
      '@angular/localize/init',
      LYNX_GLOBALS,
      '@blotch/angular-lynx-testing-library/setup',
    ]);
    raw.getTargetOptions.mockImplementation(async () => ({
      polyfills: ['zone.js'],
    }));
    expect((await context.getTargetOptions(buildTarget))['polyfills']).toEqual([
      'zone.js',
      LYNX_GLOBALS,
      '@blotch/angular-lynx-testing-library/setup',
    ]);
  });

  it("puts the Lynx setup after the test target's own polyfills, which replace the app's", async () => {
    const { options, context } = await test(
      { polyfills: ['zone.js'] },
      { testingLibrary: true, appPolyfills: ['@angular/localize/init'] },
    );
    const polyfills = [
      'zone.js',
      LYNX_GLOBALS,
      '@blotch/angular-lynx-testing-library/setup',
    ];
    // Angular 22.3 reads the option, and takes it over the build target's
    // polyfills: without the Lynx setup in it, no test would have `__DEV__`.
    expect(options['polyfills']).toEqual(polyfills);
    // Angular 22.2 reads the build target's only.
    expect((await context.getTargetOptions(buildTarget))['polyfills']).toEqual(
      polyfills,
    );
  });

  it("keeps the app's polyfills when Angular CLI fills in an empty list for a test target that names none", async () => {
    const { options, context } = await test(
      { polyfills: [] },
      { appPolyfills: ['@angular/localize/init'] },
    );
    // Handed on, the empty list would replace the app's polyfills and the
    // Lynx setup with nothing.
    expect(options).toEqual({});
    expect((await context.getTargetOptions(buildTarget))['polyfills']).toEqual([
      '@angular/localize/init',
      LYNX_GLOBALS,
    ]);
  });

  it("loads only the Lynx setup when angular.json gives the test target an empty list, which drops the app's polyfills", async () => {
    const { options, context } = await test(
      { polyfills: [] },
      { configured: { polyfills: [] }, appPolyfills: ['zone.js'] },
    );
    expect(options).toEqual({ polyfills: [LYNX_GLOBALS] });
    expect((await context.getTargetOptions(buildTarget))['polyfills']).toEqual([
      LYNX_GLOBALS,
    ]);
  });

  it('keeps the Lynx setup out of the polyfills bundle Angular makes when a polyfill is a local file', async () => {
    const { context } = await test(
      {},
      { testingLibrary: true, appPolyfills: ['src/polyfills.ts'] },
    );
    // A local file makes Angular bundle every polyfill's packages, for a
    // browser, where the testing library's setup can't import `node:events`.
    // External, it stays an import Vitest resolves in node_modules.
    expect(
      (await context.getTargetOptions(buildTarget))['externalDependencies'],
    ).toEqual([LYNX_GLOBALS, '@blotch/angular-lynx-testing-library/setup']);
  });

  it('hands Angular a Lynx build target as an Angular one, with the options both builders share', async () => {
    const { context, raw } = await test();
    expect(await context.getBuilderNameForTarget(buildTarget)).toBe(
      '@angular/build:application',
    );
    expect(await context.getTargetOptions(buildTarget)).toEqual({
      tsConfig: 'tsconfig.app.json',
      // Imported images, fonts and media load as file URLs, as in the app.
      loader: ASSET_LOADERS,
      externalDependencies: [LYNX_GLOBALS],
      polyfills: [LYNX_GLOBALS],
    });
    expect(ASSET_LOADERS).toMatchObject({ '.png': 'file', '.ttf': 'file' });
    // Everything else is the real context's.
    expect(context.workspaceRoot).toBe(root);
    context.reportStatus('testing');
    expect(raw.reportStatus).toHaveBeenCalledWith('testing');
  });

  it('leaves other build targets alone', async () => {
    const { context, raw } = await test();
    raw.getBuilderNameForTarget.mockImplementation(
      async () => '@angular/build:ng-packagr',
    );
    const target = {
      project: 'my-app',
      target: 'lib',
      configuration: 'development',
    };
    expect(await context.getBuilderNameForTarget(target)).toBe(
      '@angular/build:ng-packagr',
    );
    expect(await context.getTargetOptions(target)).toEqual({
      project: 'ng-package.json',
    });
  });

  describe("lynx.config.ts's source.define (issue #1601)", () => {
    /**
     * The define Angular's test build is handed, and the realm's.
     */
    const definedFor = async (
      rspeedyConfig: Record<string, unknown> | Error,
      testingLibrary = true,
    ) => {
      const run = await test({}, { testingLibrary, rspeedyConfig });
      return {
        ...run,
        define: (await run.context.getTargetOptions(buildTarget))['define'],
        realm: run.createRealm.mock.calls[0]?.[0].define,
      };
    };

    it("compiles the specs and the realm with it, the lynx environment's over the top level's", async () => {
      const { define, realm } = await definedFor({
        source: { define: { __DEV_MENU__: 'false', __NAME__: '"app"' } },
        environments: {
          lynx: { source: { define: { __DEV_MENU__: 'true' } } },
          // Not the native bundle's, which the specs stand for. Not one of
          // RUNTIME_FLAGS either, which are left out whatever sets them.
          web: { source: { define: { __WEB_ONLY__: 'true' } } },
        },
      });
      const expected = { __DEV_MENU__: 'true', __NAME__: '"app"' };
      expect(define).toEqual(expected);
      expect(realm).toEqual(expected);
    });

    it('compiles the specs with it without the testing library too', async () => {
      const { define, createRealm } = await definedFor(
        { source: { define: { __DEV_MENU__: 'true' } } },
        false,
      );
      expect(define).toEqual({ __DEV_MENU__: 'true' });
      expect(createRealm).not.toHaveBeenCalled();
    });

    it("writes the values that aren't code as rspack does, and defines an object's members by their paths", async () => {
      const { define, raw } = await definedFor({
        source: {
          define: {
            FLAG: true,
            COUNT: 2,
            NOTHING: null,
            MISSING: undefined,
            BIG: 10n,
            LIST: [1, '"x"'],
            'process.env': { MODE: '"dev"', HOST: 'globalThis.host' },
            'import.meta.env.API': JSON.stringify('https://example.com'),
            // Left out, as rspack can't write a symbol either.
            ID: Symbol('id'),
            // Written `[undefined, 1]`, which esbuild refuses: not a literal.
            MIXED: [Symbol('item'), 1],
            SHAPE: { kind: '"box"', id: Symbol('id') },
          },
        },
      });
      expect(define).toEqual({
        FLAG: 'true',
        COUNT: '2',
        NOTHING: 'null',
        MISSING: 'undefined',
        BIG: '10n',
        LIST: '[1, "x"]',
        // The object as a whole isn't a literal, but its members are what
        // code reads.
        'process.env.MODE': '"dev"',
        'process.env.HOST': 'globalThis.host',
        'import.meta.env.API': '"https://example.com"',
        SHAPE: '{"kind": "box"}',
        'SHAPE.kind': '"box"',
      });
      const literal = await definedFor({
        source: { define: { 'process.env': { MODE: '"dev"' } } },
      });
      expect(raw.logger.warn).toHaveBeenCalledWith(
        expect.stringMatching(/: MIXED$/),
      );
      expect(literal.define).toEqual({
        'process.env': '{"MODE": "dev"}',
        'process.env.MODE': '"dev"',
      });
    });

    it("leaves out what esbuild can't define, and names it", async () => {
      const { define, raw } = await definedFor({
        source: {
          define: {
            SUM: '1 + 2',
            'typeof window': '"object"',
            PATTERN: /a/g,
            DOUBLE: (n: number) => n * 2,
            OK: 'true',
          },
        },
      });
      expect(define).toEqual({ OK: 'true' });
      expect(raw.logger.warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /source\.define.*: SUM, typeof window, PATTERN, DOUBLE$/,
        ),
      );
    });

    it('leaves out the flags the build sets for each thread, which the tests set as globals', async () => {
      const { define, realm } = await definedFor({
        source: {
          define: { __MAIN_THREAD__: 'false', __DEV__: 'false', OK: 'true' },
        },
      });
      // `false` would send the specs into the background thread's branches.
      expect(define).toEqual({ OK: 'true' });
      expect(realm).toEqual({ OK: 'true' });
      // The globals the tests get, which the list follows.
      const globals = readFileSync(
        path.join(import.meta.dirname, 'unit-test/lynx-globals.mjs'),
        'utf8',
      );
      expect(
        [...globals.matchAll(/^\s+(__\w+__):/gm)].map((m) => m[1]),
      ).toEqual(RUNTIME_FLAGS);
    });

    it("loads the config of the project the build target belongs to, as that project's build does", async () => {
      const run = await test({}, { testingLibrary: true });
      run.raw.getProjectMetadata.mockImplementation((async (name: string) =>
        name === 'app' ? { root: 'projects/app' } : { root: '' }) as never);
      run.raw.getTargetOptions.mockImplementation((async (target: {
        project: string;
      }) =>
        target.project === 'app'
          ? {
              browser: 'projects/app/src/main.ts',
              config: 'lynx.config.ts',
            }
          : {}) as never);
      run.loadConfig.mockClear();
      run.createRealm.mockClear();
      run.loadConfig.mockImplementation(async () => ({
        content: {
          source: {
            entry: './src/lynx-main.ts',
            define: { __DEV_MENU__: 'true' },
          },
        },
        configPath: path.join(root, 'projects/app/lynx.config.ts'),
      }));
      await firstOutput(
        runUnitTest(
          { buildTarget: 'app:build:development' },
          run.raw as unknown as BuilderContext,
          {
            importAngularBuild: async () => fakeAngularBuild().angularBuild,
            hasTestingLibrary: () => true,
            assertSameRelease: async () => {},
            createBackgroundRealmBuild: run.createRealm,
            importRspeedy: run.importRspeedy,
            isDefinable: () => true,
            v8Version: '14.6.202.34',
          },
        ),
      );
      expect(run.loadConfig).toHaveBeenCalledWith({
        cwd: path.join(root, 'projects/app'),
        configPath: 'lynx.config.ts',
      });
      expect(run.createRealm).toHaveBeenCalledWith(
        expect.objectContaining({
          // The test project's, which the specs are built for.
          projectRoot: root,
          // Relative to the app's project, as its build has it.
          appEntries: [path.join(root, 'projects/app/src/lynx-main.ts')],
          define: { __DEV_MENU__: 'true' },
        }),
      );
    });

    it('hands Angular no define when the config sets none, or has none', async () => {
      expect((await definedFor({ source: {} })).define).toBeUndefined();
      const { context, importRspeedy } = await test(
        {},
        { testingLibrary: false, config: null },
      );
      expect(importRspeedy).not.toHaveBeenCalled();
      expect(
        (await context.getTargetOptions(buildTarget))['define'],
      ).toBeUndefined();
    });

    it("runs the specs without it, and says why, when the config doesn't load", async () => {
      const { result, define, raw } = await definedFor(
        new Error('Cannot find module tailwindcss'),
        false,
      );
      expect(result).toEqual({ success: true });
      expect(define).toBeUndefined();
      expect(raw.logger.warn).toHaveBeenCalledWith(
        "ng test couldn't load the project's rspeedy config, so the specs " +
          'get none of its source.define: Cannot find module tailwindcss',
      );
    });

    it("runs the specs without it, or the realm, when the build target's options can't be read", async () => {
      for (const failure of [new Error('No build target'), 'No build target']) {
        const run = await test({}, { testingLibrary: true });
        run.raw.getTargetOptions.mockImplementationOnce(async () => {
          throw failure;
        });
        run.raw.logger.warn.mockClear();
        const result = await firstOutput(
          runUnitTest({}, run.raw as unknown as BuilderContext, {
            importAngularBuild: async () => fakeAngularBuild().angularBuild,
            hasTestingLibrary: () => true,
            assertSameRelease: async () => {},
            createBackgroundRealmBuild: run.createRealm,
            importRspeedy: run.importRspeedy,
            isDefinable: () => true,
            v8Version: '14.6.202.34',
          }),
        );
        expect(result).toEqual({ success: true });
        expect(run.raw.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('No build target'),
        );
      }
    });
  });

  // The realm the testing library runs the background thread's modules in
  // (issue #1276).
  describe("Node's compile cache", () => {
    // Each test starts with the variable unset, whatever the shell that runs
    // it has, and the shell's value comes back afterwards.
    beforeEach(() => {
      vi.stubEnv('NODE_DISABLE_COMPILE_CACHE', undefined);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // V8 13.6 (Node 24) reads a class's private names from freed memory when
    // it compiles a method lazily from Node's compile cache: render() failed
    // with "Receiver must be class #…" or a SIGSEGV on a warm cache.
    it("turns it off for Vitest's workers on Node 24's V8", async () => {
      await test({}, { v8Version: '13.6.233.17' });
      expect(process.env['NODE_DISABLE_COMPILE_CACHE']).toBe('1');
    });

    it('leaves it on from V8 14, as in Node 26', async () => {
      await test({}, { v8Version: '14.6.202.34' });
      expect(process.env['NODE_DISABLE_COMPILE_CACHE']).toBeUndefined();
    });
  });

  describe('the background realm', () => {
    afterEach(() => {
      delete process.env['ANGULAR_LYNX_BACKGROUND_REALM'];
    });

    it('builds it with the testing library, and names it to the specs', async () => {
      const { createRealm, extensions } = await test(
        {},
        { testingLibrary: true, config: null },
      );
      expect(createRealm).toHaveBeenCalledWith({
        projectRoot: root,
        sourceRoot: path.join(root, 'src'),
        outputPath: path.join(
          root,
          'node_modules/.cache/angular-lynx/background-realm/my-app',
        ),
        fileReplacements: [],
        polyfills: [],
        appEntries: [],
        define: {},
      });
      expect(extensions).toEqual({ codePlugins: [REALM.plugin] });
      expect(process.env['ANGULAR_LYNX_BACKGROUND_REALM']).toBe(REALM.manifest);
    });

    it("loads the files the build target replaces as Angular's test build does", async () => {
      const { createRealm } = await test(
        { buildTarget: 'my-app:build:development' },
        {
          testingLibrary: true,
          fileReplacements: [
            {
              replace: 'src/environments/environment.ts',
              with: 'src/environments/environment.development.ts',
            },
          ],
        },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({
          fileReplacements: [
            {
              replace: path.join(root, 'src/environments/environment.ts'),
              with: path.join(
                root,
                'src/environments/environment.development.ts',
              ),
            },
          ],
        }),
      );
    });

    it("marks the app's entry, angular.json's browser, as the app's build does", async () => {
      const { createRealm } = await test(
        {},
        { testingLibrary: true, browser: 'projects/app/src/main.ts' },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({
          appEntries: [path.join(root, 'projects/app/src/main.ts')],
        }),
      );
    });

    describe("the app's entry in lynx.config.ts (issue #1582)", () => {
      /**
       * The entries the realm marks, for a project with these settings.
       */
      const markedFor = async (
        settings: Parameters<typeof test>[1],
      ): Promise<unknown> => {
        const { createRealm } = await test(
          {},
          { testingLibrary: true, browser: 'src/main.ts', ...settings },
        );
        return createRealm.mock.calls[0]![0].appEntries;
      };

      it("marks the entry lynx.config.ts sets in browser's place, relative to the project root", async () => {
        const { createRealm, loadConfig } = await test(
          {},
          {
            testingLibrary: true,
            metadata: { root: 'projects/app' },
            browser: 'projects/app/src/main.ts',
            rspeedyConfig: { source: { entry: './src/lynx-main.ts' } },
          },
        );
        expect(loadConfig).toHaveBeenCalledWith({
          cwd: path.join(root, 'projects/app'),
          configPath: 'lynx.config.ts',
        });
        expect(createRealm).toHaveBeenCalledWith(
          expect.objectContaining({
            appEntries: [path.join(root, 'projects/app/src/lynx-main.ts')],
          }),
        );
      });

      it('marks each file of a list, and of named entries, but no package', async () => {
        expect(
          await markedFor({
            rspeedyConfig: {
              source: { entry: ['some-polyfill', './src/a.ts', '/abs/b.ts'] },
            },
          }),
        ).toEqual([path.join(root, 'src/a.ts'), '/abs/b.ts']);
        expect(
          await markedFor({
            rspeedyConfig: {
              source: {
                entry: {
                  main: './src/main.ts',
                  second: ['some-polyfill', './src/second.ts'],
                  third: { import: './src/third.ts', publicPath: '/' },
                  fourth: {},
                },
              },
            },
          }),
        ).toEqual([
          path.join(root, 'src/main.ts'),
          path.join(root, 'src/second.ts'),
          path.join(root, 'src/third.ts'),
          // A named entry without an import builds rspeedy's default.
          path.join(root, 'src/index.js'),
        ]);
      });

      it("merges the lynx environment's entries, as Rsbuild does", async () => {
        // Another name adds an entry to browser's, which is named `main`.
        expect(
          await markedFor({
            rspeedyConfig: {
              environments: {
                lynx: { source: { entry: { other: './src/other.ts' } } },
                web: { source: { entry: { web: './src/web.ts' } } },
              },
            },
          }),
        ).toEqual([
          path.join(root, 'src/main.ts'),
          path.join(root, 'src/other.ts'),
        ]);
        // The same name replaces it.
        expect(
          await markedFor({
            rspeedyConfig: {
              source: { entry: './src/shared.ts' },
              environments: {
                lynx: { source: { entry: { main: './src/lynx.ts' } } },
              },
            },
          }),
        ).toEqual([path.join(root, 'src/lynx.ts')]);
        // The same name adds to a list: rspeedy keeps it as `main`'s value,
        // and Rsbuild concatenates.
        expect(
          await markedFor({
            rspeedyConfig: {
              source: { entry: ['./src/main.ts'] },
              environments: {
                lynx: { source: { entry: { main: './src/extra.ts' } } },
              },
            },
          }),
        ).toEqual([
          path.join(root, 'src/main.ts'),
          path.join(root, 'src/extra.ts'),
        ]);
      });

      it("marks browser when lynx.config.ts sets no entry, and rspeedy's default without browser", async () => {
        expect(await markedFor({ rspeedyConfig: { source: {} } })).toEqual([
          path.join(root, 'src/main.ts'),
        ]);
        expect(
          await markedFor({ browser: undefined, rspeedyConfig: {} }),
        ).toEqual([path.join(root, 'src/index.js')]);
      });

      it('reads lynx.config.ts when no config option names it', async () => {
        writeFileSync(path.join(root, 'lynx.config.ts'), 'export default {};');
        const { createRealm, loadConfig } = await test(
          {},
          {
            testingLibrary: true,
            config: null,
            rspeedyConfig: { source: { entry: './src/lynx-main.ts' } },
          },
        );
        expect(loadConfig).toHaveBeenCalledWith({
          cwd: root,
          configPath: undefined,
        });
        expect(createRealm).toHaveBeenCalledWith(
          expect.objectContaining({
            appEntries: [path.join(root, 'src/lynx-main.ts')],
          }),
        );
      });

      it("doesn't load rspeedy for a project without a config", async () => {
        const { createRealm, importRspeedy } = await test(
          {},
          { testingLibrary: true, browser: 'src/main.ts', config: null },
        );
        expect(importRspeedy).not.toHaveBeenCalled();
        expect(createRealm).toHaveBeenCalledWith(
          expect.objectContaining({
            appEntries: [path.join(root, 'src/main.ts')],
          }),
        );
      });

      describe('NODE_ENV', () => {
        const saved = process.env['NODE_ENV'];
        afterEach(() => {
          if (saved === undefined) {
            delete process.env['NODE_ENV'];
          } else {
            process.env['NODE_ENV'] = saved;
          }
        });

        /**
         * NODE_ENV as the config sees it while it loads, and after.
         */
        const nodeEnvFor = async (optimization?: boolean) => {
          let loading: string | undefined;
          const { createRealm } = await test(
            {},
            {
              testingLibrary: true,
              onLoadConfig: () => {
                loading = process.env['NODE_ENV'];
              },
              ...(optimization !== undefined && { optimization }),
            },
          );
          expect(createRealm).toHaveBeenCalled();
          return { loading, after: process.env['NODE_ENV'] };
        };

        it("loads the config in the build target's mode, as the app's build does, and clears it after", async () => {
          delete process.env['NODE_ENV'];
          // `ng test` builds with the development configuration, which turns
          // optimization off.
          expect(await nodeEnvFor(false)).toEqual({
            loading: 'development',
            after: undefined,
          });
          expect(await nodeEnvFor(true)).toEqual({
            loading: 'production',
            after: undefined,
          });
        });

        it('takes an empty NODE_ENV for unset, as the app build does, and puts it back after', async () => {
          process.env['NODE_ENV'] = '';
          expect(await nodeEnvFor(false)).toEqual({
            loading: 'development',
            after: '',
          });
        });

        it('keeps a NODE_ENV that is set', async () => {
          process.env['NODE_ENV'] = 'test';
          expect(await nodeEnvFor()).toEqual({
            loading: 'test',
            after: 'test',
          });
        });
      });

      it("gives a function config rspeedy's `build` command, as the app's build does, rather than Angular CLI's `test`", async () => {
        const argv = process.argv;
        process.argv = ['node', 'ng', 'test', '--watch=false'];
        try {
          let loading: string | undefined;
          const { createRealm } = await test(
            {},
            {
              testingLibrary: true,
              onLoadConfig: () => {
                loading = process.argv[2];
              },
            },
          );
          expect(createRealm).toHaveBeenCalled();
          expect(loading).toBe('build');
          expect(process.argv).toEqual(['node', 'ng', 'test', '--watch=false']);
        } finally {
          process.argv = argv;
        }
      });

      it("marks browser, and warns, when the config doesn't load", async () => {
        const { createRealm, raw } = await test(
          {},
          {
            testingLibrary: true,
            browser: 'src/main.ts',
            rspeedyConfig: new Error('Cannot find module tailwindcss'),
          },
        );
        expect(createRealm).toHaveBeenCalledWith(
          expect.objectContaining({
            appEntries: [path.join(root, 'src/main.ts')],
          }),
        );
        expect(raw.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('Cannot find module tailwindcss'),
        );
      });
    });

    it("loads the build target's polyfills as the background script does", async () => {
      mkdirSync(path.join(root, 'src'), { recursive: true });
      writeFileSync(path.join(root, 'src/polyfills.ts'), '');
      const { createRealm } = await test(
        // The test target's own list keeps them out of the specs, not out of
        // the background thread.
        { polyfills: [] },
        {
          testingLibrary: true,
          configured: { polyfills: [] },
          appPolyfills: ['src/polyfills.ts', 'some-polyfill'],
          metadata: { root: '', i18n: { sourceLocale: 'en-US' } },
        },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({
          polyfills: [
            '@angular/localize/init',
            path.join(root, 'src/polyfills.ts'),
            'some-polyfill',
          ],
        }),
      );
    });

    it('loads $localize once, where the polyfills load it', async () => {
      const { createRealm } = await test(
        {},
        {
          testingLibrary: true,
          appPolyfills: ['@angular/localize/init'],
          metadata: { root: '', i18n: { sourceLocale: 'en-US' } },
        },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({ polyfills: ['@angular/localize/init'] }),
      );
    });

    it("finds the app's files in the project's source root", async () => {
      const { createRealm } = await test(
        {},
        {
          testingLibrary: true,
          metadata: { root: 'projects/app', sourceRoot: 'projects/app/lib' },
        },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({
          projectRoot: path.join(root, 'projects/app'),
          sourceRoot: path.join(root, 'projects/app/lib'),
        }),
      );
    });

    it('takes the source root from a project without a root', async () => {
      const { createRealm } = await test(
        {},
        { testingLibrary: true, metadata: {} },
      );
      expect(createRealm).toHaveBeenCalledWith(
        expect.objectContaining({ sourceRoot: path.join(root, 'src') }),
      );
    });

    it('builds none without the testing library', async () => {
      const { createRealm, extensions } = await test();
      expect(createRealm).not.toHaveBeenCalled();
      expect(extensions).toBeUndefined();
      expect(process.env['ANGULAR_LYNX_BACKGROUND_REALM']).toBeUndefined();
    });

    it('runs the specs without it, and says why, when it can’t be set up', async () => {
      for (const failure of [new Error('no esbuild'), 'no esbuild']) {
        const { result, extensions, raw } = await test(
          {},
          {
            testingLibrary: true,
            createRealm: vi.fn(async () => {
              throw failure;
            }),
          },
        );
        expect(result).toEqual({ success: true });
        expect(extensions).toBeUndefined();
        expect(raw.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('no esbuild'),
        );
      }
    });

    it("builds it with the esbuild of the project's @angular/build", async () => {
      // This repository's own, which has @angular/build.
      const realm = await createBackgroundRealmBuild({
        projectRoot: REPOSITORY,
        sourceRoot: path.join(root, 'src'),
        outputPath: path.join(root, 'realm'),
        fileReplacements: [],
        polyfills: [],
        appEntries: [],
        define: {},
      });
      expect(realm.manifest).toBe(path.join(root, 'realm', 'manifest.json'));
      expect(realm.plugin.name).toBe('angular-lynx-background-realm');
    });
  });

  it('reports a project without @angular/build', async () => {
    const result = await firstOutput(
      runUnitTest({}, fakeContext().context, {
        importAngularBuild: async () => {
          throw new Error('@angular/build is not installed.');
        },
        hasTestingLibrary: () => false,
        assertSameRelease: async () => {},
        createBackgroundRealmBuild: async () => REALM,
        importRspeedy: async () => {
          throw new Error('Not loaded without the testing library.');
        },
        isDefinable: () => true,
        v8Version: '14.6.202.34',
      }),
    );
    expect(result).toEqual({
      success: false,
      error: '@angular/build is not installed.',
    });
  });

  it('needs a project', async () => {
    expect(
      await firstOutput(runUnitTest({}, fakeContext(null as never).context)),
    ).toEqual({ success: false, error: 'The builder needs a project target.' });
  });

  it("takes the same options as Angular's unit-test builder", () => {
    expect(unitTestSchema.properties).toEqual(
      angularSchema('unit-test').properties,
    );
  });

  it("passes on only options Angular's application builder knows, and classifies every option", () => {
    const angular = angularSchema('application');
    for (const option of ANGULAR_BUILD_OPTIONS) {
      expect(angular.properties).toHaveProperty(option);
    }
    // Every other option of the Lynx builder is Lynx-only. A new one must
    // be added to one list or the other.
    expect(
      Object.keys(applicationSchema.properties).filter(
        (option) => !ANGULAR_BUILD_OPTIONS.includes(option),
      ),
    ).toEqual([
      'platform',
      'run',
      'device',
      'config',
      'environment',
      'intl',
      'intlChecks',
      'cssChecks',
      'htmlElementChecks',
      'multiTouch',
      'backgroundTreeShaking',
      'eagerImports',
      'elementChecks',
      'scriptChecks',
      'scriptChecksAllow',
      'deviceFeatureChecks',
      'appName',
      'appId',
      'version',
      'buildNumber',
      'orientation',
      'edgeToEdge',
      'textScaling',
      'icon',
      'splash',
      'permissions',
      'filePicker',
      'fileSharing',
      'webSocketCookies',
      'storeReview',
      'calendar',
      'walletPasses',
      'notifications',
      'pushNotifications',
      'signInWithApple',
      'googleSignIn',
      'map',
      'pay',
      'inAppPurchases',
      'games',
      'shareTarget',
      'wifi',
      'motion',
      'backgroundAudio',
      'backgroundLocation',
      'backgroundRecording',
      'backgroundRefresh',
      'syncedStorage',
      'watchApp',
      'weather',
      'deepLinkSchemes',
      'appLinkDomains',
      'webCredentialDomains',
      'canOpenURLSchemes',
      'trackingDomains',
      'nativePlugins',
      'shortcuts',
      'widgets',
      'liveActivities',
      'ios',
      'android',
    ]);
  });

  describe('hasTestingLibrary', () => {
    const install = (packageJson: object) => {
      const dir = path.join(
        root,
        'node_modules',
        '@blotch',
        'angular-lynx-testing-library',
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify(packageJson),
      );
    };

    it('is false without the package', () => {
      expect(hasTestingLibrary(root)).toBe(false);
    });

    it("is true when it's installed, whether or not its package.json is exported", () => {
      install({ name: '@blotch/angular-lynx-testing-library' });
      expect(hasTestingLibrary(root)).toBe(true);
      install({
        name: '@blotch/angular-lynx-testing-library',
        exports: { '.': './index.js' },
      });
      expect(hasTestingLibrary(root)).toBe(true);
    });
  });
});

describe('extract-i18n builder', () => {
  const test = async (
    options: Record<string, unknown> = {},
    deps: Partial<ExtractI18nBuilderDeps> = {},
  ) => {
    const calls: {
      options: Record<string, unknown>;
      context: BuilderContext;
    }[] = [];
    const ctx = fakeContext('my-app', {
      'my-app:build': {
        browser: 'src/main.ts',
        polyfills: '@angular/localize/init',
        appId: 'com.example.app',
        platform: 'ios',
      },
    });
    const result = await runExtractI18n(options as never, ctx.context, {
      // @angular/build's extract-i18n builder, recording what it was handed.
      importAngularBuild: async () => ({
        executeExtractI18nBuilder: async (options, context) => {
          calls.push({ options: options as never, context });
          return { success: true };
        },
      }),
      hasLocalize: () => true,
      ...deps,
    });
    return { ...ctx, result, ...calls[0] };
  };

  it("runs Angular's extract-i18n builder with the options it was given", async () => {
    const { result, options } = await test({
      format: 'json',
      outputPath: 'src/locale',
    });
    expect(result).toEqual({ success: true });
    expect(options).toEqual({ format: 'json', outputPath: 'src/locale' });
  });

  it('hands Angular the Lynx build target as an Angular one, without the Lynx polyfills', async () => {
    const { context } = await test();
    const buildTarget = { project: 'my-app', target: 'build' };
    expect(await context!.getBuilderNameForTarget(buildTarget)).toBe(
      '@angular/build:application',
    );
    expect(await context!.getTargetOptions(buildTarget)).toEqual({
      browser: 'src/main.ts',
      // Angular's build fails on an imported image without a loader.
      loader: ASSET_LOADERS,
      // Nothing runs the extracted code, so the Lynx globals aren't needed.
      externalDependencies: [],
      polyfills: ['@angular/localize/init'],
    });
  });

  it('says how to set up i18n in a project without @angular/localize', async () => {
    const { result, options } = await test({}, { hasLocalize: () => false });
    expect(result).toEqual({
      success: false,
      error: expect.stringContaining(
        '`ng generate @blotch/angular-lynx:add-i18n`',
      ),
    });
    expect(options).toBeUndefined();
  });

  it('reports a project without @angular/build', async () => {
    const { result } = await test(
      {},
      {
        importAngularBuild: async () => {
          throw new Error('@angular/build is not installed.');
        },
      },
    );
    expect(result).toEqual({
      success: false,
      error: '@angular/build is not installed.',
    });
  });

  it('needs a project', async () => {
    expect(
      await runExtractI18n({}, fakeContext(null as never).context),
    ).toEqual({ success: false, error: 'The builder needs a project target.' });
  });

  it("takes the same options as Angular's extract-i18n builder", () => {
    expect(extractI18nSchema.properties).toEqual(
      angularSchema('extract-i18n').properties,
    );
  });

  describe('hasLocalize', () => {
    it('is false without the package', () => {
      expect(hasLocalize(root)).toBe(false);
    });

    it("is true when it's installed", () => {
      const dir = path.join(root, 'node_modules/@angular/localize');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: '@angular/localize',
          exports: { './package.json': './package.json' },
        }),
      );
      expect(hasLocalize(root)).toBe(true);
    });
  });
});

describe('importFromProject', () => {
  const install = (
    name: string,
    packageJson: object,
    files: Record<string, string>,
  ) => {
    const dir = path.join(root, 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name, ...packageJson }),
    );
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), content);
    }
  };

  it("imports an ESM-only package's import entry from the project", async () => {
    install(
      'esm-only',
      {
        type: 'module',
        exports: {
          '.': { types: './index.d.ts', import: './dist/index.js' },
          './package.json': './package.json',
        },
      },
      { 'dist/index.js': 'export const answer = 42;' },
    );
    expect(
      await importFromProject<{ answer: number }>('esm-only', root, ''),
    ).toMatchObject({ answer: 42 });
  });

  it('follows nested conditions and falls back to main', async () => {
    install(
      'nested',
      {
        type: 'module',
        exports: {
          '.': { node: { import: './n.js' } },
          './package.json': './package.json',
        },
      },
      { 'n.js': 'export default 1;' },
    );
    install(
      'main-only',
      { type: 'module', main: './m.js' },
      { 'm.js': 'export default 2;' },
    );
    expect(
      (await importFromProject<{ default: number }>('nested', root, ''))
        .default,
    ).toBe(1);
    expect(
      (await importFromProject<{ default: number }>('main-only', root, ''))
        .default,
    ).toBe(2);
  });

  it('says how to install a missing package', async () => {
    await expect(
      importFromProject(
        'not-installed',
        root,
        'Run npm install not-installed.',
      ),
    ).rejects.toThrow(
      'not-installed is not installed. Run npm install not-installed.',
    );
  });

  it('rejects a package without an entry point', async () => {
    install(
      'no-entry',
      { exports: { './package.json': './package.json', '.': null } },
      {},
    );
    await expect(importFromProject('no-entry', root, '')).rejects.toThrow(
      'no-entry has no ESM entry point.',
    );
  });
});

describe('nativeCacheDir', () => {
  const cacheDir = (metadata: Record<string, unknown> = {}) =>
    nativeCacheDir({
      metadata,
      workspaceRoot: root,
      projectRoot: path.join(root, 'projects/app'),
      projectName: 'app',
    });

  beforeEach(() => installAngularBuild('22.2.2'));

  it("is the project's folder in Angular's versioned cache", () => {
    expect(cacheDir()).toBe(
      path.join(root, '.angular/cache/22.2.2/app/lynx-native'),
    );
  });

  it('follows cli.cache.path, relative to the workspace or absolute', () => {
    expect(cacheDir({ cli: { cache: { path: 'tmp/ng' } } })).toBe(
      path.join(root, 'tmp/ng/22.2.2/app/lynx-native'),
    );
    const absolute = path.join(os.tmpdir(), 'ng-cache');
    expect(cacheDir({ cli: { cache: { path: absolute } } })).toBe(
      path.join(absolute, '22.2.2/app/lynx-native'),
    );
  });

  it('ignores a cache setting without a path', () => {
    expect(cacheDir({ cli: { cache: { enabled: false } } })).toBe(
      path.join(root, '.angular/cache/22.2.2/app/lynx-native'),
    );
  });
});

describe('addWatchIgnored', () => {
  const dir = path.join(path.sep, 'app', '.angular', 'cache');

  it('adds the folder as a glob, keeping the globs already ignored', () => {
    expect(addWatchIgnored(undefined, dir)).toEqual(['/app/.angular/cache/**']);
    expect(addWatchIgnored('**/.git', dir)).toEqual([
      '**/.git',
      '/app/.angular/cache/**',
    ]);
    expect(addWatchIgnored(['**/.git'], dir)).toEqual([
      '**/.git',
      '/app/.angular/cache/**',
    ]);
  });

  it('extends a RegExp, which rspack takes instead of globs', () => {
    const ignored = addWatchIgnored(/[\\/]node_modules[\\/]/i, dir);
    expect(ignored).toBeInstanceOf(RegExp);
    const regExp = ignored as RegExp;
    expect(regExp.flags).toBe('i');
    expect(regExp.test('/app/node_modules/x.js')).toBe(true);
    expect(regExp.test(path.join(dir, 'lynx-native', 'App.swift'))).toBe(true);
    expect(regExp.test(dir)).toBe(true);
    expect(regExp.test('/app/.angular/cache-other/x')).toBe(false);
    expect(regExp.test('/app/src/main.ts')).toBe(false);
  });
});
