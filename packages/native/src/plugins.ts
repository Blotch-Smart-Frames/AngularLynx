import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { listFiles } from './files.ts';
import { NativeConfigError } from './options.ts';

/**
 * The file that makes a folder a native plugin: the Swift and Kotlin it adds
 * to the generated projects, and the modules and elements to register from
 * them. An app lists its plugin folders in angular.json's `nativePlugins`.
 *
 * It has the shape of Lynx Autolink's `lynx.lib.json` (`platforms.ios.sourceDir`,
 * `platforms.android.packageName` and `sourceDir`), so the same keys mean
 * the same things, plus `modules` and `elements`, which name the classes to
 * register: Autolink finds them from markers in the sources (`@LynxNativeModule`,
 * `@LynxElement`), which Swift can't carry. It has a name of its own because
 * it isn't an Autolink library: its sources are compiled into the app, with no
 * `build.gradle` or podspec, which Lynx's Autolink tools require of a folder
 * with a `lynx.lib.json`.
 */
export const PLUGIN_MANIFEST = 'angular-lynx-plugin.json';

/** What `angular-lynx-plugin.json` holds. */
export type NativePluginManifest = {
  readonly platforms?: {
    readonly ios?: NativePluginPlatform;
    readonly android?: NativePluginPlatform & {
      /**
       * The Java package the plugin's classes are in, as Autolink's
       * `packageName`. A class named without one is in this package.
       */
      readonly packageName?: string;
      /**
       * The plugin's Android resources (`values/`, `values-night/`,
       * `drawable/`, `font/`, …), relative to the manifest, as a module's
       * `src/main/res` is laid out. Defaults to `res` in the source folder
       * when that folder is there. Autolink has no key for it: an Autolink
       * library is a Gradle module with resources of its own.
       */
      readonly resDir?: string;
    };
  };
};

/** One platform's half of a plugin. */
export type NativePluginPlatform = {
  /**
   * The folder of source files, relative to the manifest, copied into the
   * generated project: Swift on iOS, Kotlin and Java on Android. Defaults to
   * `ios` or `android`, as Autolink's does, when that folder is there.
   */
  readonly sourceDir?: string;
  /**
   * Each native module, as the name the app's code calls it by
   * (`getNativeModule('<name>')`) to its class.
   */
  readonly modules?: Readonly<Record<string, string>>;
  /**
   * Each native element, as the tag templates use (with a hyphen, as a
   * custom element's) to its `LynxUI` class.
   */
  readonly elements?: Readonly<Record<string, string>>;
};

/** A plugin's platform, checked, with its sources as an absolute path. */
export type ResolvedPluginPlatform = {
  readonly sourceDir?: string;
  readonly modules: readonly {
    readonly name: string;
    readonly className: string;
  }[];
  readonly elements: readonly {
    readonly tag: string;
    readonly className: string;
  }[];
};

/** A plugin's Android platform, checked, with its folders as absolute paths. */
export type ResolvedAndroidPlatform = ResolvedPluginPlatform & {
  readonly resDir?: string;
};

/** A plugin as the generators use it. */
export type NativePlugin = {
  /**
   * The folder's name, which the copied sources go under in the generated
   * project, so two plugins' files can't overwrite each other.
   */
  readonly name: string;
  /** The plugin's folder. */
  readonly dir: string;
  readonly ios: ResolvedPluginPlatform;
  readonly android: ResolvedAndroidPlatform;
};

type PlatformName = 'ios' | 'android';

const PLATFORM_LABEL: Record<PlatformName, string> = {
  ios: 'iOS',
  android: 'Android',
};

const PLATFORM_KEYS: Record<PlatformName, readonly string[]> = {
  ios: ['sourceDir', 'modules', 'elements'],
  android: ['packageName', 'sourceDir', 'resDir', 'modules', 'elements'],
};

/**
 * A custom element's name, as HTML has them: lowercase, starting with a
 * letter, with a hyphen, which keeps a plugin's tags apart from Lynx's
 * elements without one (`view`, `image`), and is the rule the runtime's
 * `registerNativeElement()` has.
 */
const TAG = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;

/**
 * The tags something else already draws, which a plugin's element would
 * replace without a word: a behavior added later wins on Android.
 *
 * - The runtime's `LYNX_ELEMENT_TAGS` (`packages/runtime/src/lib/lynx-document/element-tags.ts`),
 *   which a test keeps this copy of.
 * - Lynx's own on Android (`BuiltInUIRegistry` in the 4.1.0 AAR) that the
 *   runtime doesn't create: `component`, `list-container`, `inline-text`,
 *   `inline-image` and `bounce-view`.
 * - XElement's `animax-view`, which the shells leave out but the name is
 *   still XElement's.
 *
 * Tags starting with {@link RESERVED_TAG_PREFIXES} are refused too.
 */
export const RESERVED_TAGS: ReadonlySet<string> = new Set([
  // The runtime's LYNX_ELEMENT_TAGS, in its order.
  'page',
  'view',
  'text',
  'raw-text',
  'inline-truncation',
  'image',
  'scroll-view',
  'list',
  'list-item',
  'block',
  'if',
  'for',
  'frame',
  'input',
  'textarea',
  'overlay',
  'svg',
  'viewpager',
  'viewpager-item',
  'refresh',
  'refresh-header',
  'title-bar-view',
  'scroll-coordinator',
  'scroll-coordinator-header',
  'scroll-coordinator-toolbar',
  'scroll-coordinator-slot',
  'scroll-coordinator-slot-drag',
  'blur-view',
  'webview',
  'video',
  'cover-view',
  'canvas',
  'apple-sign-in-button',
  'comment',
  // Lynx's on Android, besides those.
  'component',
  'list-container',
  'inline-text',
  'inline-image',
  'bounce-view',
  // XElement's.
  'animax-view',
]);

