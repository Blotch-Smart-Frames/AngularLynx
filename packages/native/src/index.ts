import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { androidGenerator } from './android/project.ts';
import { buildAndroid, resolveAndroidSigning } from './android/build.ts';
import { writeSiteFiles } from './app-links.ts';
import { startAndroidDevice } from './android/run.ts';
import { devBuildKey, recordDevBuild, reusableDevBuild } from './dev-build.ts';
import { readNativeFeatures } from './features.ts';
import {
  isEjected,
  type Platform,
  prepareProject,
  removeLegacyWorkDir,
} from './generate.ts';
import {
  buildIos,
  missingTeamMessage,
  resolveIosSigning,
} from './ios/build.ts';
import { resolveLynxFrameworks } from './ios/frameworks.ts';
import { iosGenerator } from './ios/project.ts';
import { startIosTarget } from './ios/run.ts';
import {
  checkWatchSdk,
  iosWatchApp,
  watchAppWarnings,
} from './ios/watch-app.ts';
import {
  androidWatchApp,
  androidWatchAppWarnings,
} from './android/watch-app.ts';
import {
  type NativeAppOptions,
  resolveAppOptions,
  withMapKey,
} from './options.ts';
import { NativeBuildError } from './process.ts';
import type { DevServerOptions, RunOptions } from './run.ts';
import { splashWarnings } from './splash.ts';

export type { Platform } from './generate.ts';
export { EJECT_MARKER, copyBundle, prepareProject } from './generate.ts';
export { renderEjectedProject } from './eject.ts';
export {
  ALL_NATIVE_FEATURES,
  NATIVE_FEATURES_FILE,
  type NativeFeatures,
  readNativeFeatures,
} from './features.ts';
export { LYNX_IOS, FRAMEWORKS_ENV } from './ios/frameworks.ts';
export type {
  AndroidOptions,
  HealthOptions,
  IosExportMethod,
  IosOptions,
  LiveActivityOptions,
  MapOptions,
  NativeAppOptions,
  Orientation,
  Permission,
  PermissionOptions,
  RemindersOptions,
  ResolvedApp,
  SplashOptions,
  WatchAppAndroidOptions,
  WatchAppOptions,
} from './options.ts';
export { NativeConfigError, resolveAppOptions } from './options.ts';
// The builder checks nativePlugins and watchApp with these on a build without
// --platform, and a repo's own checks can call them with the project's root.
export { type NativePlugin, readNativePlugins } from './plugins.ts';
export { readWatchApp } from './watch-app.ts';
export { NativeBuildError } from './process.ts';
export type { DevServerOptions, RunOptions } from './run.ts';

/**
 * The shell file that loads the app from the dev server in the development
 * build, which a project ejected before `ng serve --platform` lacks.
 */
const DEV_SERVER_SOURCE: Record<Platform, string> = {
  ios: 'App/DevServer.swift',
  android: 'app/src/debug/java/dev/angularlynx/shell/DevServer.kt',
};

export const PACKAGE_VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

export type BuildNativeAppOptions = {
  readonly platform: Platform;
  /** The Angular project's root folder (where lynx.config.ts is). */
  readonly projectRoot: string;
  /**
   * Where the generated native projects, their build state and the build
   * logs go. The builder passes the project's folder in Angular's cache, so
   * nothing is added to the project root and `ng cache clean` clears it.
   */
  readonly workDir: string;
  /** The project name, the default app name. */
  readonly projectName: string;
  /** The project's package.json version, the default app version. */
  readonly packageVersion?: string;
  /**
   * The rspeedy output folder holding main.lynx.bundle. Unused with
   * `devServer`: the development app loads the bundle from the server.
   */
  readonly bundleDir: string;
  /** Where the binaries go, e.g. dist/ios. Emptied before they're written. */
  readonly outputDir: string;
  readonly app: NativeAppOptions;
  /**
   * Install the app on a simulator, emulator or phone and open it once it's
   * built: `ng build --platform <platform> --run`.
   */
  readonly run?: RunOptions;
  /**
   * `ng serve --platform <platform>`: build the development app, which loads
   * its bundle from this dev server and reloads on every edit, and open it
   * where `run` says. Needs `run`.
   */
  readonly devServer?: DevServerOptions;
  readonly log: (message: string) => void;
  /** Where warnings go, such as an image too wide for Android's splash. */
  readonly warn?: (message: string) => void;
};

/**
 * Turns a built Lynx bundle into native binaries: generates (or reuses) the
 * shell project, copies the bundle in, and runs xcodebuild or Gradle. With
 * `run`, then installs the app on a device and opens it.
 * Returns the paths of the binaries it wrote to `outputDir`.
 */
