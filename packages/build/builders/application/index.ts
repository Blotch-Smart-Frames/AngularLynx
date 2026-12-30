import {
  type BuilderContext,
  type BuilderOutput,
  createBuilder,
} from '@angular-devkit/architect';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  type RspeedyInstance,
  type RspeedyModule,
  type RspeedyPluginModule,
  createRspeedy,
  importPlugin,
  importRspeedy,
} from '../rspeedy';
import { type NativeModule, importNative, readPackageVersion } from '../native';
import { nativeCacheDir } from './native-cache';
import type { ApplicationBuilderOptions } from './schema';

export type ApplicationBuilderDeps = {
  readonly importRspeedy: () => Promise<RspeedyModule>;
  readonly importPlugin: () => Promise<RspeedyPluginModule>;
  readonly importNative: () => Promise<NativeModule>;
};

const defaultDeps: ApplicationBuilderDeps = {
  importRspeedy,
  importPlugin,
  importNative,
};

const errorOutput = (error: unknown): BuilderOutput => ({
  success: false,
  error: error instanceof Error ? error.message : String(error),
});

/**
 * `ng build`: builds the Lynx bundle with rspeedy, as `rspeedy build` would,
 * then, with `--platform`, the native binaries. The Angular compile happens
 * inside rspeedy (through @blotch/rsbuild-plugin-angular-lynx, which
 * `createRspeedy` adds when lynx.config.ts doesn't), so this builder only
 * orchestrates.
 *
 * With `--watch` it reports a result after every rebuild and keeps running
 * until Angular CLI tears it down, as Angular's own application builder does.
 */
export const runApplication = async function* (
  options: ApplicationBuilderOptions,
  context: BuilderContext,
  deps: ApplicationBuilderDeps = defaultDeps,
): AsyncIterable<BuilderOutput> {
  const projectName = context.target?.project;
  if (!projectName) {
    yield { success: false, error: 'The builder needs a project target.' };
    return;
  }
  const metadata = await context.getProjectMetadata(projectName);
  const projectRoot = path.join(
    context.workspaceRoot,
    (metadata['root'] as string | undefined) ?? '',
  );
  const platforms: ('ios' | 'android')[] =
    options.platform === 'all'
      ? ['ios', 'android']
      : options.platform
        ? [options.platform]
        : [];
  if (options.watch && platforms.length > 0) {
    // A native app is built once from a finished bundle; rebuilding the
    // Xcode or Gradle project on every save would take minutes each time.
    yield {
      success: false,
      error:
        "--watch rebuilds only the Lynx bundle and can't be combined with --platform. Use `ng serve` while developing, and `ng build --platform` for the app.",
    };
    return;
  }
  const runError = checkRunOptions(options, platforms);
  if (runError) {
    yield { success: false, error: runError };
    return;
  }

  // A device build checks nativePlugins and watchApp's folder as it generates
  // the native project.
  // Checked here too without --platform, the same way and with the same
  // messages, a web-only build (a repo's verify step) catches an entry a
  // device build would fail on: a folder that's gone, a key an entry doesn't
  // take. It needs no native project, only a few stats, and a build without
  // either doesn't load the native builder at all. An ejected platform's
  // device build doesn't read them (the eject keeps the entries, and the
  // plugin's folder may be gone since), so once both are ejected nothing
  // would fail on them.
  const { nativePlugins = [], watchApp, buildNumber } = options;
  if (
    platforms.length === 0 &&
    (nativePlugins.length > 0 || typeof watchApp === 'object')
  ) {
    try {
      const native = await deps.importNative();
      const ejected = (['android', 'ios'] as const).every((platform) =>
        existsSync(path.join(projectRoot, platform, native.EJECT_MARKER)),
      );
      if (!ejected) {
        native.readNativePlugins(nativePlugins, projectRoot);
        native.readWatchApp(watchApp, projectRoot, buildNumber);
      }
    } catch (error) {
      yield errorOutput(error);
      return;
    }
  }

  let rspeedy: RspeedyInstance;
  let native: NativeModule | undefined;
  let workDir = '';
  try {
    // Load the native builder first, so a broken install fails before a
    // minute of bundling rather than after it.
    if (platforms.length > 0) {
      native = await deps.importNative();
      workDir = nativeCacheDir({
        metadata,
        workspaceRoot: context.workspaceRoot,
        projectRoot,
        projectName,
      });
    }
    rspeedy = await createRspeedy({
      command: 'build',
      rspeedy: await deps.importRspeedy(),
      plugin: await deps.importPlugin(),
      projectRoot,
      // Angular CLI already merged these: base options, the configurations
      // chosen with -c (or the default one), then command-line overrides.
      angularCli: {
        workspaceRoot: context.workspaceRoot,
        project: projectName,
        buildOptions: options,
      },
      config: options.config,
      // Native shells only load the Lynx bundle; skipping the web
      // environment halves the bundling time.
      environment: platforms.length > 0 ? ['lynx'] : options.environment,
    });
  } catch (error) {
    yield errorOutput(error);
    return;
  }

  if (options.watch) {
    yield* watchBundle(rspeedy, context);
    return;
  }

  try {
    context.reportStatus('Building the Lynx bundle');
    const { close } = await rspeedy.build();
    await close();
    const bundleDir = rspeedy.context.distPath;

    for (const platform of platforms) {
      context.reportStatus(`Building the ${platform} app`);
      const { artifacts } = await native!.buildNativeApp({
        platform,
        projectRoot,
        workDir,
        projectName,
        packageVersion: readPackageVersion(projectRoot),
        bundleDir,
        outputDir: path.join(bundleDir, platform),
        app: options,
        run: options.run ? { device: options.device } : undefined,
        log: (message) => context.logger.info(message),
        warn: (message) => context.logger.warn(message),
      });
      for (const artifact of artifacts) {
        context.logger.info(
          `  ✓ ${path.relative(context.workspaceRoot, artifact)}`,
        );
      }
    }
    yield { success: true };
  } catch (error) {
    yield errorOutput(error);
  }
};

