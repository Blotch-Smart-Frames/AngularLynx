import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { type ListedFile, listVisibleFiles } from '../files.ts';
import {
  NativeConfigError,
  type ResolvedApp,
  resolveWatchApp,
  type WatchAppOptions,
} from '../options.ts';
import { capture, NativeBuildError } from '../process.ts';
import type { AddedTarget } from './xcode-targets.ts';

/** The target, what it builds, and its folder in the Xcode project. */
const NAME = 'WatchApp';

const INFO_PLIST = 'Info.plist';
const ENTITLEMENTS = `${NAME}.entitlements`;

/** The icon Xcode is told to look for, in whichever catalog has it. */
const ICON = 'AppIcon';

/** The iPhone app's icon, which the watch app has too. */
const PHONE_ICON = `App/Assets.xcassets/${ICON}.appiconset/${ICON}.png`;

/**
 * The catalog the generator puts that icon in: one beside the watch app's own,
 * which may have images and no icon.
 */
const ICON_CATALOG = 'AngularLynxIcon.xcassets';

/** What to do when Xcode has no watchOS. */
const INSTALL_WATCHOS =
  "Install watchOS in Xcode's settings under Components, or run `xcodebuild -downloadPlatform watchOS`.";
const WITHOUT_WATCH_APP =
  'To build without the watch app, set watchApp to true in angular.json.';

/** The Apple Watch app in the folder `watchApp` names. */
type IosWatchApp = {
  /** Its folder as angular.json has it: `native/watch/ios`. */
  readonly source: string;
  readonly files: readonly ListedFile[];
  /** The text of its Info.plist, when it has one. */
  readonly infoPlist?: string;
  readonly hasEntitlements: boolean;
  /** Whether it has an icon of its own. */
  readonly hasIcon: boolean;
};

/**
 * The bundle ID of the watch app: the iPhone app's and then Xcode's own ending
 * for one. iOS doesn't install a watch app whose ID doesn't start with its
 * iPhone app's.
 */
export const watchAppId = (app: ResolvedApp): string => `${app.id}.watchkitapp`;

/**
 * The Apple Watch app to build with the iPhone app, or undefined for an app
 * without `watchApp`'s `path`, or whose folder has only a Wear OS app.
 *
 * @throws NativeConfigError for a folder it can't be built from, which Xcode
 * would only notice at the end of a build, or about a file it doesn't name.
 */
export const iosWatchApp = (
  { watchApp }: { readonly watchApp: boolean | WatchAppOptions },
  projectRoot: string,
): IosWatchApp | undefined => {
  if (typeof watchApp === 'boolean') return undefined;
  const isFolder = (folder: string) =>
    existsSync(folder) && statSync(folder).isDirectory();
  const root = path.resolve(projectRoot, watchApp.path);
  if (!isFolder(root)) {
    throw new NativeConfigError(
      `watchApp has the path ${watchApp.path}, which is not a folder. Give the watch app's, relative to the project root.`,
    );
  }
  const folder = path.join(root, 'ios');
  if (!isFolder(folder)) {
    if (isFolder(path.join(root, 'android'))) return undefined;
    throw new NativeConfigError(
      `${watchApp.path}, which watchApp names, has no ios folder with an Apple Watch app in Swift, and no android folder with a Wear OS app in Kotlin.`,
    );
  }
  const source = path.posix.join(watchApp.path, 'ios');
  const files = listVisibleFiles(folder);
  if (!files.some(({ relative }) => relative.endsWith('.swift'))) {
    throw new NativeConfigError(
      `${source} has no Swift in it, which the Apple Watch app is made of. To only talk to a watch app you build elsewhere, set watchApp to true.`,
    );
  }
  const entitlements = files.filter(({ relative }) =>
    relative.endsWith('.entitlements'),
  );
  const misnamed = entitlements.find(
    ({ relative }) => relative !== ENTITLEMENTS,
  );
  if (misnamed) {
    throw new NativeConfigError(
      `${source}/${misnamed.relative} isn't what the watch app is signed with. Call it ${source}/${ENTITLEMENTS}.`,
    );
  }
  const infoPlist = files.find(({ relative }) => relative === INFO_PLIST);
  return {
    source,
    files,
    ...(infoPlist && { infoPlist: readFileSync(infoPlist.absolute, 'utf8') }),
    hasEntitlements: entitlements.length > 0,
    hasIcon: checkIcon(source, files),
  };
};