/**
 * `x-` is XElement's (`x-svg`) and Lynx for Web's (`x-view`, `x-text`), and
 * `lynx-` Lynx for Web's own (`lynx-view`, `lynx-wrapper`).
 */
const RESERVED_TAG_PREFIXES: readonly string[] = ['x-', 'lynx-'];

/** What `getNativeModule()` takes: a JavaScript identifier. */
const MODULE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The shells' own modules are `AngularLynx…`, and their development
 * modules, in place of Lynx DevTool's, `Lynx…` (`LynxWebSocketModule`,
 * `LynxDevToolSetModule`), as Lynx's own are. A plugin's module of such a name
 * would replace one the runtime, the dev server or Lynx calls.
 */
const RESERVED_MODULE_PREFIXES: readonly string[] = ['AngularLynx', 'Lynx'];

/**
 * A Swift class in the app's module, which the registration names as it is:
 * the sources are compiled into the app, so no module prefix.
 */
const SWIFT_CLASS = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A Java package: `com.example.greeter`. */
const JVM_PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/** A fully qualified JVM class: `com.example.greeter.GreeterModule`. */
const JVM_CLASS =
  /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*\.[A-Za-z_][A-Za-z0-9_]*$/;

/** The package of the Android shell's own code, which a plugin keeps out of. */
const SHELL_PACKAGE = 'dev.angularlynx.shell';

/**
 * Reads and checks the plugins angular.json's `nativePlugins` lists, each a
 * folder relative to the project root that holds an
 * {@link PLUGIN_MANIFEST}. What's wrong is caught here, with the file's name
 * in the message: the Swift and Kotlin the generators write from a manifest
 * would otherwise fail in Xcode or Gradle, far from it.
 *
 * @param entries - `nativePlugins` from the builder options.
 * @param projectRoot - The Angular project's root folder.
 * @throws NativeConfigError for anything a build would fail on, or a name
 *   that would replace one of Lynx's or the shell's.
 */
export const readNativePlugins = (
  entries: readonly string[],
  projectRoot: string,
): readonly NativePlugin[] => {
  const plugins = entries.map((entry) => readPlugin(entry, projectRoot));

  // Case-insensitively: the folders on a Mac's disk are.
  const names = new Map<string, string>();
  for (const [index, plugin] of plugins.entries()) {
    const entry = entries[index]!;
    const other = names.get(plugin.name.toLowerCase());
    if (other !== undefined) {
      throw new NativeConfigError(
        `nativePlugins entries ${other} and ${entry} are both named "${plugin.name}". The generated projects keep each plugin's sources in a folder of its name (capitals aside): rename one of the folders.`,
      );
    }
    names.set(plugin.name.toLowerCase(), entry);
  }

  for (const platform of ['ios', 'android'] as const) {
    const modules = new Map<string, string>();
    const elements = new Map<string, string>();
    for (const [index, plugin] of plugins.entries()) {
      const entry = entries[index]!;
      for (const { name } of plugin[platform].modules) {
        const other = modules.get(name);
        if (other !== undefined) {
          throw new NativeConfigError(
            `Both ${other} and ${entry} register the ${PLATFORM_LABEL[platform]} module "${name}". A module name can be registered once.`,
          );
        }
        modules.set(name, entry);
      }
      for (const { tag } of plugin[platform].elements) {
        const other = elements.get(tag);
        if (other !== undefined) {
          throw new NativeConfigError(
            `Both ${other} and ${entry} register the ${PLATFORM_LABEL[platform]} element <${tag}>. A tag can be registered once.`,
          );
        }
        elements.set(tag, entry);
      }
    }
  }
  return plugins;
};

