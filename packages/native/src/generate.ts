import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ALL_NATIVE_FEATURES, type NativeFeatures } from './features.ts';
import {
  androidGames,
  androidLiveActivities,
  ICON_BACKGROUND_COLOR,
  iosGames,
  type ResolvedApp,
} from './options.ts';
import { androidWatchApp } from './android/watch-app.ts';
import { listFiles } from './files.ts';
import { liveActivityFiles, liveActivitySwift } from './ios/live-activities.ts';
import { iosWatchApp, watchAppFiles, watchAppTarget } from './ios/watch-app.ts';
import { pluginInputFiles, readNativePlugins } from './plugins.ts';

export type Platform = 'ios' | 'android';

/** The shell templates shipped in this package. */
export const TEMPLATES_DIR = fileURLToPath(
  new URL('../templates/', import.meta.url),
);

/**
 * Written into `ios/` or `android/` by eject. Its presence tells the builder
 * the folder belongs to the user now: build it as it is, never regenerate it.
 * A marker rather than the folder's mere existence, so an unrelated `ios/`
 * folder isn't mistaken for an ejected project.
 */
export const EJECT_MARKER = '.angular-lynx-ejected';

/** Whether the user has taken over a platform's project with eject. */
export const isEjected = (projectRoot: string, platform: Platform): boolean =>
  existsSync(path.join(projectRoot, platform, EJECT_MARKER));

const HASH_FILE = '.angular-lynx-hash';
const PLUGINS_HASH_FILE = '.angular-lynx-plugins-hash';

export type PlatformGenerator = {
  /**
   * Writes the config into a fresh copy of the template. `development` is
   * true for `ng serve --platform`'s development app.
   */
  readonly configure: (
    dir: string,
    app: ResolvedApp,
    projectRoot: string,
    development?: boolean,
  ) => void;
  /**
   * Takes the shells' optional native code the app doesn't use out of the
   * fresh copy, after `configure`: what the bundle doesn't name
   * (`features`), and the modules for permissions the app doesn't ask for
   * (`app`), such as biometrics. Eject keeps every feature unless its caller
   * says otherwise (renderEjectedProject's `features`): an ejected project is
   * the user's to grow.
   */
  readonly leaveOut: (
    dir: string,
    features: NativeFeatures,
    app: ResolvedApp,
  ) => void;
  /**
   * Copies the app's native plugins (`nativePlugins`) into the project and
   * writes their registration, replacing what an earlier call wrote. It
   * comes after `leaveOut`, so a plugin is checked against the shell's
   * sources the app keeps, and prepareProject calls it alone when only a
   * plugin's files changed.
   */
  readonly writePlugins: (
    dir: string,
    app: ResolvedApp,
    projectRoot: string,
  ) => void;
  /** Where the Lynx bundle and its assets go inside the native project. */
  readonly bundleDir: (dir: string) => string;
};

export type PreparedProject = {
  /** The native project to build. */
  readonly dir: string;
  /** True when the project is the user's ejected `ios/` or `android/`. */
  readonly ejected: boolean;
  /** False when the cached project matched the inputs and was reused. */
  readonly regenerated: boolean;
  /**
   * True when the cached project was reused with its plugins written again,
   * because only a plugin's files changed.
   */
  readonly pluginsUpdated?: boolean;
  /**
   * The hash of the generated project's inputs, or undefined for an ejected
   * project, whose inputs are the user's own files.
   */
  readonly hash?: string;
};

/**
 * Makes the native project for a platform ready to build: the generated one in
 * `<workDir>/<platform>`, or the user's ejected folder.
 *
 * Generation is skipped when a hash of every input (this package's version,
 * the template files, the app options and the icon and splash images) matches the last run, so
 * Xcode and Gradle keep their incremental state between builds. When only a
 * native plugin's files changed, the project is kept and its plugins written
 * again. The bundle is copied in on every build, because it changes on every
 * build.
 *
 * `ng serve --platform`'s development app is generated in a folder of its
 * own, `<workDir>/<platform>-dev`, so it and `ng build --platform`'s app each
 * keep their incremental build state, and one never regenerates or overwrites
 * the other. It gets no bundle (`bundleDir` undefined): it loads the bundle
 * from the dev server.
 */