/**
 * Checks angular.json's `watchApp` and the folder it names, with no native
 * project to build.
 */
export const readWatchApp = (value: unknown, projectRoot: string): void => {
  iosWatchApp({ watchApp: resolveWatchApp(value) }, projectRoot);
};

/**
 * Whether the watch app has an icon of its own. One Xcode wouldn't find, or
 * would find empty, is an error here: Xcode's names neither the file nor what
 * to call it.
 */
const checkIcon = (source: string, files: readonly ListedFile[]): boolean => {
  const sets = new Set(
    files.flatMap(
      ({ relative }) =>
        /^(?:.*\/)?[^/]+\.appiconset(?=\/)/.exec(relative) ?? [],
    ),
  );
  if (sets.size === 0) return false;
  const set = [...sets].find(
    (each) => path.posix.basename(each) === `${ICON}.appiconset`,
  );
  if (set === undefined) {
    throw new NativeConfigError(
      `${source}/${[...sets][0]} isn't the watch app's icon: Xcode looks for ${ICON}.appiconset. Rename it, or delete it to give the watch app the iPhone app's icon.`,
    );
  }
  const contents = files.find(
    ({ relative }) => relative === `${set}/Contents.json`,
  );
  if (!contents) {
    throw new NativeConfigError(
      `${source}/${set} has no Contents.json, which says what its images are for. Make the icon in Xcode, or delete the folder to give the watch app the iPhone app's.`,
    );
  }
  const images = iconImages(`${source}/${contents.relative}`, contents);
  for (const { filename } of images) {
    if (!existsSync(path.join(path.dirname(contents.absolute), filename))) {
      throw new NativeConfigError(
        `${source}/${contents.relative} names ${filename}, which isn't beside it. Add that image, or delete ${ICON}.appiconset to give the watch app the iPhone app's icon.`,
      );
    }
  }
  if (!images.some(({ watch }) => watch)) {
    throw new NativeConfigError(
      `${source}/${contents.relative} has no image for watchOS. Add { "idiom": "universal", "platform": "watchos", "size": "1024x1024", "filename": "${ICON}.png" } to its images, with that file beside it.`,
    );
  }
  return true;
};

/**
 * The images an icon's Contents.json names a file for.
 */
const iconImages = (
  label: string,
  { absolute }: ListedFile,
): readonly { readonly filename: string; readonly watch: boolean }[] => {
  let contents: {
    readonly images?: readonly {
      readonly filename?: string;
      readonly idiom?: string;
      readonly platform?: string;
    }[];
  };
  try {
    contents = JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    throw new NativeConfigError(
      `${label} is not valid JSON: ${(error as Error).message}`,
    );
  }
  return (contents.images ?? []).flatMap(({ filename, idiom, platform }) =>
    filename
      ? [
          {
            filename,
            // `watch` and `watch-marketing` are for an icon of many sizes.
            watch: platform === 'watchos' || !!idiom?.startsWith('watch'),
          },
        ]
      : [],
  );
};

/**
 * The watch app's target. As the extensions', it reads App.xcconfig: so the
 * version and the build number are the iPhone app's, whatever its Info.plist
 * says, since Xcode puts the values of build settings over the file's
 * ({@link watchAppWarnings} says so). It has settings of its own for the
 * rest, `CODE_SIGN_ENTITLEMENTS` too when there are none: it would have the
 * iPhone app's from App.xcconfig.
 *
 * It's an app, embedded in the iPhone app's Watch folder. Lynx doesn't run on
 * watches, so it links nothing of Lynx's.
 */