const readPlugin = (entry: string, projectRoot: string): NativePlugin => {
  if (path.isAbsolute(entry)) {
    throw new NativeConfigError(
      `nativePlugins entry "${entry}" is not a folder relative to the project root, e.g. "native/greeter".`,
    );
  }
  const dir = path.resolve(projectRoot, entry);
  const manifestFile = path.join(dir, PLUGIN_MANIFEST);
  // In messages, the manifest as the app lists it.
  const label = path.posix.join(
    entry.split(path.sep).join('/'),
    PLUGIN_MANIFEST,
  );
  if (!existsSync(manifestFile)) {
    throw new NativeConfigError(
      `nativePlugins entry "${entry}" has no ${PLUGIN_MANIFEST}. A native plugin is a folder with one, which says what the plugin adds to the iOS and Android projects.`,
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  } catch (error) {
    throw new NativeConfigError(
      `${label} is not valid JSON: ${(error as Error).message}`,
    );
  }
  if (!isObject(manifest)) {
    throw new NativeConfigError(`${label} must hold a JSON object.`);
  }
  for (const key of Object.keys(manifest)) {
    if (key !== 'platforms') {
      throw new NativeConfigError(
        `${label} has "${key}". A plugin has "platforms", with "ios" and "android" in it, as Lynx's lynx.lib.json does.`,
      );
    }
  }
  const platforms = manifest['platforms'] ?? {};
  if (!isObject(platforms)) {
    throw new NativeConfigError(`${label}: platforms must be an object.`);
  }
  for (const key of Object.keys(platforms)) {
    if (key !== 'ios' && key !== 'android') {
      throw new NativeConfigError(
        `${label}: platforms has "${key}". Native plugins add to "ios" and "android".`,
      );
    }
  }
  return {
    name: path.basename(dir),
    dir,
    ios: readPlatform('ios', platforms['ios'], dir, label),
    android: readPlatform('android', platforms['android'], dir, label),
  };
};

const readPlatform = (
  platform: PlatformName,
  value: unknown,
  dir: string,
  label: string,
): ResolvedAndroidPlatform => {
  if (value === undefined) return { modules: [], elements: [] };
  const field = `platforms.${platform}`;
  if (!isObject(value)) {
    throw new NativeConfigError(`${label}: ${field} must be an object.`);
  }
  for (const key of Object.keys(value)) {
    if (!PLATFORM_KEYS[platform].includes(key)) {
      throw new NativeConfigError(
        `${label}: ${field} has no "${key}". It takes ${PLATFORM_KEYS[platform].map((name) => `"${name}"`).join(', ')}.`,
      );
    }
  }

  const sourceDir = readSourceDir(value['sourceDir'], platform, dir, label);
  const resDir =
    platform === 'android'
      ? readResDir(value['resDir'], sourceDir, dir, label)
      : undefined;

  const packageName = value['packageName'];
  if (
    packageName !== undefined &&
    (typeof packageName !== 'string' ||
      !JVM_PACKAGE.test(packageName) ||
      isShellPackage(packageName))
  ) {
    throw new NativeConfigError(
      `${label}: ${field}.packageName "${String(packageName)}" is not a Java package of the plugin's own, e.g. "com.example.greeter".`,
    );
  }

  const classOf = (kind: string, key: string, name: string): string => {
    if (platform === 'ios') {
      if (!SWIFT_CLASS.test(name)) {
        throw new NativeConfigError(
          `${label}: ${field}.${kind}.${key} "${name}" is not a Swift class name. Give the class's name alone, e.g. "GreeterModule": the sources are compiled into the app.`,
        );
      }
      return name;
    }
    const qualified =
      SWIFT_CLASS.test(name) && packageName !== undefined
        ? `${packageName as string}.${name}`
        : name;
    if (!JVM_CLASS.test(qualified)) {
      throw new NativeConfigError(
        `${label}: ${field}.${kind}.${key} "${name}" is not a fully qualified class name, e.g. "com.example.greeter.GreeterModule", or a class in ${field}.packageName.`,
      );
    }
    if (isShellPackage(qualified.slice(0, qualified.lastIndexOf('.')))) {
      throw new NativeConfigError(
        `${label}: ${field}.${kind}.${key} "${name}" is in the shell's package, ${SHELL_PACKAGE}. Put the plugin's classes in a package of its own.`,
      );
    }
    return qualified;
  };

  const modules = readMap(value['modules'], `${field}.modules`, label).map(
    ([name, moduleClass]) => {
      if (!MODULE_NAME.test(name)) {
        throw new NativeConfigError(
          `${label}: ${field}.modules "${name}" is not a valid module name. Use letters, digits and underscores, as a JavaScript identifier, e.g. "Greeter".`,
        );
      }
      const prefix = RESERVED_MODULE_PREFIXES.find((reserved) =>
        name.startsWith(reserved),
      );
      if (prefix !== undefined) {
        throw new NativeConfigError(
          `${label}: ${field}.modules "${name}": ${prefix} is the prefix of the shell's and Lynx's own modules. Name the module after your app or library.`,
        );
      }
      return { name, className: classOf('modules', name, moduleClass) };
    },
  );

  const elements = readMap(value['elements'], `${field}.elements`, label).map(
    ([tag, uiClass]) => {
      if (!TAG.test(tag)) {
        throw new NativeConfigError(
          `${label}: ${field}.elements "${tag}" is not a custom element's name. Use lowercase letters and digits with a hyphen, e.g. "native-switch".`,
        );
      }
      const prefix = RESERVED_TAG_PREFIXES.find((reserved) =>
        tag.startsWith(reserved),
      );
      if (RESERVED_TAGS.has(tag) || prefix !== undefined) {
        throw new NativeConfigError(
          `${label}: ${field}.elements "${tag}" ${prefix === undefined ? 'is an element Lynx, XElement or the shell has already' : `starts with ${prefix}, which Lynx's and XElement's elements do`}. Give the element a name of its own.`,
        );
      }
      return { tag, className: classOf('elements', tag, uiClass) };
    },
  );

  return {
    ...(sourceDir !== undefined && { sourceDir }),
    ...(resDir !== undefined && { resDir }),
    modules,
    elements,
  };
};

/**
 * The platform's source folder: the one `sourceDir` names, which must be a
 * folder inside the plugin, or else `ios` or `android` when it's there, as
 * Autolink's default is.
 */
const readSourceDir = (
  sourceDir: unknown,
  platform: PlatformName,
  dir: string,
  label: string,
): string | undefined => {
  if (sourceDir === undefined) {
    const fallback = path.join(dir, platform);
    return isFolder(fallback) ? fallback : undefined;
  }
  return readFolder(sourceDir, `platforms.${platform}.sourceDir`, dir, label);
};

/**
 * The Android resource folder: the one `resDir` names, or else `res` in the
 * source folder when it's there, beside the Kotlin, as the iOS catalogs are
 * beside the Swift.
 */
const readResDir = (
  resDir: unknown,
  sourceDir: string | undefined,
  dir: string,
  label: string,
): string | undefined => {
  if (resDir === undefined) {
    const fallback = sourceDir && path.join(sourceDir, 'res');
    return fallback && isFolder(fallback) ? fallback : undefined;
  }
  return readFolder(resDir, 'platforms.android.resDir', dir, label);
};

/**
 * A folder a manifest names, which must be inside the plugin.
 */
const readFolder = (
  value: unknown,
  field: string,
  dir: string,
  label: string,
): string => {
  const resolved =
    typeof value === 'string' && !path.isAbsolute(value)
      ? path.resolve(dir, value)
      : undefined;
  const inside = resolved && path.relative(dir, resolved);
  if (!resolved || !inside || inside.startsWith('..') || !isFolder(resolved)) {
    throw new NativeConfigError(
      `${label}: ${field} "${String(value)}" is not a folder inside the plugin.`,
    );
  }
  return resolved;
};

const isFolder = (file: string): boolean =>
  existsSync(file) && statSync(file).isDirectory();

const readMap = (
  value: unknown,
  field: string,
  label: string,
): (readonly [string, string])[] => {
  if (value === undefined) return [];
  if (
    !isObject(value) ||
    !Object.values(value).every((entry) => typeof entry === 'string')
  ) {
    throw new NativeConfigError(
      `${label}: ${field} must map each name to a class name, e.g. { "Greeter": "GreeterModule" }.`,
    );
  }
  return Object.entries(value as Record<string, string>);
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isShellPackage = (name: string): boolean =>
  name === SHELL_PACKAGE || name.startsWith(`${SHELL_PACKAGE}.`);

/**
 * Every file the plugins' generated code comes from, sorted: each manifest
 * and everything under its folder. Call it once readNativePlugins has found
 * each folder's manifest.
 *
 * @param entries - `nativePlugins` from the builder options.
 * @param projectRoot - The Angular project's root folder.
 */
export const pluginInputFiles = (
  entries: readonly string[],
  projectRoot: string,
): readonly string[] =>
  entries.flatMap((entry) =>
    listFiles(path.resolve(projectRoot, entry)).map(({ absolute }) => absolute),
  );

/**
 * Copies each plugin's sources for `platform` into `<into>/<name>`, after
 * deleting what an earlier copy left there. Links are copied as the files
 * they point at, so the generated project holds no link into the app.
 *
 * @param plugins - From readNativePlugins.
 * @param platform - Which half of each plugin to copy.
 * @param into - The folder, inside the generated project, the build compiles
 *   every source file under.
 */
export const copyPluginSources = (
  plugins: readonly NativePlugin[],
  platform: PlatformName,
  into: string,
): void => {
  rmSync(into, { recursive: true, force: true });
  for (const plugin of plugins) {
    const { sourceDir } = plugin[platform];
    // Android's resources go to a folder of their own (copyPluginResources):
    // under src/main/java, Gradle reads none of them.
    const { resDir } = plugin.android;
    if (sourceDir) {
      cpSync(sourceDir, path.join(into, plugin.name), {
        recursive: true,
        dereference: true,
        filter: (source) => platform !== 'android' || source !== resDir,
      });
    }
  }
};

/**
 * The types a Swift or Objective-C file declares at its top level: `class`,
 * `struct`, `enum`, `protocol`, `actor` and `typealias` at the start of a
 * line, after any attributes and modifiers, and `@interface`. Swift compiles
 * every file of the app into one module, so two such types of one name fail
 * the build.
 *
 * @param source - The file's text.
 */
export const swiftTypeNames = (source: string): readonly string[] =>
  [
    ...source.matchAll(
      /^(?:@\w+(?:\([^)]*\))?\s+|(?:public|internal|private|fileprivate|open|final)\s+)*(?:class|struct|enum|protocol|actor|typealias)\s+([A-Za-z_]\w*)/gm,
    ),
    ...source.matchAll(/^@interface\s+([A-Za-z_]\w*)/gm),
  ].map(([, name]) => name!);

/**
 * Checks that no plugin's Swift declares a type the iOS shell or another
 * plugin declares: the app's sources are one Swift module, and Xcode's
 * "invalid redeclaration" names neither the plugin nor the fix.
 *
 * @param plugins - From readNativePlugins.
 * @param appDir - The generated project's App/ folder, with the shell's
 *   sources and not yet the plugins'.
 * @throws NativeConfigError naming the plugin's file and the type.
 */
export const checkSwiftTypes = (
  plugins: readonly NativePlugin[],
  appDir: string,
): void => {
  const declared = new Map<string, string>();
  for (const file of readdirSync(appDir)) {
    if (/\.(swift|h|m)$/.test(file)) {
      for (const name of swiftTypeNames(
        readFileSync(path.join(appDir, file), 'utf8'),
      )) {
        declared.set(name, 'the shell');
      }
    }
  }
  for (const plugin of plugins) {
    const { sourceDir } = plugin.ios;
    if (!sourceDir) continue;
    for (const { relative, absolute } of listFiles(sourceDir)) {
      if (!/\.(swift|h|m)$/.test(relative)) continue;
      const file = path.posix.join(plugin.name, relative);
      for (const name of swiftTypeNames(readFileSync(absolute, 'utf8'))) {
        const other = declared.get(name);
        if (other !== undefined) {
          throw new NativeConfigError(
            `The native plugin file ${file} declares ${name}, which ${other} declares too, and the app's Swift is one module. Give the plugin's types a prefix of its own, e.g. ${pascal(plugin.name)}${name}.`,
          );
        }
        declared.set(name, `the plugin file ${file}`);
      }
    }
  }
};

/**
 * Checks that no plugin's Kotlin or Java is in the Android shell's package,
 * where a class of the same name as one of the shell's would fail the build.
 *
 * @param plugins - From readNativePlugins.
 * @throws NativeConfigError naming the plugin's file.
 */
export const checkJvmPackages = (plugins: readonly NativePlugin[]): void => {
  for (const plugin of plugins) {
    const { sourceDir } = plugin.android;
    if (!sourceDir) continue;
    for (const { relative, absolute } of listFiles(sourceDir)) {
      if (!/\.(kt|java)$/.test(relative)) continue;
      const declared = /^\s*package\s+([\w.]+)/m.exec(
        readFileSync(absolute, 'utf8'),
      )?.[1];
      if (declared !== undefined && isShellPackage(declared)) {
        throw new NativeConfigError(
          `The native plugin file ${path.posix.join(plugin.name, relative)} is in the shell's package, ${SHELL_PACKAGE}. Put the plugin's classes in a package of its own.`,
        );
      }
    }
  }
};

/** A resource a plugin or the shell defines, as `R` names it. */
export type AndroidResource = {
  /** `R`'s inner class: `color`, `style`, `drawable`, … */
  readonly type: string;
  /** `R`'s field, with a style's dots as underscores (`R.style.Theme_App`). */
  readonly name: string;
  /** The file that defines it, as messages name it. */
  readonly file: string;
};

/**
 * The folders Android reads resources from, before any qualifier
 * (`values-night`, `drawable-hdpi`). A folder of any other name is skipped
 * by Gradle without a word.
 */
const ANDROID_RESOURCE_FOLDERS: ReadonlySet<string> = new Set([
  'anim',
  'animator',
  'color',
  'drawable',
  'font',
  'interpolator',
  'layout',
  'menu',
  'mipmap',
  'navigation',
  'raw',
  'transition',
  'values',
  'xml',
]);

/** The values elements whose `R` class has another name than the element's. */
const VALUE_TYPES: Readonly<Record<string, string>> = {
  'declare-styleable': 'styleable',
  'string-array': 'array',
  'integer-array': 'array',
};

/**
 * Values elements that define no resource of their own, and ids, which
 * Android merges rather than refuses: two layouts that both say `@+id/title`
 * share one.
 */
const NOT_DEFINED: ReadonlySet<string> = new Set([
  'eat-comment',
  'skip',
  'public',
  'public-group',
  'staging-public-group',
  'overlayable',
  'id',
]);

/**
 * Every resource in an Android resource folder, as Gradle's merger and
 * `R` see them: a file's by its folder's type and its name before the
 * first dot (`drawable-hdpi/photo.9.png` is `drawable/photo`), and each
 * value in a values file by its element. What Gradle would skip or refuse is
 * refused here, with the file's name.
 *
 * @param resDir - The resource folder, laid out as `src/main/res`.
 * @param label - The folder as messages name it.
 * @throws NativeConfigError for a file or folder Android reads no
 *   resources from.
 */
export const androidResources = (
  resDir: string,
  label: string,
): readonly AndroidResource[] =>
  visibleEntries(resDir).flatMap((folderName) => {
    const folder = path.join(resDir, folderName);
    const folderLabel = path.posix.join(label, folderName);
    if (!isFolder(folder)) {
      throw new NativeConfigError(
        `${folderLabel} is not in a resource folder, such as values/ or drawable/.`,
      );
    }
    const type = folderName.split('-')[0]!;
    if (!ANDROID_RESOURCE_FOLDERS.has(type)) {
      throw new NativeConfigError(
        `${folderLabel} is not a folder Android reads resources from, such as values/, values-night/, drawable/ or font/.`,
      );
    }
    return visibleEntries(folder).flatMap((fileName) => {
      const file = path.join(folder, fileName);
      const fileLabel = path.posix.join(folderLabel, fileName);
      if (isFolder(file)) {
        throw new NativeConfigError(
          `${fileLabel}: Android reads no folders inside a resource folder. Put its files in ${type}/ itself.`,
        );
      }
      if (type !== 'values') {
        return [{ type, name: fileName.split('.')[0]!, file: fileLabel }];
      }
      if (!fileName.endsWith('.xml')) {
        throw new NativeConfigError(
          `${fileLabel}: a values folder holds XML files.`,
        );
      }
      return valueResources(readFileSync(file, 'utf8'), fileLabel);
    });
  });

/**
 * A folder's entries, sorted, without the hidden ones (`.DS_Store`), which
 * Gradle skips too.
 */
const visibleEntries = (dir: string): readonly string[] =>
  readdirSync(dir)
    .filter((name) => !name.startsWith('.'))
    .sort((a, b) => a.localeCompare(b));

/**
 * The resources a values file defines: each element of `<resources>`, and
 * each attribute a `<declare-styleable>` declares with its format or its
 * `<enum>` or `<flag>` values. One with neither, `<attr name="tone"/>` or
 * `<attr name="tone"></attr>`, is a use of an attribute defined elsewhere,
 * as Android's resource compiler reads it. A style's items, an array's and
 * a plural's are not resources, so only those depths count. Comments, CDATA
 * and the XML declaration are taken out first, as they may hold anything.
 */
const valueResources = (
  xml: string,
  file: string,
): readonly AndroidResource[] => {
  const text = xml.replace(
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g,
    '',
  );
  const found: AndroidResource[] = [];
  const open: string[] = [];
  // The open styleable attribute with no format, until a value of its own
  // shows that it declares the attribute; its closing tag ends it.
  let undeclared: AndroidResource | undefined;
  for (const [, closing, tag, attributes, selfClosing] of text.matchAll(
    /<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g,
  )) {
    if (closing) {
      open.pop();
      undeclared = undefined;
      continue;
    }
    const depth = open.length;
    if (!selfClosing) open.push(tag!);
    if (undeclared !== undefined && (tag === 'enum' || tag === 'flag')) {
      found.push(undeclared);
      undeclared = undefined;
      continue;
    }
    const attribute = (name: string): string | undefined =>
      new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
        .exec(attributes!)
        ?.slice(1)
        .find((value) => value !== undefined);
    const styleableAttr =
      depth === 2 && open[1] === 'declare-styleable' && tag === 'attr';
    const type =
      depth === 1
        ? tag === 'item'
          ? attribute('type')
          : (VALUE_TYPES[tag!] ?? tag)
        : styleableAttr
          ? 'attr'
          : undefined;
    const name = attribute('name');
    // A name with a package (`android:text`) is that package's resource.
    if (
      type === undefined ||
      NOT_DEFINED.has(type) ||
      name === undefined ||
      name.includes(':')
    ) {
      continue;
    }
    const resource = { type, name: name.replace(/[.-]/g, '_'), file };
    if (!styleableAttr || attribute('format') !== undefined) {
      found.push(resource);
    } else if (!selfClosing) {
      undeclared = resource;
    }
  }
  return found;
};

/**
 * Checks that no plugin's Android resources define one the shell or another
 * plugin defines. Gradle merges every resource folder of the app into one
 * `R`, so the same name would fail the build as a duplicate, or, across
 * qualifiers (`values` and `values-night`), quietly give the app one
 * plugin's resource in the other's place. A plugin may define a resource
 * again under its own qualifiers, which is how it has a night color.
 *
 * @param plugins - From readNativePlugins.
 * @param appDir - The generated project's `app/` folder, with the shell's
 *   resources (`src/main/res`, `src/debug/res`) and the `resValue`s in its
 *   `build.gradle.kts`.
 * @throws NativeConfigError naming the plugin's file and the resource.
 */
export const checkAndroidResources = (
  plugins: readonly NativePlugin[],
  appDir: string,
): void => {
  const defined = new Map<
    string,
    { readonly owner: string; readonly by: string }
  >();
  const key = ({ type, name }: AndroidResource) => `${type}/${name}`;
  for (const set of ['main', 'debug', 'release']) {
    const res = path.join(appDir, 'src', set, 'res');
    if (!isFolder(res)) continue;
    for (const resource of androidResources(res, `src/${set}/res`)) {
      defined.set(key(resource), {
        owner: '',
        by: `the shell defines too (${resource.file})`,
      });
    }
  }
  const gradle = path.join(appDir, 'build.gradle.kts');
  if (existsSync(gradle)) {
    for (const [, type, name] of readFileSync(gradle, 'utf8').matchAll(
      /resValue\(\s*"(\w+)",\s*"(\w+)"/g,
    )) {
      defined.set(`${type}/${name}`, {
        owner: '',
        by: 'the shell defines too (build.gradle.kts)',
      });
    }
  }
  for (const plugin of plugins) {
    const { resDir } = plugin.android;
    if (!resDir) continue;
    const label = path.posix.join(
      plugin.name,
      path.relative(plugin.dir, resDir).split(path.sep).join('/'),
    );
    for (const resource of androidResources(resDir, label)) {
      const other = defined.get(key(resource));
      if (other === undefined) {
        defined.set(key(resource), {
          owner: plugin.name,
          by: `the plugin file ${resource.file} defines too`,
        });
      } else if (other.owner !== plugin.name) {
        throw new NativeConfigError(
          `The native plugin file ${resource.file} defines the ${resource.type} ${resource.name}, which ${other.by}, and an app has one R. Give the plugin's resources a prefix of its own, e.g. ${plugin.name.replace(/[^A-Za-z0-9]+/g, '_')}_${resource.name}.`,
        );
      }
    }
  }
};

/**
 * Copies each plugin's Android resource folder to `<into>/<name>`, after
 * deleting what an earlier copy left there. Each is a resource folder of the
 * app module of its own (the template's `build.gradle.kts` adds every folder
 * in `into`), so a plugin's `values/colors.xml` sits beside the shell's file
 * of that name rather than over it. Links are copied as the files they
 * point at.
 *
 * @param plugins - From readNativePlugins and checkAndroidResources.
 * @param into - The folder, inside the generated project, Gradle reads the
 *   plugins' resource folders from.
 */
export const copyPluginResources = (
  plugins: readonly NativePlugin[],
  into: string,
): void => {
  rmSync(into, { recursive: true, force: true });
  for (const plugin of plugins) {
    const { resDir } = plugin.android;
    if (resDir) {
      cpSync(resDir, path.join(into, plugin.name), {
        recursive: true,
        dereference: true,
      });
    }
  }
};

/** The source files Xcode compiles rather than copies into the app. */
const IOS_SOURCE = /\.(swift|m|mm|c|cc|cpp|cxx|h|hh|hpp|metal)$/;

/**
 * Checks that no plugin's iOS resources take a name the shell's or another
 * plugin's have. App/ is a synchronized folder, so Xcode builds whatever the
 * plugins' folders hold: their asset catalogs (`.xcassets`) are compiled
 * with the shell's into the app's one `Assets.car`, where two assets of a
 * name leave one, with only a warning; and every other file that isn't a
 * source (a font, a JSON file, a `.lproj` folder's strings) is copied to the
 * top of the app, out of its folders, where two files of a name fail the
 * build with "Multiple commands produce".
 *
 * @param plugins - From readNativePlugins.
 * @param appDir - The generated project's App/ folder. Only its own catalogs
 *   and files are the shell's: a copy of the plugins may be in App/Plugins.
 * @throws NativeConfigError naming the plugin's file and the name.
 */
export const checkIosResources = (
  plugins: readonly NativePlugin[],
  appDir: string,
): void => {
  const assets = new Map<
    string,
    { readonly owner: string; readonly by: string }
  >();
  // Each name at the top of the app to what has it, and for a `.bundle` the
  // folder it's copied from: a bundle's files share its name.
  const files = new Map<
    string,
    { readonly by: string; readonly root?: string }
  >();
  for (const name of visibleEntries(appDir)) {
    const file = path.join(appDir, name);
    if (name.endsWith('.xcassets')) {
      for (const asset of catalogAssets(file, name)) {
        assets.set(asset.name, {
          owner: '',
          by: `the shell names too (${asset.file})`,
        });
      }
    } else if (name === 'Info.plist') {
      // The target leaves it out of its resources (membershipExceptions),
      // and processes it into the app's own Info.plist, which a plugin's
      // file of the name would be copied over: "Multiple commands produce".
      files.set(name, { by: "the shell's App/Info.plist" });
    } else if (!isFolder(file) && !IOS_SOURCE.test(name)) {
      files.set(name, { by: `the shell file ${name}` });
    }
  }
  for (const plugin of plugins) {
    const { sourceDir } = plugin.ios;
    if (!sourceDir) continue;
    const label = path.posix.join(
      plugin.name,
      path.relative(plugin.dir, sourceDir).split(path.sep).join('/'),
    );
    const catalogs = new Set<string>();
    for (const { relative } of listFiles(sourceDir)) {
      const parts = relative.split('/');
      const catalog = parts.findIndex((part) => part.endsWith('.xcassets'));
      if (catalog !== -1) {
        catalogs.add(parts.slice(0, catalog + 1).join('/'));
        continue;
      }
      const name = bundledName(parts);
      if (name === undefined) continue;
      const file = path.posix.join(label, relative);
      const bundle = parts.findIndex((part) => part.endsWith('.bundle'));
      const root =
        bundle === -1
          ? undefined
          : path.posix.join(plugin.name, ...parts.slice(0, bundle + 1));
      const other = files.get(name);
      if (other === undefined) {
        files.set(name, {
          by: `the plugin file ${file}`,
          ...(root !== undefined && { root }),
        });
      } else if (root === undefined || other.root !== root) {
        throw new NativeConfigError(
          `The native plugin file ${file} is copied into the app as ${name}, as ${other.by} is. Xcode copies a plugin's resources to the top of the app, out of their folders: give the file a name of its own.`,
        );
      }
    }
    for (const catalog of catalogs) {
      for (const asset of catalogAssets(
        path.join(sourceDir, catalog),
        path.posix.join(label, catalog),
      )) {
        const other = assets.get(asset.name);
        if (other !== undefined) {
          throw new NativeConfigError(
            `The native plugin file ${asset.file} names the asset ${asset.name}, which ${other.by}. The app compiles every catalog into one, where Xcode keeps one of the two and only warns: give the plugin's assets a prefix of its own, e.g. ${pascal(plugin.name)}${asset.name}.`,
          );
        }
        assets.set(asset.name, {
          owner: plugin.name,
          by: `the plugin file ${asset.file} names too`,
        });
      }
    }
  }
};

/**
 * What a file in a plugin's iOS folder is called at the top of the app, or
 * undefined for a source file or a hidden one: its name alone, a
 * `.lproj` folder's file inside that folder, the whole of a `.bundle`, and
 * an Interface Builder file under its compiled name.
 */
const bundledName = (parts: readonly string[]): string | undefined => {
  const name = parts.at(-1)!;
  if (parts.some((part) => part.startsWith('.')) || IOS_SOURCE.test(name)) {
    return undefined;
  }
  const bundle = parts.find((part) => part.endsWith('.bundle'));
  if (bundle !== undefined) return bundle;
  const compiled = name
    .replace(/\.storyboard$/, '.storyboardc')
    .replace(/\.xib$/, '.nib');
  const localized = parts.findLast((part) => part.endsWith('.lproj'));
  return localized === undefined ? compiled : `${localized}/${compiled}`;
};

/**
 * The assets an asset catalog holds, by the name an app loads them with
 * (`UIColor(named:)`, `UIImage(named:)`): each folder with an asset type's
 * extension (`.colorset`, `.imageset`, `.dataset`, …), and a sprite atlas's
 * image sets, after the names of the folders above it that provide a
 * namespace.
 */
const catalogAssets = (
  dir: string,
  label: string,
  namespace = '',
): readonly { readonly name: string; readonly file: string }[] =>
  visibleEntries(dir).flatMap((entry) => {
    const folder = path.join(dir, entry);
    if (!isFolder(folder)) return [];
    const file = path.posix.join(label, entry);
    const extension = path.extname(entry);
    if (extension === '.spriteatlas') {
      // An atlas is an asset of its own, and holds image sets an app loads
      // by name, after the atlas's if it provides a namespace.
      const name = entry.slice(0, -extension.length);
      return [
        { name: namespace + name, file },
        ...catalogAssets(
          folder,
          file,
          providesNamespace(folder) ? `${namespace}${name}/` : namespace,
        ),
      ];
    }
    if (extension !== '') {
      return [{ name: namespace + entry.slice(0, -extension.length), file }];
    }
    return catalogAssets(
      folder,
      file,
      providesNamespace(folder) ? `${namespace}${entry}/` : namespace,
    );
  });

/**
 * Whether a catalog's folder puts its name before its assets'.
 */
const providesNamespace = (folder: string): boolean => {
  const contents = path.join(folder, 'Contents.json');
  if (!existsSync(contents)) return false;
  try {
    const json: unknown = JSON.parse(readFileSync(contents, 'utf8'));
    return (
      isObject(json) &&
      isObject(json['properties']) &&
      json['properties']['provides-namespace'] === true
    );
  } catch {
    // actool reports a broken Contents.json itself, with the folder's name.
    return false;
  }
};

/**
 * `greeter-kit` → `GreeterKit`, for a suggested type prefix.
 */
const pascal = (name: string): string =>
  name
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

/**
 * The comment the registration files start with. In a generated project they
 * are written again on every build; eject writes them once, after which
 * they're the user's, as the rest of the ejected project is.
 */
const generatedHeader = (comment: string): readonly string[] =>
  [
    "Written by @blotch/angular-lynx-native from the plugins angular.json's",
    '`nativePlugins` lists: a generated project gets a new copy on every',
    'build, so change the plugins rather than this file. In an ejected',
    'project it is yours, and `nativePlugins` no longer applies.',
  ].map((line) => `${comment} ${line}`);

/**
 * App/AngularLynxPlugins.swift: registers the plugins' modules and elements
 * with the LynxView's config, which LynxViewController calls before it
 * builds the view, after the shell's own. Per view rather than in
 * LynxComponentRegistry, as Android's are with the LynxViewBuilder.
 *
 * A module's param is an `AngularLynxPluginHost`, which holds the view
 * controller weakly: Lynx keeps a module's param for as long as the config
 * (`LynxModuleWrapper.param` is strong), and the controller keeps the config
 * through its LynxView, so the controller itself would never be freed.
 *
 * @param plugins - From readNativePlugins.
 */
export const iosPluginsSwift = (plugins: readonly NativePlugin[]): string => {
  const lines = plugins.flatMap(({ ios }) => [
    ...ios.modules.map(
      ({ name, className }) =>
        `    config.register(${className}.self, withName: ${JSON.stringify(name)}, param: pluginHost)`,
    ),
    ...ios.elements.map(
      ({ tag, className }) =>
        `    config.registerUI(${className}.self, withName: ${JSON.stringify(tag)})`,
    ),
  ]);
  const hasModules = plugins.some(({ ios }) => ios.modules.length > 0);
  const signature =
    '  static func register(in config: LynxConfig, host: UIViewController)';
  return [
    ...generatedHeader('//'),
    'import Lynx',
    'import UIKit',
    '',
    "/// The app's native plugins' modules and elements.",
    'enum AngularLynxPlugins {',
    ...(lines.length === 0
      ? [`${signature} {}`]
      : [
          `${signature} {`,
          ...(hasModules
            ? ['    let pluginHost = AngularLynxPluginHost(host)']
            : []),
          ...lines,
          '  }',
        ]),
    '}',
    '',
    "/// A plugin module's param: the view controller showing the app, for a",
    '/// module that presents a screen of its own. Weak, as Lynx keeps the',
    '/// param as long as the config, which the controller keeps.',
    'final class AngularLynxPluginHost: NSObject {',
    '  weak var viewController: UIViewController?',
    '',
    '  init(_ viewController: UIViewController) {',
    '    self.viewController = viewController',
    '  }',
    '}',
    '',
  ].join('\n');
};

/**
 * AngularLynxPlugins.kt: registers the plugins' modules and elements with
 * the LynxViewBuilder MainActivity builds its LynxView with, after the
 * shell's own. A module gets the activity as its param, as the shell's own
 * modules that need one do.
 *
 * @param plugins - From readNativePlugins.
 */
export const androidPluginsKotlin = (
  plugins: readonly NativePlugin[],
): string => {
  const modules = plugins.flatMap(({ android }) =>
    android.modules.map(
      ({ name, className }) =>
        `        builder.registerModule(${kotlinString(name)}, ${className}::class.java, activity)`,
    ),
  );
  const elements = plugins.flatMap(({ android }) =>
    android.elements.map(({ tag, className }) =>
      [
        `        builder.addBehavior(object : Behavior(${kotlinString(tag)}) {`,
        '            override fun createUI(context: LynxContext): LynxUI<*> =',
        `                ${className}(context)`,
        '        })',
      ].join('\n'),
    ),
  );
  const signature =
    '    fun register(builder: LynxViewBuilder, activity: ComponentActivity)';
  const body = [...modules, ...elements];
  return [
    ...generatedHeader('//'),
    'package dev.angularlynx.shell',
    '',
    'import androidx.activity.ComponentActivity',
    'import com.lynx.tasm.LynxViewBuilder',
    // Only with an element, so a project without one has no unused imports.
    ...(elements.length === 0
      ? []
      : [
          'import com.lynx.tasm.behavior.Behavior',
          'import com.lynx.tasm.behavior.LynxContext',
          'import com.lynx.tasm.behavior.ui.LynxUI',
        ]),
    '',
    "/** The app's native plugins' modules and elements. */",
    'internal object AngularLynxPlugins {',
    ...(body.length === 0
      ? [`${signature} {}`]
      : [`${signature} {`, ...body, '    }']),
    '}',
    '',
  ].join('\n');
};

/**
 * A Kotlin string literal, without templates.
 */
const kotlinString = (text: string): string =>
  JSON.stringify(text).replace(/\$/g, '\\$');
