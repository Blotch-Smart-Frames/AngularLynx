import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { type ListedFile, listFiles } from '../files.ts';
import { removeMarkedLines } from '../features.ts';
import {
  MAX_BUILD_NUMBER,
  NativeConfigError,
  type ResolvedApp,
} from '../options.ts';
import { JVM_SOURCE, jvmDeclarations, readDependencies } from '../plugins.ts';
import { type WatchAppFolder, watchAppFolder } from '../watch-app-folder.ts';
import { stringResource } from './string-resource.ts';

/** The Gradle module that builds the Wear OS app, and its folder. */
export const WATCH_MODULE = 'watch';

/**
 * What the module's build file reads. Only the generator writes one, so it also
 * tells our module from one of that name in a project someone ejected.
 */
export const WATCH_APP_PROPERTIES = `${WATCH_MODULE}/watch-app.properties`;

const MANIFEST = 'AndroidManifest.xml';

/** What the module's manifest and resources add to the app's own. */
const ADDED = `${WATCH_MODULE}/src/angular-lynx`;

/** The phone app's icon, whichever files it's made of. */
const PHONE_RESOURCES = 'app/src/main/res';
const PHONE_ICON = 'ic_launcher';
const PHONE_ICON_FILE =
  /^(?:mipmap|drawable|values)[^/]*\/ic_launcher(?!_round)/;

/**
 * What the watch app's copy of it is called. Android Studio gives an app's own
 * icon, its background and its foreground the phone icon's names, and Gradle
 * refuses two resources of one name.
 */
const COPIED_ICON = 'angular_lynx_watch_icon';

/** An icon of the app's own, under the name Android Studio gives one. */
const OWN_ICON = /^res\/(mipmap|drawable)[^/]*\/ic_launcher\.\w+$/;

/** The list Google Play services reads an app's capabilities from. */
const CAPABILITIES = 'android_wear_capabilities';
/** The one the phone app's WatchAppModule looks for. */
const CAPABILITY = 'angular_lynx_watch';

/**
 * What's added to `buildNumber` for the Wear OS app's version code. High, since
 * the phone app's own go up towards it, with as much room again below Google
 * Play's limit.
 */
const VERSION_CODE_OFFSET = 1_000_000_000;

/** The Wear OS app in the folder `watchApp` names. */
type AndroidWatchApp = WatchAppFolder & {
  /** Its manifest's text, without the comments. */
  readonly manifest: string;
  /** The package its Kotlin shares. */
  readonly namespace: string;
  readonly versionCode: number;
  readonly dependencies: readonly string[];
  /** Whether its manifest names an icon, and a name. */
  readonly hasIcon: boolean;
  /** The resource of an icon it has and its manifest doesn't name. */
  readonly unnamedIcon?: string;
  readonly hasLabel: boolean;
  /** Whether it lists its own capabilities. */
  readonly hasCapabilities: boolean;
};

/**
 * The Wear OS app to build beside the phone app, or undefined for an app
 * without `watchApp`'s `path`, or whose folder has only an Apple Watch app.
 *
 * @throws NativeConfigError for a folder it can't be built from, or whose app
 * the phone wouldn't find.
 */
export const androidWatchApp = (
  { watchApp, buildNumber }: Pick<ResolvedApp, 'watchApp' | 'buildNumber'>,
  projectRoot: string,
): AndroidWatchApp | undefined => {
  if (typeof watchApp === 'boolean') return undefined;
  const folder = watchAppFolder(watchApp, projectRoot, 'android');
  if (!folder) return undefined;
  const { source, files } = folder;
  const manifestFile = files.find(({ relative }) => relative === MANIFEST);
  if (!manifestFile) {
    throw new NativeConfigError(
      `${source} has no ${MANIFEST}, which names the Wear OS app's activity. The folder holds what src/main does in an Android project: the manifest, the Kotlin and res.`,
    );
  }
  const manifest = readXml(manifestFile.absolute);
  const application = /<application\b[^>]*>/.exec(manifest)?.[0] ?? '';
  const hasIcon = application.includes('android:icon=');
  const iconType = hasIcon ? undefined : ownIconType(files);
  return {
    source,
    files,
    manifest,
    namespace: readNamespace(folder, manifest),
    versionCode: readVersionCode(buildNumber, watchApp.android?.buildNumber),
    dependencies:
      readDependencies(watchApp.android?.dependencies, 'watchApp') ?? [],
    hasIcon,
    ...(iconType && { unnamedIcon: `@${iconType}/ic_launcher` }),
    hasLabel: application.includes('android:label='),
    hasCapabilities: checkCapabilities(source, files),
  };
};

/**
 * Which kind of resource the app's own `ic_launcher` is, if it has one. The
 * one in `mipmap` comes first, where Android Studio puts it.
 */
const ownIconType = (files: readonly ListedFile[]): string | undefined => {
  const types = new Set(
    files.flatMap(({ relative }) => OWN_ICON.exec(relative)?.[1] ?? []),
  );
  return ['mipmap', 'drawable'].find((type) => types.has(type));
};