export const buildNativeApp = async (
  options: BuildNativeAppOptions,
): Promise<{
  readonly artifacts: readonly string[];
  readonly projectDir: string;
}> => {
  const { platform, projectRoot, workDir, log, devServer } = options;
  if (devServer && !options.run) {
    throw new Error(
      'The development app is built to run on a device: pass `run` with `devServer`.',
    );
  }
  if (platform === 'ios' && process.platform !== 'darwin') {
    throw new Error(
      'Building for iOS needs macOS with Xcode installed: Apple only ships its build tools for macOS.',
    );
  }
  const resolvedApp = resolveAppOptions(options.app, {
    projectName: options.projectName,
    packageVersion: options.packageVersion,
  });
  const app = platform === 'android' ? withMapKey(resolvedApp) : resolvedApp;
  // Resolved before generating anything, so a missing secret fails in
  // milliseconds rather than after a native build. The development app is
  // signed only as far as a device needs: an iPhone takes the team's
  // development signing, never an .ipa's export, and Android's debug build
  // type always uses the debug key, so its upload key isn't read.
  const iosSigning =
    platform === 'ios'
      ? withoutExport(resolveIosSigning(app), devServer)
      : undefined;
  const androidSigning =
    platform === 'android' && !devServer
      ? resolveAndroidSigning(app)
      : undefined;

  // Before a simulator or a phone is started for a build that can't work.
  const watchApp = isEjected(projectRoot, platform)
    ? undefined
    : platform === 'ios'
      ? iosWatchApp(app, projectRoot)
      : androidWatchApp(app, projectRoot);
  if (watchApp && platform === 'ios') await checkWatchSdk(watchApp.source);

  removeLegacyWorkDir(projectRoot, log);
  const logFile = path.join(
    workDir,
    'logs',
    `${platform}${devServer ? '-dev' : ''}.log`,
  );
  mkdirSync(path.dirname(logFile), { recursive: true });
  writeFileSync(logFile, '');

  const target = !options.run
    ? undefined
    : platform === 'ios'
      ? await startIosTarget({ device: options.run.device, logFile, log })
      : await startAndroidDevice({ device: options.run.device, logFile, log });
  // An iPhone only runs a signed app, so a run without a team stops here,
  // before the project is generated and built.
  if (target?.iPhone && !iosSigning) {
    throw new NativeBuildError(await missingTeamMessage(target.iPhone.name));
  }

  const bundleDir = devServer ? undefined : options.bundleDir;
  const project = prepareProject({
    platform,
    generator: platform === 'ios' ? iosGenerator : androidGenerator,
    projectRoot,
    workDir,
    app,
    bundleDir,
    packageVersion: PACKAGE_VERSION,
    development: !!devServer,
    // The native code the bundle uses: an app that never draws on a canvas
    // leaves the canvas, WebGL and video frame code out (issue #837), and
    // one that draws only in 2D leaves out WebGL and ANGLE (issue #847).
    features: readNativeFeatures(bundleDir),
  });
  if (
    devServer &&
    project.ejected &&
    !existsSync(path.join(project.dir, DEV_SERVER_SOURCE[platform]))
  ) {
    throw new NativeBuildError(
      `The ejected ${platform}/ project has no ${DEV_SERVER_SOURCE[platform]}: it was ejected before \`ng serve --platform\` existed, so it can't load the app from the dev server. Eject again into a new folder (move ${platform}/ aside and run \`ng generate @blotch/angular-lynx:eject --platform ${platform}\`), then carry your changes over to it.`,
    );
  }
  log(
    project.ejected
      ? `Using the ejected ${platform}/ project`
      : project.regenerated
        ? `Generated the ${platform} project`
        : project.pluginsUpdated
          ? `Updated your native code in the generated ${platform} project`
          : `Reusing the generated ${platform} project (no config changes)`,
  );
  // An ejected project has the plugins' files and registration eject wrote,
  // and builds as it is.
  if (project.ejected && app.nativePlugins.length > 0) {
    (options.warn ?? log)(
      `nativePlugins doesn't apply to the ejected ${platform}/ project: it builds with the plugins' files and registration eject wrote into it. Change those in ${platform}/ itself.`,
    );
  }
  if (typeof app.watchApp === 'object') {
    if (project.ejected) {
      (options.warn ?? log)(
        `watchApp's path doesn't apply to the ejected ${platform}/ project, which builds the targets it has. Change the watch app in ${platform}/ itself.`,
      );
    } else if (watchApp) {
      log(`Building the watch app from ${watchApp.source}`);
      const warnings =
        platform === 'ios' ? watchAppWarnings : androidWatchAppWarnings;
      for (const warning of warnings(app, projectRoot)) {
        (options.warn ?? log)(warning);
      }
    } else {
      log(
        platform === 'ios'
          ? `${app.watchApp.path} has no ios folder, so the iPhone app has no watch app in it`
          : `${app.watchApp.path} has no android folder, so no Wear OS app is built`,
      );
    }
  }
  // On every build, not only when the project is generated, so a warning
  // isn't lost once the project is reused. An ejected project draws its
  // splash from its own files.
  if (!project.ejected) {
    for (const warning of splashWarnings(app, projectRoot, platform)) {
      (options.warn ?? log)(warning);
    }
  }

  // Where the app was built for, which a development build for a simulator
  // or a phone depends on as much as on the project.
  const destination = target?.iPhone?.udid ?? target?.simulator?.udid ?? '';
  // An ejected project is the user's own, whose native code may have changed
  // without anything here knowing, so it's always built.
  const devKey =
    devServer && project.hash
      ? devBuildKey(project.hash, destination)
      : undefined;
  const builtArtifacts = devKey && reusableDevBuild(options.outputDir, devKey);
  if (builtArtifacts) {
    log(`Reusing the development ${platform} app (no native changes)`);
    sayWhereWatchAppIs(builtArtifacts, log);
    await target!.launch(builtArtifacts[0]!, app, devServer);
    return { artifacts: builtArtifacts, projectDir: project.dir };
  }

  // rspeedy's clean leaves dist/ios and dist/android alone, so building one
  // platform doesn't delete the other's app. Emptying this platform's folder
  // here keeps what an earlier build wrote from outliving it: an .ipa from a
  // signed build, or the app under its old name after a rename.
  rmSync(options.outputDir, { recursive: true, force: true });

  const artifacts =
    platform === 'ios'
      ? await buildIos({
          project,
          app,
          frameworksDir: await resolveLynxFrameworks(logFile, log),
          // Apart from the release build's, so switching between `ng serve`
          // and `ng build` leaves both incremental.
          buildDir: path.join(workDir, 'build', devServer ? 'ios-dev' : 'ios'),
          outputDir: options.outputDir,
          logFile,
          log,
          signing: iosSigning,
          device: target?.iPhone,
          development: !!devServer,
          // A release build is for any simulator: it's an artifact in dist/.
          simulator: devServer ? target?.simulator : undefined,
        })
      : await buildAndroid({
          project,
          app,
          outputDir: options.outputDir,
          logFile,
          log,
          signing: androidSigning,
          development: !!devServer,
        });
  if (devKey) recordDevBuild(options.outputDir, devKey, artifacts);
  if (devServer) sayWhereWatchAppIs(artifacts, log);
  // The files the app's websites serve, beside the app. Not for the
  // development app: it's the store app's file, and the dev app's debug key
  // isn't the key the store app is signed with.
  if (!devServer) {
    await writeSiteFiles({
      platform,
      app,
      outputDir: options.outputDir,
      apk: artifacts.find((artifact) => artifact.endsWith('.apk')),
      log,
      warn: options.warn ?? log,
    });
  }
  await target?.launch(
    // The simulator's or the iPhone's .app or the .apk, not the .ipa or .aab
    // for the stores.
    artifacts.find((artifact) =>
      artifact.endsWith(platform === 'ios' ? '.app' : '.apk'),
    )!,
    app,
    devServer,
  );
  return { artifacts, projectDir: project.dir };
};

/**
 * Says where `ng serve` left the Wear OS app. It's in the build's cache, where
 * nobody would look, and nothing takes it to the watch.
 */
const sayWhereWatchAppIs = (
  artifacts: readonly string[],
  log: (message: string) => void,
): void => {
  const apk = artifacts.find((artifact) => artifact.endsWith('-watch-dev.apk'));
  if (apk) {
    log(
      `The Wear OS app is built too. To put it on your watch: adb -s <serial> install -r "${apk}"`,
    );
  }
};

/**
 * The development app never exports an .ipa, so its signing has no export.
 */
const withoutExport = (
  signing: ReturnType<typeof resolveIosSigning>,
  devServer: DevServerOptions | undefined,
): ReturnType<typeof resolveIosSigning> => {
  if (!signing || !devServer || !signing.export) return signing;
  const { export: _, ...rest } = signing;
  return rest;
};
