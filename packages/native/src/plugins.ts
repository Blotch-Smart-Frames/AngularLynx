import {
  copyFileSync,
  existsSync,
  mkdirSync,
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
  readonly android: ResolvedPluginPlatform;
};

type PlatformName = 'ios' | 'android';

const PLATFORM_LABEL: Record<PlatformName, string> = {
  ios: 'iOS',
  android: 'Android',
};

const PLATFORM_KEYS: Record<PlatformName, readonly string[]> = {
  ios: ['sourceDir', 'modules', 'elements'],
  android: ['packageName', 'sourceDir', 'modules', 'elements'],
};

/**
 * A custom element's name, as HTML has them: lowercase, starting with a
 * letter, with a hyphen anywhere after it (`native--switch`, `native-`),
 * which keeps a plugin's tags apart from Lynx's elements without one
 * (`view`, `image`). Letters, digits and hyphens only, as the runtime's
 * `registerNativeElement()` takes.
 */
const TAG = /^[a-z][a-z0-9-]*-[a-z0-9-]*$/;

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
  // The generated projects are in Angular's cache, under the project folder:
  // a plugin around it would hash and copy them, and node_modules.
  if (!path.relative(dir, projectRoot).startsWith('..')) {
    throw new NativeConfigError(
      `nativePlugins entry "${entry}" is the project's folder or one it is in. A native plugin is a folder of its own, e.g. "native/greeter": the project's holds its build output, which a plugin's files can't include.`,
    );
  }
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
  // Only a manifest without the key has no platforms: `null` is a mistake.
  const platforms =
    manifest['platforms'] === undefined ? {} : manifest['platforms'];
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
): ResolvedPluginPlatform => {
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
    return existsSync(fallback) && statSync(fallback).isDirectory()
      ? fallback
      : undefined;
  }
  const resolved =
    typeof sourceDir === 'string' && !path.isAbsolute(sourceDir)
      ? path.resolve(dir, sourceDir)
      : undefined;
  const inside = resolved && path.relative(dir, resolved);
  if (
    !resolved ||
    !inside ||
    // By its first component, so a folder named "..shared" is inside, and
    // absolute, as Windows gives for a folder on another drive.
    path.isAbsolute(inside) ||
    inside.split(path.sep)[0] === '..' ||
    !existsSync(resolved) ||
    !statSync(resolved).isDirectory()
  ) {
    throw new NativeConfigError(
      `${label}: platforms.${platform}.sourceDir "${String(sourceDir)}" is not a folder inside the plugin.`,
    );
  }
  return resolved;
};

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
 * they point at, so the generated project holds no link into the app: file
 * by file, from listFiles, as cpSync's `dereference` follows a link only at
 * the top of the copy and copies one below it as a link.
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
    if (!sourceDir) continue;
    for (const { relative, absolute } of listFiles(sourceDir)) {
      const copy = path.join(into, plugin.name, relative);
      mkdirSync(path.dirname(copy), { recursive: true });
      copyFileSync(absolute, copy);
    }
  }
};

/** A type a Swift or Objective-C file declares at its top level. */
export type SwiftType = {
  readonly name: string;
  /**
   * Declared `private` or `fileprivate`, so seen only in its file: two files
   * can each have one of a name, but not one beside a type the whole module
   * sees, which Swift calls an invalid redeclaration.
   */
  readonly fileLocal: boolean;
};

/**
 * The types a Swift or Objective-C file declares at its top level: `class`,
 * `struct`, `enum`, `protocol`, `actor` and `typealias` at the start of a
 * line, after any attributes and modifiers, and a class's primary
 * `@interface`. Swift compiles every file of the app into one module, so two
 * such types of one name fail the build, unless both are file-local. An
 * Objective-C class extension (`@interface Helper ()`) or category
 * (`@interface Helper (Extra)`) adds to a class declared elsewhere, as a
 * `.m` does to its header's, so it declares nothing.
 *
 * A name the file declares twice is one type: the file is either declaring it
 * in each branch of an `#if`, of which only one compiles, or failing in the
 * compiler on its own, which names the file.
 *
 * @param source - The file's text.
 * @param options - Whether the language's block comments nest: Swift's do,
 *   and Objective-C's, which are C's, don't.
 */
export const swiftTypes = (
  source: string,
  { nested = true }: { readonly nested?: boolean } = {},
): readonly SwiftType[] => {
  const types = new Map<string, boolean>();
  const add = (name: string, fileLocal: boolean) =>
    types.set(name, (types.get(name) ?? true) && fileLocal);
  const code = withoutCommentsAndStrings(source, { nested });
  for (const [, modifiers, name] of code.matchAll(
    /^((?:@\w+(?:\([^)]*\))?\s+|(?:public|internal|private|fileprivate|open|final)\s+)*)(?:class|struct|enum|protocol|actor|typealias)\s+([A-Za-z_]\w*)/gm,
  )) {
    add(name!, /\b(?:private|fileprivate)\s/.test(modifiers!));
  }
  for (const [, name] of code.matchAll(
    /^@interface\s+([A-Za-z_]\w*)\b(?!\s*\()/gm,
  )) {
    add(name!, false);
  }
  return [...types].map(([name, fileLocal]) => ({ name, fileLocal }));
};