/**
 * The Wear OS app's version code. Google Play refuses a code that either app
 * has had, so it isn't cut to fit: the next build could get one again.
 *
 * @throws NativeConfigError when it's past Google Play's limit, or the phone
 * app's.
 */
const readVersionCode = (
  buildNumber: number,
  own: number | undefined,
): number => {
  if (own === buildNumber) {
    throw new NativeConfigError(
      `watchApp.android.buildNumber is ${own}, as the phone app's buildNumber is. Google Play takes a number only once, whichever of the two apps has it. Give the Wear OS app another, or leave it out for the phone app's with ${VERSION_CODE_OFFSET} added.`,
    );
  }
  const code = own ?? buildNumber + VERSION_CODE_OFFSET;
  if (code > MAX_BUILD_NUMBER) {
    throw new NativeConfigError(
      `buildNumber ${buildNumber} is too high to number the Wear OS app by. It gets ${VERSION_CODE_OFFSET} more, and Google Play's limit is ${MAX_BUILD_NUMBER}. Set watchApp.android.buildNumber to a number of its own.`,
    );
  }
  return code;
};

/**
 * Takes the Wear OS app's module out of a project that has none.
 */
export const leaveOutWatchModule = (dir: string): void => {
  rmSync(path.join(dir, WATCH_MODULE), { recursive: true });
  removeMarkedLines(path.join(dir, 'settings.gradle.kts'), 'wear-os');
};

/**
 * Copies the Wear OS app into its module, in place of the last build's copy,
 * and writes what the app leaves to the phone app: its name and icon, and the
 * capability the phone finds it by. Android's own merging puts them together,
 * so an error in the app's manifest has the line it has in the app's file.
 */
export const writeWatchModule = (
  dir: string,
  app: ResolvedApp,
  projectRoot: string,
): void => {
  const watchApp = androidWatchApp(app, projectRoot);
  if (!watchApp) return;
  rmSync(path.join(dir, WATCH_MODULE, 'src'), { recursive: true, force: true });
  const write = (file: string, contents: string) => {
    const absolute = path.join(dir, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
  };
  const copy = (from: string, to: string) => {
    const absolute = path.join(dir, to);
    mkdirSync(path.dirname(absolute), { recursive: true });
    copyFileSync(from, absolute);
  };

  write(
    WATCH_APP_PROPERTIES,
    [
      '# Written by @blotch/angular-lynx-native from the watch app and',
      '# watchApp in angular.json.',
      `namespace=${watchApp.namespace}`,
      `versionCode=${watchApp.versionCode}`,
      `dependencies=${watchApp.dependencies.join(' ')}`,
      '',
    ].join('\n'),
  );
  for (const { relative, absolute } of watchApp.files) {
    // Gradle compiles only what's in these two, and the Kotlin may be beside
    // the manifest, as the Swift is beside its Info.plist.
    const loose =
      JVM_SOURCE.test(relative) && !/^(?:java|kotlin)\//.test(relative);
    copy(
      absolute,
      path.posix.join(WATCH_MODULE, 'src/main', loose ? 'java' : '', relative),
    );
  }

  write(path.posix.join(ADDED, MANIFEST), addedManifest(watchApp));
  if (!watchApp.hasIcon && !watchApp.unnamedIcon) {
    const resources = path.join(dir, PHONE_RESOURCES);
    for (const { relative, absolute } of listFiles(resources)) {
      if (!PHONE_ICON_FILE.test(relative)) continue;
      const file = path.posix.join(
        ADDED,
        'res',
        relative.replace(PHONE_ICON, COPIED_ICON),
      );
      // An adaptive icon's XML names its background and foreground.
      if (relative.endsWith('.xml')) {
        write(
          file,
          readFileSync(absolute, 'utf8').replaceAll(PHONE_ICON, COPIED_ICON),
        );
      } else {
        copy(absolute, file);
      }
    }
  }
  if (!watchApp.hasLabel) {
    write(
      path.posix.join(ADDED, 'res/values/angular_lynx_watch_name.xml'),
      resources(
        `<string name="angular_lynx_watch_name" formatted="false" translatable="false">${stringResource(app.name)}</string>`,
      ),
    );
  }
  if (!watchApp.hasCapabilities) {
    write(
      path.posix.join(ADDED, 'res/values/angular_lynx_watch.xml'),
      resources(
        `<string-array name="${CAPABILITIES}" translatable="false">`,
        `    <item>${CAPABILITY}</item>`,
        '</string-array>',
      ),
    );
  }
  // Only Google Play services reads the list, so the resource shrinker would
  // take it out of a release build.
  write(
    path.posix.join(ADDED, 'res/raw/angular_lynx_keep.xml'),
    [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<resources xmlns:tools="http://schemas.android.com/tools"',
      `    tools:keep="@array/${CAPABILITIES}" />`,
      '',
    ].join('\n'),
  );
};

/**
 * What the watch app's manifest says that it doesn't get, as the Apple Watch
 * app's `Info.plist`: Gradle takes the version from the module without a word.
 */
export const androidWatchAppWarnings = (
  app: ResolvedApp,
  projectRoot: string,
): readonly string[] => {
  const watchApp = androidWatchApp(app, projectRoot);
  if (!watchApp) return [];
  const { source, manifest, versionCode } = watchApp;
  return [
    {
      key: 'android:versionName',
      value: app.version,
      from: "the phone app's version",
    },
    {
      key: 'android:versionCode',
      value: String(versionCode),
      from: `buildNumber with ${VERSION_CODE_OFFSET} added, or watchApp.android.buildNumber`,
    },
  ].flatMap(({ key, value, from }) => {
    const own = new RegExp(`\\b${key}="([^"]*)"`).exec(manifest)?.[1];
    return own === undefined || own === value
      ? []
      : [
          `${source}/${MANIFEST} has the ${key} ${own}, but the watch app gets ${value}: ${from}. Take ${key} out of the file.`,
        ];
  });
};

/**
 * The manifest merged into the app's own. Without the feature, Google Play
 * would offer the watch app to phones, in place of the phone app.
 */
const addedManifest = ({
  hasIcon,
  unnamedIcon = `@mipmap/${COPIED_ICON}`,
  hasLabel,
}: AndroidWatchApp): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
    '    <uses-feature android:name="android.hardware.type.watch" />',
    '',
    [
      '    <application',
      ...(hasIcon ? [] : [`android:icon="${unnamedIcon}"`]),
      ...(hasLabel ? [] : ['android:label="@string/angular_lynx_watch_name"']),
    ].join('\n        ') + ' />',
    '</manifest>',
    '',
  ].join('\n');