export const watchAppTarget = (
  app: ResolvedApp,
  projectRoot: string,
): AddedTarget | undefined => {
  const watchApp = iosWatchApp(app, projectRoot);
  if (!watchApp) return undefined;
  const { infoPlist, hasEntitlements } = watchApp;
  return {
    name: NAME,
    ids: {
      target: '06B868B88326177407E2BCF3',
      product: 'EA7A6ABF2442CE531B862814',
      embedFile: '076BC07FE401708A37247E9E',
      exceptions: '3B137B7C0A8897DF40124118',
      appExceptions: 'BE3BD1F8AE2D440501A69566',
      frameworks: '8F849EB057408E4629157AE1',
      resources: 'D1410D94B87CC0AC85B1A1D5',
      sources: '0F5AD089F3106D9111F79BA2',
      proxy: 'B1F2D249210A1046F09E53F0',
      dependency: 'FE42AB78F57D2F50A46820EB',
      debug: '056D3BE859371C081B075445',
      release: '302CE26AEA7B65F614CEE22C',
      configurations: 'C0D84BFE8385582630F3B03C',
    },
    dir: { path: NAME, id: '5325CF7CDC768F8597D28DB9' },
    product: {
      type: 'com.apple.product-type.application',
      fileType: 'wrapper.application',
      extension: 'app',
    },
    embed: {
      id: '3AFB2641192C66DDD9BAC407',
      name: 'Embed Watch Content',
      path: '$(CONTENTS_FOLDER_PATH)/Watch',
      subfolder: 16,
    },
    settings: [
      `ASSETCATALOG_COMPILER_APPICON_NAME = ${ICON};`,
      `CODE_SIGN_ENTITLEMENTS = "${hasEntitlements ? `${NAME}/${ENTITLEMENTS}` : ''}";`,
      'CODE_SIGN_STYLE = Automatic;',
      'GENERATE_INFOPLIST_FILE = YES;',
      ...(infoPlist === undefined
        ? []
        : [`INFOPLIST_FILE = ${NAME}/${INFO_PLIST};`]),
      // It would go over a name of the watch app's own.
      ...(infoPlist && plistString(infoPlist, 'CFBundleDisplayName')
        ? []
        : [
            'INFOPLIST_KEY_CFBundleDisplayName = "$(ANGULAR_LYNX_DISPLAY_NAME)";',
          ]),
      `INFOPLIST_KEY_WKCompanionAppBundleIdentifier = "${app.id}";`,
      'LD_RUNPATH_SEARCH_PATHS = (',
      '\t"$(inherited)",',
      '\t"@executable_path/Frameworks",',
      ');',
      `PRODUCT_BUNDLE_IDENTIFIER = "${watchAppId(app)}";`,
      `PRODUCT_NAME = ${NAME};`,
      'SDKROOT = watchos;',
      'SKIP_INSTALL = YES;',
      'TARGETED_DEVICE_FAMILY = 4;',
      'WATCHOS_DEPLOYMENT_TARGET = 10.0;',
    ],
    // Which Xcode would copy into the app.
    excludes: [
      ...(infoPlist === undefined ? [] : [INFO_PLIST]),
      ...(hasEntitlements ? [ENTITLEMENTS] : []),
    ],
  };
};

/**
 * The files of the watch app, for the hash of what a project is made from: an
 * edit updates only them. The target is in the hash of the project itself.
 */
export const watchAppFiles = (
  app: ResolvedApp,
  projectRoot: string,
): readonly ListedFile[] => iosWatchApp(app, projectRoot)?.files ?? [];

/**
 * Copies the watch app into the project, in place of the last build's copy, so
 * what the app deleted goes too.
 */