/**
 * The source without its comments and string literals, each replaced by the
 * line breaks in it, so a declaration in an example in a comment or a string
 * isn't read as one, and a `/*` in a line comment or a string doesn't start
 * a block comment. A nested block comment (`nested`, as Swift's and Kotlin's
 * are) ends at the `*\/` that matches its own `/*`; Java's and C's end at the
 * first. A `"""` string runs to the next `"""`, as Swift's, Kotlin's and
 * Java's multiline strings do; a string in `"` or a character in `'` ends at
 * its unescaped quote or the end of the line, so one this misreads, such as a
 * raw string's backslash, hides no more than its line.
 *
 * @param source - The file's text.
 * @param options - Whether the language's block comments nest.
 */
const withoutCommentsAndStrings = (
  source: string,
  { nested }: { readonly nested: boolean },
): string => {
  const lineBreaks = (text: string) => text.replaceAll(/[^\n]/g, '');
  let code = '';
  let depth = 0;
  let index = 0;
  while (index < source.length) {
    if (depth > 0) {
      if (nested && source.startsWith('/*', index)) {
        depth += 1;
        index += 2;
      } else if (source.startsWith('*/', index)) {
        depth -= 1;
        index += 2;
      } else {
        if (source.charAt(index) === '\n') code += '\n';
        index += 1;
      }
    } else if (source.startsWith('/*', index)) {
      depth = 1;
      index += 2;
    } else if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index);
      index = end === -1 ? source.length : end;
    } else if (source.startsWith('"""', index)) {
      const close = source.indexOf('"""', index + 3);
      const end = close === -1 ? source.length : close + 3;
      code += lineBreaks(source.slice(index, end));
      index = end;
    } else if (source.charAt(index) === '"' || source.charAt(index) === "'") {
      const quote = source.charAt(index);
      index += 1;
      while (index < source.length) {
        const char = source.charAt(index);
        if (char === '\n') break;
        index += char === '\\' ? 2 : 1;
        if (char === quote) break;
      }
    } else {
      code += source.charAt(index);
      index += 1;
    }
  }
  return code;
};

/**
 * Checks that no plugin's Swift declares a type the iOS shell or another
 * plugin declares: the app's sources are one Swift module, and Xcode's
 * "invalid redeclaration" names neither the plugin nor the fix. File-local
 * types of one name in different files pass, as they do in Swift.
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
  const declared = new Map<string, { owner: string; fileLocal: boolean }>();
  const declare = (
    { name, fileLocal }: SwiftType,
    owner: string,
  ): string | undefined => {
    const other = declared.get(name);
    if (other === undefined) {
      declared.set(name, { owner, fileLocal });
      return undefined;
    }
    return other.fileLocal && fileLocal ? undefined : other.owner;
  };
  for (const file of readdirSync(appDir)) {
    if (/\.(swift|h|m)$/.test(file)) {
      for (const type of swiftTypes(
        readFileSync(path.join(appDir, file), 'utf8'),
        { nested: file.endsWith('.swift') },
      )) {
        declare(type, 'the shell');
      }
    }
  }
  for (const plugin of plugins) {
    const { sourceDir } = plugin.ios;
    if (!sourceDir) continue;
    for (const { relative, absolute } of listFiles(sourceDir)) {
      if (!/\.(swift|h|m)$/.test(relative)) continue;
      const file = path.posix.join(plugin.name, relative);
      for (const type of swiftTypes(readFileSync(absolute, 'utf8'), {
        nested: relative.endsWith('.swift'),
      })) {
        const other = declare(type, `the plugin file ${file}`);
        if (other !== undefined) {
          throw new NativeConfigError(
            `The native plugin file ${file} declares ${type.name}, which ${other} declares too, and the app's Swift is one module. Give the plugin's types a prefix of its own, e.g. ${pascal(plugin.name)}${type.name}.`,
          );
        }
      }
    }
  }
};

/**
 * Checks that no two Swift files of the app, the shell's and the plugins',
 * have one name: the compiler takes a file name once in a module ("filename
 * used twice"), wherever the files are, and, with names that differ only in
 * capitals, writes their objects over each other on a Mac's disk. Objective-C
 * files may share a name, as Xcode gives each object a name of its own.
 *
 * @param plugins - From readNativePlugins.
 * @param appDir - The generated project's App/ folder, with the shell's
 *   sources at its top.
 * @throws NativeConfigError naming the plugin's file and the other.
 */