export const prepareProject = ({
  platform,
  generator,
  projectRoot,
  workDir,
  app,
  bundleDir,
  packageVersion,
  development = false,
  features = ALL_NATIVE_FEATURES,
}: {
  readonly platform: Platform;
  readonly generator: PlatformGenerator;
  readonly projectRoot: string;
  /** Where generated projects go (see `BuildNativeAppOptions.workDir`). */
  readonly workDir: string;
  readonly app: ResolvedApp;
  /**
   * The rspeedy output folder (dist/), or undefined for the development app,
   * which takes no bundle.
   */
  readonly bundleDir: string | undefined;
  readonly packageVersion: string;
  /** The development app `ng serve --platform` runs. */
  readonly development?: boolean;
  /**
   * The optional native code the app uses (readNativeFeatures), which is in
   * the hash: an app that starts drawing on a canvas regenerates its project
   * with the canvas code back in.
   */
  readonly features?: NativeFeatures;
}): PreparedProject => {
  const ejectedDir = path.join(projectRoot, platform);
  if (isEjected(projectRoot, platform)) {
    if (bundleDir) copyBundle(bundleDir, generator.bundleDir(ejectedDir));
    return { dir: ejectedDir, ejected: true, regenerated: false };
  }

  const dir = path.join(workDir, development ? `${platform}-dev` : platform);
  // Before anything is generated, so a broken nativePlugins entry leaves the
  // last project as it was.
  readNativePlugins(app.nativePlugins, projectRoot);
  // The same for a `games` without the IDs of the store being built for.
  if (platform === 'ios') iosGames(app);
  else androidGames(app);
  // And for `liveActivities` without what the platform needs for them.
  if (platform === 'ios') liveActivitySwift(app, projectRoot);
  else androidLiveActivities(app);
  // And for a `watchApp` whose folder can't be built.
  if (platform === 'ios') iosWatchApp(app, projectRoot);
  else androidWatchApp(app, projectRoot);
  const projectHash = inputHash({
    platform,
    app,
    projectRoot,
    packageVersion,
    features,
  });
  const plugins = pluginsHash(platform, app, projectRoot);
  const hashFile = path.join(dir, HASH_FILE);
  const pluginsHashFile = path.join(dir, PLUGINS_HASH_FILE);
  const upToDate =
    existsSync(hashFile) && readFileSync(hashFile, 'utf8') === projectHash;
  const pluginsUpToDate =
    upToDate &&
    existsSync(pluginsHashFile) &&
    readFileSync(pluginsHashFile, 'utf8') === plugins;

  if (!upToDate) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    cpSync(path.join(TEMPLATES_DIR, platform), dir, { recursive: true });
    generator.configure(dir, app, projectRoot, development);
    generator.leaveOut(dir, features, app);
    writeFileSync(hashFile, projectHash);
  }
  if (!pluginsUpToDate) {
    // First, so a write that fails partway, after deleting the last copy,
    // leaves no hash that inputs restored to the last copy's would match.
    rmSync(pluginsHashFile, { force: true });
    generator.writePlugins(dir, app, projectRoot);
    writeFileSync(pluginsHashFile, plugins);
  }
  const hash = createHash('sha256')
    .update(`${projectHash}\n${plugins}`)
    .digest('hex');
  // Generated projects are build output. `ng new` already ignores Angular's
  // cache, but a moved cache (`cli.cache.path`) or an edited .gitignore may
  // not be: keep them out of the user's git without asking them to edit it.
  writeFileSync(path.join(workDir, '.gitignore'), '*\n');

  if (bundleDir) copyBundle(bundleDir, generator.bundleDir(dir));
  return {
    dir,
    ejected: false,
    regenerated: !upToDate,
    ...(upToDate && !pluginsUpToDate && { pluginsUpdated: true }),
    hash,
  };
};

/**
 * Up to 22.2.2, native builds worked in `.angular-lynx/` at the project root.
 * They now use Angular's cache, so delete the old folder rather than leave
 * hundreds of megabytes of stale Xcode and Gradle state in the user's project. Only a
 * folder with the `.gitignore` those versions wrote is ours to delete.
 */
export const removeLegacyWorkDir = (
  projectRoot: string,
  log: (message: string) => void,
): void => {
  const legacy = path.join(projectRoot, '.angular-lynx');
  const gitignore = path.join(legacy, '.gitignore');
  if (!existsSync(gitignore) || readFileSync(gitignore, 'utf8') !== '*\n') {
    return;
  }
  rmSync(legacy, { recursive: true, force: true });
  log(
    'Removed .angular-lynx/: native projects are now generated in the Angular cache',
  );
};

/**
 * Copies the native bundle and everything it references into the project,
 * replacing the previous build's copy so deleted lazy bundles don't linger.
 * Skips what rspeedy and this builder put in dist/ for other targets: the web
 * bundle and the platform output folders.
 */