/**
 * Checks that `--run` and `--device` come with what they need, so a mistake
 * fails before a minute of building rather than after it.
 */
const checkRunOptions = (
  options: ApplicationBuilderOptions,
  platforms: readonly string[],
): string | undefined => {
  if (options.device && !options.run) {
    return '--device picks where --run opens the app. Add --run.';
  }
  if (options.run && platforms.length === 0) {
    return '--run installs and opens the app that --platform builds. Add --platform ios or --platform android.';
  }
  if (options.device && platforms.length > 1) {
    return '--device names one simulator, emulator or phone. Use it with --platform ios or --platform android, not all.';
  }
  return undefined;
};

/**
 * `ng build --watch`: rspeedy's watch build, reporting each compile's result.
 * Compile errors fail that result but keep watching, as in Angular, so the
 * next save can fix them. Angular CLI ends the run (Ctrl+C) through the
 * teardown, which stops the watcher.
 */
const watchBundle = async function* (
  rspeedy: RspeedyInstance,
  context: BuilderContext,
): AsyncIterable<BuilderOutput> {
  const results: BuilderOutput[] = [];
  let wake: (() => void) | undefined;
  rspeedy.onAfterBuild(({ stats }) => {
    results.push({ success: !stats?.hasErrors() });
    wake?.();
  });
  try {
    context.reportStatus('Watching the Lynx bundle');
    const { close } = await rspeedy.build({ watch: true });
    context.addTeardown(close);
  } catch (error) {
    yield errorOutput(error);
    return;
  }
  for (;;) {
    while (results.length > 0) {
      yield results.shift()!;
    }
    await new Promise<void>((resolve) => (wake = resolve));
  }
};

export default createBuilder<ApplicationBuilderOptions>((options, context) =>
  runApplication(options, context),
);