const resources = (...entries: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    ...entries.map((entry) => `    ${entry}`),
    '</resources>',
    '',
  ].join('\n');

/**
 * An XML file's text without its comments, which may have an example in them.
 */
const readXml = (file: string): string =>
  readFileSync(file, 'utf8').replaceAll(/<!--[\s\S]*?-->/g, '');

/**
 * Whether the app lists its capabilities. A list without the one the phone app
 * looks for is an error: the phone would say there's no watch app.
 */
const checkCapabilities = (
  source: string,
  files: readonly ListedFile[],
): boolean => {
  const values = files
    .filter(({ relative }) => /^res\/values[^/]*\/[^/]+\.xml$/.test(relative))
    .map(({ relative, absolute }) => ({ relative, text: readXml(absolute) }));
  const list = values.find(({ text }) => text.includes(CAPABILITIES));
  if (!list) return false;
  // In any of them, as an item can name a string.
  if (!values.some(({ text }) => text.includes(CAPABILITY))) {
    throw new NativeConfigError(
      `${source}/${list.relative} lists ${CAPABILITIES} without ${CAPABILITY}, which the phone app finds the watch app by. Add <item>${CAPABILITY}</item> to it.`,
    );
  }
  return true;
};

/**
 * The package all the app's Kotlin is in, or in packages of. It's the module's
 * namespace, which Android puts before `.CookActivity` in the manifest.
 *
 * A class the manifest names that way and no file declares is an error: Gradle
 * builds the app all the same, and it stops as it opens.
 */
const readNamespace = (
  { source, files }: WatchAppFolder,
  manifest: string,
): string => {
  const declarations = files
    .filter(({ relative }) => JVM_SOURCE.test(relative))
    .map(({ relative, absolute }) => {
      const { packageName, types } = jvmDeclarations(absolute);
      if (packageName === undefined) {
        throw new NativeConfigError(
          `${source}/${relative} has no package. Give it one, such as com.example.cook.`,
        );
      }
      return { packageName, types };
    });
  const shared = declarations
    .map(({ packageName }) => packageName.split('.'))
    .reduce((common, parts) => {
      const end = common.findIndex((part, index) => part !== parts[index]);
      return end === -1 ? common : common.slice(0, end);
    });
  if (shared.length < 2) {
    const packages = new Set(declarations.map((file) => file.packageName));
    throw new NativeConfigError(
      `The Kotlin in ${source} is in ${[...packages].join(' and ')}. Put it all in one package of two parts or more, such as com.example.cook, or in packages in it.`,
    );
  }
  const namespace = shared.join('.');
  const declared = new Set(
    declarations.flatMap(({ packageName, types }) =>
      types.map((type) => `${packageName}.${type}`),
    ),
  );
  for (const [, name] of manifest.matchAll(
    /<(?:application|activity|service|receiver|provider)\s[^>]*?\bandroid:name="([^"]*)"/g,
  )) {
    // With a dot further in, it's a whole name, and may be a library's. With
    // a `$`, it's a nested class, or a placeholder of Gradle's.
    if (/^[^.]+\.|\$/.test(name!)) continue;
    const type = `${namespace}.${name!.replace(/^\./, '')}`;
    if (!declared.has(type)) {
      throw new NativeConfigError(
        `${source}/${MANIFEST} names ${name}, which is ${type}, and no Kotlin in ${source} declares that. The watch app would stop as it opens.`,
      );
    }
  }
  return namespace;
};