export const copyBundle = (from: string, to: string): void => {
  if (!existsSync(path.join(from, 'main.lynx.bundle'))) {
    throw new Error(
      `${from} has no main.lynx.bundle. The Lynx environment of lynx.config.ts must build to this folder.`,
    );
  }
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (
      entry.name === 'ios' ||
      entry.name === 'android' ||
      entry.name.startsWith('.') ||
      entry.name.endsWith('.web.bundle')
    ) {
      continue;
    }
    cpSync(path.join(from, entry.name), path.join(to, entry.name), {
      recursive: true,
    });
  }
};

const inputHash = ({
  platform,
  app,
  projectRoot,
  packageVersion,
  features,
}: {
  readonly platform: Platform;
  readonly app: ResolvedApp;
  readonly projectRoot: string;
  readonly packageVersion: string;
  readonly features: NativeFeatures;
}): string => {
  const hash = createHash('sha256');
  // The plugins by their folders, and their Swift packages, which are in
  // the Xcode project's own file: what each registers is in pluginsHash, so
  // an edit to it updates only the plugins, as an edit to their sources
  // does.
  const options = {
    ...app,
    nativePlugins: app.nativePlugins.map((plugin) => ({
      path: plugin.path,
      packages: plugin.ios?.packages,
    })),
  };
  hash.update(
    `${packageVersion}\n${platform}\n${JSON.stringify(options)}\n${JSON.stringify(features)}\n`,
  );
  // The files the Xcode project names, for the live activities' Swift, and the
  // watch app's target: what's in the files is in pluginsHash.
  if (platform === 'ios') {
    for (const { relative } of liveActivityFiles(app, projectRoot)) {
      hash.update(`${relative}\0`);
    }
    hash.update(`${JSON.stringify(watchAppTarget(app, projectRoot))}\0`);
  } else {
    // Whether the project has the Wear OS app's module.
    hash.update(`${!!androidWatchApp(app, projectRoot)}\0`);
  }
  for (const file of listFiles(path.join(TEMPLATES_DIR, platform))) {
    hash.update(file.relative);
    hash.update(readFileSync(file.absolute));
  }
  // The images, Firebase's file and the StoreKit configuration, not just
  // their paths (which the options above hold), so replacing one with a new
  // file of the same name regenerates the project.
  // A missing file is hashed as such: generation then fails and says so.
  const { foreground, background } =
    (platform === 'android' && app.android.adaptiveIcon) || {};
  for (const file of [
    app.icon,
    foreground,
    background,
    app.splash[platform].light.image,
    app.splash[platform].dark.image,
    platform === 'android' ? app.notifications?.androidIcon : undefined,
    // Firebase's settings, which a new download of the file can change.
    platform === 'android'
      ? app.pushNotifications?.android.googleServicesFile
      : undefined,
    // The products the scheme tests purchases with, which an edit in Xcode
    // changes.
    platform === 'ios' ? app.inAppPurchases?.storeKitConfig : undefined,
  ]) {
    if (file && !ICON_BACKGROUND_COLOR.test(file)) {
      const absolute = path.resolve(projectRoot, file);
      hash.update(existsSync(absolute) ? readFileSync(absolute) : 'missing');
    }
  }
  return hash.digest('hex');
};

/**
 * A hash of the plugins' entries in angular.json, then their sources and
 * folders, the Swift of the live activities and the watch app, by path relative
 * to the project root and contents. Apart from
 * inputHash, so an edit to a plugin's entry or files updates only the
 * plugins in the project (`writePlugins`), and Xcode and
 * Gradle keep the rest of their incremental state. Each path ends in a NUL,
 * which no path has, and each file's contents start with their length, so
 * the end of one file can't be read as the next one's path; a folder has
 * `folder` in place of the length.
 */
const pluginsHash = (
  platform: Platform,
  app: ResolvedApp,
  projectRoot: string,
): string => {
  const hash = createHash('sha256');
  // JSON has no NUL outside a string's escapes, so it ends where the paths
  // start.
  hash.update(`${JSON.stringify(app.nativePlugins)}\0`);
  for (const { absolute, folder } of [
    ...pluginInputFiles(app.nativePlugins, projectRoot),
    ...(platform === 'ios'
      ? [
          ...liveActivityFiles(app, projectRoot),
          ...watchAppFiles(app, projectRoot),
        ]
      : (androidWatchApp(app, projectRoot)?.files ?? [])),
  ]) {
    const relative = path.relative(projectRoot, absolute);
    if (folder) {
      hash.update(`${relative}\0folder\0`);
      continue;
    }
    const contents = readFileSync(absolute);
    hash.update(`${relative}\0${contents.length}\0`);
    hash.update(contents);
  }
  return hash.digest('hex');
};