export const writeWatchApp = (
  dir: string,
  app: ResolvedApp,
  projectRoot: string,
): void => {
  const watchApp = iosWatchApp(app, projectRoot);
  if (!watchApp) return;
  const target = path.join(dir, NAME);
  rmSync(target, { recursive: true, force: true });
  for (const { relative, absolute } of watchApp.files) {
    const copy = path.join(target, relative);
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFileSync(absolute, copy);
  }
  if (watchApp.hasIcon) return;
  const icon = path.join(target, ICON_CATALOG, `${ICON}.appiconset`);
  mkdirSync(icon, { recursive: true });
  copyFileSync(path.join(dir, PHONE_ICON), path.join(icon, `${ICON}.png`));
  writeFileSync(
    path.join(icon, 'Contents.json'),
    `${JSON.stringify(
      {
        images: [
          {
            filename: `${ICON}.png`,
            idiom: 'universal',
            platform: 'watchos',
            size: '1024x1024',
          },
        ],
        info: { author: 'xcode', version: 1 },
      },
      null,
      2,
    )}\n`,
  );
};

/**
 * What the watch app's Info.plist says that it doesn't get: the version, the
 * build number and the IDs, which have to be the iPhone app's or go with them.
 * Xcode takes them from the build settings without a word.
 */
export const watchAppWarnings = (
  app: ResolvedApp,
  projectRoot: string,
): readonly string[] => {
  const watchApp = iosWatchApp(app, projectRoot);
  if (!watchApp?.infoPlist) return [];
  const { source, infoPlist } = watchApp;
  return [
    {
      key: 'CFBundleShortVersionString',
      value: app.version,
      setting: 'MARKETING_VERSION',
      from: "the iPhone app's version",
    },
    {
      key: 'CFBundleVersion',
      value: String(app.buildNumber),
      setting: 'CURRENT_PROJECT_VERSION',
      from: "the iPhone app's buildNumber",
    },
    {
      key: 'CFBundleIdentifier',
      value: watchAppId(app),
      setting: 'PRODUCT_BUNDLE_IDENTIFIER',
      from: "made from the iPhone app's appId",
    },
    {
      key: 'WKCompanionAppBundleIdentifier',
      value: app.id,
      setting: 'INFOPLIST_KEY_WKCompanionAppBundleIdentifier',
      from: "the iPhone app's appId",
    },
  ].flatMap(({ key, value, setting, from }) => {
    const own = plistString(infoPlist, key);
    return own === undefined || [value, `$(${setting})`].includes(own)
      ? []
      : [
          `${source}/${INFO_PLIST} has the ${key} ${own}, but the watch app gets ${value}: ${from}. Take ${key} out of the file.`,
        ];
  });
};

/**
 * The text of a key in a property list. Its comments don't count.
 */
const plistString = (plist: string, key: string): string | undefined =>
  new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`)
    .exec(plist.replaceAll(/<!--[\s\S]*?-->/g, ''))?.[1]
    ?.trim();

/**
 * Checks that Xcode can build for watchOS, which it can be installed without.
 *
 * @throws NativeBuildError saying how to install it, or do without.
 */
export const checkWatchSdk = async (source: string): Promise<void> => {
  if (await capture('xcrun', ['--sdk', 'watchos', '--show-sdk-version'])) {
    return;
  }
  throw new NativeBuildError(
    `The watch app in ${source} needs the watchOS SDK, which this Xcode doesn't have. ${INSTALL_WATCHOS} ${WITHOUT_WATCH_APP}`,
  );
};

/**
 * Adds what to do to Xcode's error about a watchOS that isn't installed though
 * its SDK is. Other failures pass through, and so do those of an app without a
 * watch app: Xcode may list what it can't build for beside another error.
 */
export const explainMissingWatchOs = (
  error: Error,
  { watchApp }: ResolvedApp,
): Error =>
  typeof watchApp === 'object' &&
  /watchOS [\d.]+ (?:is not|must be) installed/.test(error.message)
    ? new NativeBuildError(
        `Xcode can't build the watch app without watchOS. ${INSTALL_WATCHOS} ${WITHOUT_WATCH_APP}\n\n${error.message}`,
      )
    : error;