export const checkSwiftFileNames = (
  plugins: readonly NativePlugin[],
  appDir: string,
): void => {
  // Each file name, in lowercase, to the file and whether it's the shell's.
  const named = new Map<string, { file: string; shell: boolean }>();
  for (const file of readdirSync(appDir)) {
    if (file.endsWith('.swift')) {
      named.set(file.toLowerCase(), { file: `App/${file}`, shell: true });
    }
  }
  for (const plugin of plugins) {
    const { sourceDir } = plugin.ios;
    if (!sourceDir) continue;
    for (const { relative } of listFiles(sourceDir)) {
      if (!relative.endsWith('.swift')) continue;
      const file = path.posix.join(plugin.name, relative);
      const base = path.posix.basename(relative);
      const other = named.get(base.toLowerCase());
      if (other !== undefined) {
        const rename = `${pascal(plugin.name)}${base.charAt(0).toUpperCase()}${base.slice(1)}`;
        throw new NativeConfigError(
          other.shell
            ? `The native plugin file ${file} has the name of the shell's ${other.file}, which Swift takes once in the app's module. Rename it, e.g. to ${rename}.`
            : `The native plugin files ${other.file} and ${file} have one name (capitals aside), which Swift takes once in the app's module. Rename one, e.g. to ${rename}.`,
        );
      }
      named.set(base.toLowerCase(), { file, shell: false });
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
      // Kotlin's block comments nest, as Swift's do; Java's end at the
      // first */.
      const declared = /^\s*package\s+([\w.]+)/m.exec(
        withoutCommentsAndStrings(readFileSync(absolute, 'utf8'), {
          nested: relative.endsWith('.kt'),
        }),
      )?.[1];
      if (declared !== undefined && isShellPackage(declared)) {
        throw new NativeConfigError(
          `The native plugin file ${path.posix.join(plugin.name, relative)} is in the shell's package, ${SHELL_PACKAGE}. Put the plugin's classes in a package of its own.`,
        );
      }
    }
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
        `    config.register(${swiftName(className)}.self, withName: ${JSON.stringify(name)}, param: pluginHost)`,
    ),
    ...ios.elements.map(
      ({ tag, className }) =>
        `    config.registerUI(${swiftName(className)}.self, withName: ${JSON.stringify(tag)})`,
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
        `        builder.registerModule(${kotlinString(name)}, ${kotlinName(className)}::class.java, activity)`,
    ),
  );
  const elements = plugins.flatMap(({ android }) =>
    android.elements.map(({ tag, className }) =>
      [
        `        builder.addBehavior(object : Behavior(${kotlinString(tag)}) {`,
        '            override fun createUI(context: LynxContext): LynxUI<*> =',
        `                ${kotlinName(className)}(context)`,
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
 * Swift's keywords that can't be an identifier unless it's in backticks: the
 * ones the language reference lists for declarations, statements, and
 * expressions and types
 * (https://docs.swift.org/swift-book/documentation/the-swift-programming-language/lexicalstructure/#Keywords-and-Punctuation).
 */
const SWIFT_KEYWORDS: ReadonlySet<string> = new Set([
  'associatedtype',
  'borrowing',
  'class',
  'consuming',
  'deinit',
  'enum',
  'extension',
  'fileprivate',
  'func',
  'import',
  'init',
  'inout',
  'internal',
  'let',
  'nonisolated',
  'open',
  'operator',
  'precedencegroup',
  'private',
  'protocol',
  'public',
  'rethrows',
  'static',
  'struct',
  'subscript',
  'typealias',
  'var',
  'break',
  'case',
  'catch',
  'continue',
  'default',
  'defer',
  'do',
  'else',
  'fallthrough',
  'for',
  'guard',
  'if',
  'in',
  'repeat',
  'return',
  'throw',
  'switch',
  'where',
  'while',
  'Any',
  'as',
  'await',
  'false',
  'is',
  'nil',
  'self',
  'Self',
  'super',
  'throws',
  'true',
  'try',
]);

/**
 * A Swift class name as source spells it, in backticks when it's a keyword,
 * as its declaration must be: `switch` → `` `switch` ``.
 */
const swiftName = (name: string): string =>
  SWIFT_KEYWORDS.has(name) ? `\`${name}\`` : name;

/**
 * Kotlin's hard keywords, which can't be an identifier, even a part of a
 * qualified name, unless it's in backticks
 * (https://kotlinlang.org/docs/keyword-reference.html). A Java package can
 * have the ones Java doesn't reserve, such as `in`, `is`, `fun`, `object` and
 * `when`.
 */
const KOTLIN_HARD_KEYWORDS: ReadonlySet<string> = new Set([
  'as',
  'break',
  'class',
  'continue',
  'do',
  'else',
  'false',
  'for',
  'fun',
  'if',
  'in',
  'interface',
  'is',
  'null',
  'object',
  'package',
  'return',
  'super',
  'this',
  'throw',
  'true',
  'try',
  'typealias',
  'typeof',
  'val',
  'var',
  'when',
  'while',
]);

/**
 * A qualified JVM class name as Kotlin source spells it, with the parts that
 * are hard keywords in backticks: `com.example.in.Greeter` →
 * ``com.example.`in`.Greeter``.
 */
const kotlinName = (qualified: string): string =>
  qualified
    .split('.')
    .map((part) => (KOTLIN_HARD_KEYWORDS.has(part) ? `\`${part}\`` : part))
    .join('.');

/**
 * A Kotlin string literal, without templates.
 */
const kotlinString = (text: string): string =>
  JSON.stringify(text).replace(/\$/g, '\\$');
