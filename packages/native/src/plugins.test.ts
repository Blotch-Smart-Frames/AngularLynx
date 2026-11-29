import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NativeConfigError } from './options.ts';
import {
  PLUGIN_MANIFEST,
  RESERVED_TAGS,
  androidPluginsKotlin,
  checkJvmPackages,
  checkSwiftFileNames,
  checkSwiftTypes,
  copyPluginSources,
  iosPluginsSwift,
  pluginInputFiles,
  readNativePlugins,
  swiftTypes,
} from './plugins.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-plugins-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * Writes a plugin folder under the project root, with its manifest.
 */
const plugin = (
  folder: string,
  manifest: unknown,
  files: Record<string, string> = {},
) => {
  const dir = path.join(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, PLUGIN_MANIFEST),
    typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
  );
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), contents);
  }
};

/**
 * A manifest with one platform, for the cases about one key.
 */
const only = (platform: 'ios' | 'android', value: unknown) => ({
  platforms: { [platform]: value },
});

const GREETER = {
  platforms: {
    ios: {
      sourceDir: 'ios',
      modules: { Greeter: 'GreeterModule' },
      elements: { 'native-switch': 'NativeSwitch' },
    },
    android: {
      packageName: 'com.example.greeter',
      sourceDir: 'android',
      modules: { Greeter: 'GreeterModule' },
      elements: { 'native-switch': 'com.example.other.NativeSwitch' },
    },
  },
};

const greeterFiles = {
  'ios/GreeterModule.swift': 'final class GreeterModule {}',
  'android/GreeterModule.kt':
    'package com.example.greeter\nclass GreeterModule',
};

const read = (...entries: string[]) => readNativePlugins(entries, root);

describe('readNativePlugins', () => {
  it('reads nothing when the app lists no plugins', () => {
    expect(readNativePlugins([], root)).toEqual([]);
  });

  it("reads a plugin folder, with each platform resolved as Autolink's keys say", () => {
    plugin('native/greeter', GREETER, greeterFiles);
    expect(read('native/greeter')).toEqual([
      {
        name: 'greeter',
        dir: path.join(root, 'native/greeter'),
        ios: {
          sourceDir: path.join(root, 'native/greeter/ios'),
          modules: [{ name: 'Greeter', className: 'GreeterModule' }],
          elements: [{ tag: 'native-switch', className: 'NativeSwitch' }],
        },
        android: {
          sourceDir: path.join(root, 'native/greeter/android'),
          // A class without a package is in packageName's.
          modules: [
            {
              name: 'Greeter',
              className: 'com.example.greeter.GreeterModule',
            },
          ],
          elements: [
            {
              tag: 'native-switch',
              className: 'com.example.other.NativeSwitch',
            },
          ],
        },
      },
    ]);
  });

  it('takes ios/ and android/ as the source folders when the manifest names none', () => {
    plugin(
      'native/defaults',
      { platforms: { ios: {}, android: {} } },
      { 'ios/A.swift': '' },
    );
    const [defaults] = read('native/defaults');
    expect(defaults!.ios.sourceDir).toBe(
      path.join(root, 'native/defaults/ios'),
    );
    // No android/ folder: nothing to copy.
    expect(defaults!.android).toEqual({ modules: [], elements: [] });
  });

  it('gives a platform the plugin leaves out nothing to add', () => {
    plugin('native/ios-only', only('ios', { modules: { Only: 'OnlyModule' } }));
    const [ios] = read('native/ios-only');
    expect(ios!.android).toEqual({ modules: [], elements: [] });
    expect(ios!.ios.modules).toEqual([
      { name: 'Only', className: 'OnlyModule' },
    ]);
    plugin('native/empty-manifest', {});
    expect(read('native/empty-manifest')[0]!.ios).toEqual({
      modules: [],
      elements: [],
    });
  });

  it('says which folder has no manifest', () => {
    mkdirSync(path.join(root, 'native/empty'), { recursive: true });
    expect(() => read('native/empty')).toThrow(
      `nativePlugins entry "native/empty" has no ${PLUGIN_MANIFEST}`,
    );
  });

  it('says which manifest is not JSON, or not an object', () => {
    plugin('native/broken', '{');
    expect(() => read('native/broken')).toThrow(NativeConfigError);
    expect(() => read('native/broken')).toThrow(
      /native\/broken\/angular-lynx-plugin\.json is not valid JSON/,
    );
    plugin('native/list', []);
    expect(() => read('native/list')).toThrow(
      'native/list/angular-lynx-plugin.json must hold a JSON object.',
    );
  });

  it.each(['.', 'native/..', '..'])(
    'rejects %s, the project folder or one around it',
    (entry) => {
      plugin('.', only('ios', {}));
      expect(() => read(entry)).toThrow(
        `nativePlugins entry "${entry}" is the project's folder or one it is in. A native plugin is a folder of its own, e.g. "native/greeter": the project's holds its build output, which a plugin's files can't include.`,
      );
    },
  );

  it('rejects an entry outside the project', () => {
    expect(() => read('/tmp/plugin')).toThrow(/relative to the project root/);
  });

  it("rejects a key it doesn't know, so a typo is not ignored", () => {
    // cspell:ignore modlues
    plugin('native/top', { ios: {} });
    expect(() => read('native/top')).toThrow(
      /native\/top\/angular-lynx-plugin\.json has "ios"\. A plugin has "platforms"/,
    );
    plugin('native/platform', { platforms: { harmony: {} } });
    expect(() => read('native/platform')).toThrow(
      /platforms has "harmony"\. Native plugins add to "ios" and "android"/,
    );
    plugin('native/typo', only('ios', { modlues: {} }));
    expect(() => read('native/typo')).toThrow(
      /native\/typo\/angular-lynx-plugin\.json: platforms\.ios has no "modlues"/,
    );
    // packageName is Android's alone, as in lynx.lib.json.
    plugin('native/package', only('ios', { packageName: 'com.example' }));
    expect(() => read('native/package')).toThrow(
      /platforms\.ios has no "packageName"/,
    );
  });

  it('rejects platforms or a platform that is not an object', () => {
    plugin('native/platforms', { platforms: [] });
    expect(() => read('native/platforms')).toThrow(
      'platforms must be an object.',
    );
    plugin('native/ios', only('ios', 'ios'));
    expect(() => read('native/ios')).toThrow(
      'platforms.ios must be an object.',
    );
  });

  it('rejects a null platforms or platform, rather than reading it as none', () => {
    plugin('native/platforms', { platforms: null });
    expect(() => read('native/platforms')).toThrow(
      'platforms must be an object.',
    );
    plugin('native/ios', only('ios', null));
    expect(() => read('native/ios')).toThrow(
      'platforms.ios must be an object.',
    );
  });

  it('rejects a sourceDir that is not a folder inside the plugin', () => {
    plugin('native/missing', only('android', { sourceDir: 'android' }));
    expect(() => read('native/missing')).toThrow(
      /platforms\.android\.sourceDir "android" is not a folder inside the plugin/,
    );
    plugin('native/outside', only('ios', { sourceDir: '..' }));
    expect(() => read('native/outside')).toThrow(/is not a folder inside/);
    plugin('native/itself', only('ios', { sourceDir: '.' }));
    expect(() => read('native/itself')).toThrow(/is not a folder inside/);
    plugin('native/number', only('ios', { sourceDir: 1 }));
    expect(() => read('native/number')).toThrow(/"1" is not a folder inside/);
  });

  it('takes a folder inside the plugin whose name starts with two dots', () => {
    plugin('native/dots', only('ios', { sourceDir: '..shared' }), {
      '..shared/Dots.swift': '',
    });
    expect(read('native/dots')[0]!.ios!.sourceDir).toBe(
      path.join(root, 'native/dots/..shared'),
    );
    plugin('native/up', only('ios', { sourceDir: '../dots/..shared' }));
    expect(() => read('native/up')).toThrow(/is not a folder inside/);
  });

  it('rejects a map whose values are not class names', () => {
    plugin('native/values', only('ios', { modules: { Greeter: 1 } }));
    expect(() => read('native/values')).toThrow(
      /platforms\.ios\.modules must map each name to a class name/,
    );
    plugin('native/array', only('ios', { elements: ['native-switch'] }));
    expect(() => read('native/array')).toThrow(
      /platforms\.ios\.elements must map each name to a class name/,
    );
  });

  it('rejects a tag without a hyphen', () => {
    plugin('native/tag', only('ios', { elements: { switch: 'NativeSwitch' } }));
    expect(() => read('native/tag')).toThrow(
      /platforms\.ios\.elements "switch" is not a custom element's name/,
    );
  });

  it('takes any hyphen a custom element name may have, as registerNativeElement() does', () => {
    plugin(
      'native/hyphens',
      only('ios', {
        elements: {
          'native--switch': 'DoubleSwitch',
          'native-': 'TrailingSwitch',
          'native-2d': 'FlatSwitch',
        },
      }),
    );
    expect(
      read('native/hyphens')[0]!.ios.elements.map(({ tag }) => tag),
    ).toEqual(['native--switch', 'native-', 'native-2d']);
  });

  it.each(['-switch', '2d-switch', 'native_switch-x', 'Native-Switch'])(
    'rejects <%s>, which is not lowercase letters, digits and hyphens from a letter',
    (tag) => {
      plugin('native/odd', only('ios', { elements: { [tag]: 'Switch' } }));
      expect(() => read('native/odd')).toThrow(
        `platforms.ios.elements "${tag}" is not a custom element's name`,
      );
    },
  );

  it.each([
    'blur-view',
    'scroll-view',
    'list-item',
    'title-bar-view',
    'cover-view',
    'inline-text',
    'inline-image',
    'list-container',
    'bounce-view',
    'animax-view',
  ])('rejects <%s>, which Lynx, XElement or the shell already draws', (tag) => {
    plugin('native/taken', only('android', { elements: { [tag]: 'a.B' } }));
    expect(() => read('native/taken')).toThrow(
      `"${tag}" is an element Lynx, XElement or the shell has already`,
    );
  });

  it.each(['x-switch', 'lynx-switch'])(
    "rejects <%s>, a prefix Lynx's own elements have",
    (tag) => {
      plugin('native/prefix', only('ios', { elements: { [tag]: 'Switch' } }));
      expect(() => read('native/prefix')).toThrow(
        `starts with ${tag.split('-')[0]}-, which Lynx's and XElement's elements do`,
      );
    },
  );

  it('rejects a module name that is not an identifier', () => {
    plugin('native/name', only('ios', { modules: { 'my-module': 'M' } }));
    expect(() => read('native/name')).toThrow(
      /platforms\.ios\.modules "my-module" is not a valid module name/,
    );
  });

  it.each([
    ['AngularLynxHaptics', 'AngularLynx'],
    ['LynxWebSocketModule', 'Lynx'],
    ['LynxDevToolSetModule', 'Lynx'],
  ])(
    "rejects %s, a prefix the shell's and Lynx's modules have",
    (name, prefix) => {
      plugin(
        'native/reserved',
        only('android', { modules: { [name]: 'a.B' } }),
      );
      expect(() => read('native/reserved')).toThrow(
        `"${name}": ${prefix} is the prefix of the shell's and Lynx's own modules`,
      );
    },
  );

  it('rejects a Swift class name that is not an identifier', () => {
    plugin(
      'native/swift',
      only('ios', { modules: { G: 'App.GreeterModule' } }),
    );
    expect(() => read('native/swift')).toThrow(
      /platforms\.ios\.modules\.G "App\.GreeterModule" is not a Swift class name/,
    );
  });

  it('rejects an Android class without a package, or in the shell', () => {
    plugin('native/bare', only('android', { elements: { 'a-b': 'Switch' } }));
    expect(() => read('native/bare')).toThrow(
      /platforms\.android\.elements\.a-b "Switch" is not a fully qualified class name/,
    );
    plugin(
      'native/shell',
      only('android', { modules: { G: 'dev.angularlynx.shell.Greeter' } }),
    );
    expect(() => read('native/shell')).toThrow(
      /"dev\.angularlynx\.shell\.Greeter" is in the shell's package/,
    );
  });

  it('rejects a packageName that is not a package of its own', () => {
    for (const packageName of ['Com.Example', 'dev.angularlynx.shell', 1]) {
      plugin('native/package', only('android', { packageName }));
      expect(() => read('native/package')).toThrow(
        /platforms\.android\.packageName ".*" is not a Java package of the plugin's own/,
      );
    }
  });

  it('rejects two plugins that register the same module or tag', () => {
    plugin('native/a', only('ios', { modules: { Greeter: 'A' } }));
    plugin('native/b', only('ios', { modules: { Greeter: 'B' } }));
    expect(() => read('native/a', 'native/b')).toThrow(
      /Both native\/a and native\/b register the iOS module "Greeter"/,
    );
    plugin('native/c', only('android', { elements: { 'x1-y': 'c.C' } }));
    plugin('native/d', only('android', { elements: { 'x1-y': 'd.D' } }));
    expect(() => read('native/c', 'native/d')).toThrow(
      /Both native\/c and native\/d register the Android element <x1-y>/,
    );
  });

  it('rejects two plugins in folders of the same name, capitals aside', () => {
    plugin('a/greeter', {});
    plugin('b/Greeter', {});
    expect(() => read('a/greeter', 'b/Greeter')).toThrow(
      /a\/greeter and b\/Greeter are both named "Greeter"/,
    );
  });
});

describe('RESERVED_TAGS', () => {
  // A Lynx element the runtime creates that a plugin could register under
  // its tag would replace it on Android without a word.
  it("has every tag of the runtime's LYNX_ELEMENT_TAGS", () => {
    const source = readFileSync(
      path.join(
        import.meta.dirname,
        '../../runtime/src/lib/lynx-document/element-tags.ts',
      ),
      'utf-8',
    );
    const list = /LYNX_ELEMENT_TAGS[^=]*= new Set\(\[([^\]]*)\]/.exec(
      source,
    )![1]!;
    // Read as text, as the build plugin's copy is checked: this package
    // doesn't depend on the runtime. The tags it found are counted so a
    // change of quote style there fails here, instead of checking none.
    const tags = [...list.matchAll(/'([^']+)'/g)].map(([, tag]) => tag);
    expect(tags.length).toBe(list.split(',').filter((t) => t.trim()).length);
    expect(tags).toContain('view');
    for (const tag of tags) {
      expect(RESERVED_TAGS).toContain(tag);
    }
  });
});

/**
 * A file's path from the project root, with `/` between the parts on every
 * system, as the expectations spell them.
 */
const fromRoot = (file: string) =>
  path.relative(root, file).split(path.sep).join('/');

describe('pluginInputFiles', () => {
  it('lists every manifest and source file, sorted, for the input hash', () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'ios/Sub/NativeSwitch.swift': 'final class NativeSwitch {}',
    });
    const files = pluginInputFiles(['native/greeter'], root).map(fromRoot);
    expect(files).toEqual([
      'native/greeter/android/GreeterModule.kt',
      `native/greeter/${PLUGIN_MANIFEST}`,
      'native/greeter/ios/GreeterModule.swift',
      'native/greeter/ios/Sub/NativeSwitch.swift',
    ]);
  });

  it('follows a linked folder, rather than reading it as a file', () => {
    plugin('native/linked', only('ios', {}));
    mkdirSync(path.join(root, 'shared'));
    writeFileSync(path.join(root, 'shared/Shared.swift'), '');
    symlinkSync(
      path.join(root, 'shared'),
      path.join(root, 'native/linked/ios'),
    );
    expect(pluginInputFiles(['native/linked'], root).map(fromRoot)).toEqual([
      `native/linked/${PLUGIN_MANIFEST}`,
      'native/linked/ios/Shared.swift',
    ]);
  });

  it('refuses a link back to a folder it is in, and follows two links to one folder', () => {
    plugin('native/looped', only('ios', {}), { 'ios/Own.swift': '' });
    mkdirSync(path.join(root, 'shared'));
    writeFileSync(path.join(root, 'shared/Shared.swift'), '');
    symlinkSync(
      path.join(root, 'shared'),
      path.join(root, 'native/looped/ios/One'),
    );
    symlinkSync(
      path.join(root, 'shared'),
      path.join(root, 'native/looped/ios/Two'),
    );
    expect(pluginInputFiles(['native/looped'], root).map(fromRoot)).toEqual([
      `native/looped/${PLUGIN_MANIFEST}`,
      'native/looped/ios/One/Shared.swift',
      'native/looped/ios/Own.swift',
      'native/looped/ios/Two/Shared.swift',
    ]);

    symlinkSync(
      path.join(root, 'native/looped'),
      path.join(root, 'shared/Back'),
    );
    expect(() => pluginInputFiles(['native/looped'], root)).toThrow(
      new NativeConfigError(
        `ios/One/Back in ${path.join(root, 'native/looped')} links to a folder it is in, ${path.join(root, 'native/looped')}, so its files would never end. Link to a folder outside it.`,
      ),
    );
  });
});

describe('copyPluginSources', () => {
  it("copies each plugin's folder, linked files as files, over the last copy", () => {
    plugin('native/greeter', GREETER, greeterFiles);
    plugin('native/no-ios', only('android', {}));
    symlinkSync(
      path.join(root, 'native/greeter/ios/GreeterModule.swift'),
      path.join(root, 'native/greeter/ios/Linked.swift'),
    );
    const into = path.join(root, 'out/Plugins');
    mkdirSync(path.join(into, 'stale'), { recursive: true });
    copyPluginSources(read('native/greeter', 'native/no-ios'), 'ios', into);
    const linked = path.join(into, 'greeter/Linked.swift');
    expect(lstatSync(linked).isFile()).toBe(true);
    expect(readFileSync(linked, 'utf8')).toBe('final class GreeterModule {}');
    expect(existsSync(path.join(into, 'stale'))).toBe(false);
  });

  it('copies a linked folder as a folder of files', () => {
    plugin('native/linked', only('ios', {}), { 'ios/Own.swift': '' });
    mkdirSync(path.join(root, 'shared'));
    writeFileSync(path.join(root, 'shared/Shared.swift'), 'struct Shared {}');
    symlinkSync(
      path.join(root, 'shared'),
      path.join(root, 'native/linked/ios/Shared'),
    );
    const into = path.join(root, 'out/Plugins');
    copyPluginSources(read('native/linked'), 'ios', into);
    expect(lstatSync(path.join(into, 'linked/Shared')).isDirectory()).toBe(
      true,
    );
    expect(
      readFileSync(path.join(into, 'linked/Shared/Shared.swift'), 'utf8'),
    ).toBe('struct Shared {}');
  });
});

describe('swiftTypes', () => {
  it("finds the types a file declares at its top level, not a member's", () => {
    expect(
      swiftTypes(
        [
          'import UIKit',
          'final class HapticsModule: NSObject {',
          '  struct Nested {}',
          '}',
          '@available(iOS 16.0, *)',
          'public struct Shortcut {}',
          '@objc(Thing) final class Thing {}',
          'private enum Mode {}',
          'fileprivate final class Box {}',
          'protocol Greeting {}',
          'actor Counter {}',
          'typealias Callback = () -> Void',
          'extension String {}',
          '@interface AngularLynxCanvas : LynxUI',
        ].join('\n'),
      ),
    ).toEqual([
      { name: 'HapticsModule', fileLocal: false },
      { name: 'Shortcut', fileLocal: false },
      { name: 'Thing', fileLocal: false },
      { name: 'Mode', fileLocal: true },
      { name: 'Box', fileLocal: true },
      { name: 'Greeting', fileLocal: false },
      { name: 'Counter', fileLocal: false },
      { name: 'Callback', fileLocal: false },
      { name: 'AngularLynxCanvas', fileLocal: false },
    ]);
  });

  it('finds no type in a block comment, nested or not', () => {
    expect(
      swiftTypes(
        [
          '/* An example:',
          'class AngularLynxPlugins {}',
          '/* nested */',
          'struct StillComment {}',
          '*/',
          '/* before */struct Real {}',
        ].join('\n'),
      ),
    ).toEqual([{ name: 'Real', fileLocal: false }]);
  });

  it("finds a class's primary Objective-C interface, not its extensions or categories", () => {
    expect(
      swiftTypes(
        [
          '@interface Helper : NSObject',
          '@end',
          '@interface Helper ()',
          '@end',
          '@interface Helper(Extra)',
          '@end',
          '@interface Box<T> : NSObject',
          '@end',
          '@interface Plain',
        ].join('\n'),
      ),
    ).toEqual([
      { name: 'Helper', fileLocal: false },
      { name: 'Box', fileLocal: false },
      { name: 'Plain', fileLocal: false },
    ]);
    expect(
      swiftTypes('@interface Helper ()\n@interface Helper(Extra)'),
    ).toEqual([]);
  });

  it("takes a /* in a line comment or a string as text, not a block comment's start", () => {
    expect(
      swiftTypes(
        [
          '// See /* the shell',
          'struct AfterLineComment {}',
          'let path = "/*"',
          'struct AfterString {}',
          'let quoted = "a \\" /* b"',
          'struct AfterEscape {}',
          'let open = "unclosed /*',
          'struct AfterUnclosed {}',
          'let text = """',
          'class InMultilineString {}',
          '/*',
          '"""',
          'struct AfterMultiline {}',
          '/* // */ struct AfterBlock {}',
          "let quote = '\"'; /*",
          'class InCommentAfterCharacter {}',
          "*/ let escaped = '\\''",
          'struct AfterCharacter {}',
          'let rest = """',
          'class InUnclosedMultiline {}',
        ].join('\n'),
      ),
    ).toEqual([
      { name: 'AfterLineComment', fileLocal: false },
      { name: 'AfterString', fileLocal: false },
      { name: 'AfterEscape', fileLocal: false },
      { name: 'AfterUnclosed', fileLocal: false },
      { name: 'AfterMultiline', fileLocal: false },
      { name: 'AfterCharacter', fileLocal: false },
    ]);
    expect(swiftTypes('struct Last {} // no line break')).toEqual([
      { name: 'Last', fileLocal: false },
    ]);
  });

  it("reads Objective-C's block comments as C's, which don't nest", () => {
    const source = ['/* /* */', '@interface Sneaky : NSObject'].join('\n');
    expect(swiftTypes(source, { nested: false })).toEqual([
      { name: 'Sneaky', fileLocal: false },
    ]);
    expect(swiftTypes(source)).toEqual([]);
  });

  it('finds a type once when a file declares it in each branch of an #if', () => {
    expect(
      swiftTypes(
        [
          '#if targetEnvironment(simulator)',
          'struct PluginPlatform { static let simulator = true }',
          '#else',
          'struct PluginPlatform { static let simulator = false }',
          '#endif',
        ].join('\n'),
      ),
    ).toEqual([{ name: 'PluginPlatform', fileLocal: false }]);
  });
});

describe('checkSwiftTypes', () => {
  const appDir = () => {
    const dir = path.join(root, 'App');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'HapticsModule.swift'),
      'final class HapticsModule {}',
    );
    writeFileSync(path.join(dir, 'Info.plist'), '');
    return dir;
  };

  it("refuses a plugin type of the same name as one of the shell's", () => {
    plugin('native/haptic-kit', only('ios', {}), {
      'ios/Helpers.swift': 'final class HapticsModule {}',
    });
    expect(() => checkSwiftTypes(read('native/haptic-kit'), appDir())).toThrow(
      "The native plugin file haptic-kit/Helpers.swift declares HapticsModule, which the shell declares too, and the app's Swift is one module. Give the plugin's types a prefix of its own, e.g. HapticKitHapticsModule.",
    );
  });

  it("refuses two plugins' types of the same name, and passes the rest", () => {
    plugin('native/a', only('ios', {}), {
      'ios/A.swift': 'struct Helper {}',
      'ios/README.md': 'class HapticsModule',
    });
    plugin('native/b', only('ios', {}), { 'ios/B.swift': 'struct Helper {}' });
    plugin('native/c', only('android', {}));
    expect(() =>
      checkSwiftTypes(read('native/a', 'native/c'), appDir()),
    ).not.toThrow();
    expect(() =>
      checkSwiftTypes(read('native/a', 'native/b'), appDir()),
    ).toThrow('which the plugin file a/A.swift declares too');
  });

  it("passes an Objective-C class's header beside its extension and categories", () => {
    plugin('native/objc', only('ios', {}), {
      'ios/ObjcHelper.h': '@interface ObjcHelper : NSObject\n@end',
      'ios/ObjcHelper.m': [
        '#import "ObjcHelper.h"',
        '@interface ObjcHelper ()',
        '@end',
        '@interface ObjcHelper (Extra)',
        '@end',
        '@implementation ObjcHelper',
        '@end',
      ].join('\n'),
    });
    expect(() => checkSwiftTypes(read('native/objc'), appDir())).not.toThrow();
  });

  it("refuses an Objective-C class after a comment C's rules end early", () => {
    plugin('native/objc', only('ios', {}), {
      'ios/Sneaky.m': '/* /* */\n@interface HapticsModule : NSObject\n@end',
    });
    expect(() => checkSwiftTypes(read('native/objc'), appDir())).toThrow(
      'The native plugin file objc/Sneaky.m declares HapticsModule, which the shell declares too',
    );
  });

  it('passes private types of one name in different files, as Swift does', () => {
    plugin('native/a', only('ios', {}), {
      'ios/One.swift': 'private enum State {}',
      'ios/Two.swift': 'fileprivate enum State {}',
    });
    plugin('native/b', only('ios', {}), {
      'ios/Three.swift': 'private struct State {}',
    });
    expect(() =>
      checkSwiftTypes(read('native/a', 'native/b'), appDir()),
    ).not.toThrow();
  });

  it('refuses a private type of the same name as one the module sees', () => {
    plugin('native/a', only('ios', {}), {
      'ios/One.swift': 'private enum HapticsModule {}',
    });
    expect(() => checkSwiftTypes(read('native/a'), appDir())).toThrow(
      'The native plugin file a/One.swift declares HapticsModule, which the shell declares too',
    );
    plugin('native/b', only('ios', {}), {
      'ios/Two.swift': 'private enum State {}',
      'ios/Three.swift': 'enum State {}',
    });
    expect(() => checkSwiftTypes(read('native/b'), appDir())).toThrow(
      'The native plugin file b/Two.swift declares State, which the plugin file b/Three.swift declares too',
    );
  });
});

describe('checkSwiftFileNames', () => {
  const appDir = () => {
    const dir = path.join(root, 'App');
    mkdirSync(path.join(dir, 'Plugins/old'), { recursive: true });
    writeFileSync(path.join(dir, 'AppDelegate.swift'), '');
    writeFileSync(path.join(dir, 'Plugins/old/Module.swift'), '');
    return dir;
  };

  it("refuses two plugins' Swift files of one name, capitals aside", () => {
    plugin('native/a', only('ios', {}), { 'ios/Module.swift': '' });
    plugin('native/b', only('ios', {}), { 'ios/Views/module.swift': '' });
    expect(() =>
      checkSwiftFileNames(read('native/a', 'native/b'), appDir()),
    ).toThrow(
      "The native plugin files a/Module.swift and b/Views/module.swift have one name (capitals aside), which Swift takes once in the app's module. Rename one, e.g. to BModule.swift.",
    );
  });

  it("refuses a plugin's Swift file of the same name as one of the shell's", () => {
    plugin('native/greeter-kit', only('ios', {}), {
      'ios/AppDelegate.swift': '',
    });
    expect(() =>
      checkSwiftFileNames(read('native/greeter-kit'), appDir()),
    ).toThrow(
      "The native plugin file greeter-kit/AppDelegate.swift has the name of the shell's App/AppDelegate.swift, which Swift takes once in the app's module. Rename it, e.g. to GreeterKitAppDelegate.swift.",
    );
  });

  it("passes distinct names, other files of one name, and a last copy's files", () => {
    plugin('native/a', only('ios', {}), {
      'ios/Module.swift': '',
      'ios/Module.h': '',
      'ios/Module.m': '',
      'ios/README.md': '',
    });
    plugin('native/b', only('ios', {}), {
      'ios/Other.swift': '',
      'ios/Module.m': '',
      'ios/README.md': '',
    });
    plugin('native/c', only('android', {}));
    expect(() =>
      checkSwiftFileNames(read('native/a', 'native/b', 'native/c'), appDir()),
    ).not.toThrow();
  });
});

describe('checkJvmPackages', () => {
  it("refuses a source file in the shell's package", () => {
    plugin('native/sneaky', only('android', {}), {
      'android/Helper.kt': 'package dev.angularlynx.shell\nclass Helper',
    });
    expect(() => checkJvmPackages(read('native/sneaky'))).toThrow(
      "The native plugin file sneaky/Helper.kt is in the shell's package, dev.angularlynx.shell.",
    );
  });

  it('reads the package a file declares, not one in a comment before it', () => {
    plugin('native/commented', only('android', {}), {
      'android/Helper.kt': [
        '/* Not:',
        'package dev.angularlynx.shell',
        '/* nested */',
        'package dev.angularlynx.shell.too',
        '*/',
        'package com.example.helper',
      ].join('\n'),
      'android/Helper.java': [
        '/*',
        'package dev.angularlynx.shell;',
        '*/',
        'package com.example.helper;',
      ].join('\n'),
    });
    expect(() => checkJvmPackages(read('native/commented'))).not.toThrow();

    plugin('native/java', only('android', {}), {
      // Java's block comments don't nest: the first */ ends this one.
      'android/Sneaky.java': [
        '/* /* */',
        'package dev.angularlynx.shell;',
      ].join('\n'),
    });
    expect(() => checkJvmPackages(read('native/java'))).toThrow(
      "The native plugin file java/Sneaky.java is in the shell's package",
    );
  });

  it('reads a /* in a line comment or a string as text, so the package after it counts', () => {
    plugin('native/line', only('android', {}), {
      'android/Helper.kt': '// See /* the docs\npackage dev.angularlynx.shell',
    });
    expect(() => checkJvmPackages(read('native/line'))).toThrow(
      "The native plugin file line/Helper.kt is in the shell's package",
    );
    plugin('native/string', only('android', {}), {
      'android/Helper.kt':
        '@file:JvmName("Paths/*")\npackage dev.angularlynx.shell',
    });
    expect(() => checkJvmPackages(read('native/string'))).toThrow(
      "The native plugin file string/Helper.kt is in the shell's package",
    );
  });

  it('passes a package of its own, a file without one, and no sources', () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'android/Script.kt': 'fun main() {}',
      'android/Readme.txt': 'package dev.angularlynx.shell',
    });
    plugin('native/ios', only('ios', {}));
    expect(() =>
      checkJvmPackages(read('native/greeter', 'native/ios')),
    ).not.toThrow();
  });
});

describe('iosPluginsSwift', () => {
  it('registers each module and element with the LynxView config', () => {
    plugin('native/greeter', GREETER, greeterFiles);
    const swift = iosPluginsSwift(read('native/greeter'));
    expect(swift).toContain('enum AngularLynxPlugins {');
    expect(swift).toContain(
      'static func register(in config: LynxConfig, host: UIViewController) {',
    );
    // The controller, held weakly: Lynx keeps a module's param as long as
    // the config, which the controller keeps.
    expect(swift).toContain('let pluginHost = AngularLynxPluginHost(host)');
    expect(swift).toContain(
      'config.register(GreeterModule.self, withName: "Greeter", param: pluginHost)',
    );
    expect(swift).toContain(
      'config.registerUI(NativeSwitch.self, withName: "native-switch")',
    );
    expect(swift).toContain('  weak var viewController: UIViewController?');
  });

  it('puts a class named for a Swift keyword in backticks, as its declaration is', () => {
    plugin(
      'native/keywords',
      only('ios', {
        modules: { Switch: 'switch' },
        elements: { 'native-in': 'in' },
      }),
    );
    const swift = iosPluginsSwift(read('native/keywords'));
    expect(swift).toContain(
      'config.register(`switch`.self, withName: "Switch", param: pluginHost)',
    );
    expect(swift).toContain(
      'config.registerUI(`in`.self, withName: "native-in")',
    );
  });

  it('makes no host for elements alone', () => {
    plugin(
      'native/elements',
      only('ios', { elements: { 'native-switch': 'NativeSwitch' } }),
    );
    expect(iosPluginsSwift(read('native/elements'))).not.toContain(
      'let pluginHost',
    );
  });

  it('registers nothing without plugins, and still compiles', () => {
    expect(iosPluginsSwift([])).toContain(
      'static func register(in config: LynxConfig, host: UIViewController) {}',
    );
  });
});

describe('androidPluginsKotlin', () => {
  it('registers each module and element with the LynxViewBuilder', () => {
    plugin('native/greeter', GREETER, greeterFiles);
    const kotlin = androidPluginsKotlin(read('native/greeter'));
    expect(kotlin).toContain('package dev.angularlynx.shell');
    expect(kotlin).toContain(
      'fun register(builder: LynxViewBuilder, activity: ComponentActivity) {',
    );
    expect(kotlin).toContain(
      'builder.registerModule("Greeter", com.example.greeter.GreeterModule::class.java, activity)',
    );
    expect(kotlin).toContain(
      [
        '        builder.addBehavior(object : Behavior("native-switch") {',
        '            override fun createUI(context: LynxContext): LynxUI<*> =',
        '                com.example.other.NativeSwitch(context)',
        '        })',
      ].join('\n'),
    );
  });

  it('escapes the parts of a class name that are Kotlin keywords', () => {
    plugin(
      'native/keywords',
      only('android', {
        packageName: 'com.example.in',
        modules: { Greeter: 'GreeterModule' },
        elements: { 'native-switch': 'com.example.object.when.NativeSwitch' },
      }),
    );
    const kotlin = androidPluginsKotlin(read('native/keywords'));
    expect(kotlin).toContain(
      'builder.registerModule("Greeter", com.example.`in`.GreeterModule::class.java, activity)',
    );
    expect(kotlin).toContain(
      '                com.example.`object`.`when`.NativeSwitch(context)',
    );
  });

  it('registers nothing without plugins, and still compiles', () => {
    expect(androidPluginsKotlin([])).toContain(
      'fun register(builder: LynxViewBuilder, activity: ComponentActivity) {}',
    );
  });
});

describe('the templates', () => {
  // The shells call AngularLynxPlugins.register(), so the templates carry
  // the registration of no plugins, which an app without plugins keeps.
  it('hold the registration an app without plugins gets', () => {
    const templates = path.join(import.meta.dirname, '../templates');
    expect(
      readFileSync(
        path.join(templates, 'ios/App/AngularLynxPlugins.swift'),
        'utf8',
      ),
    ).toBe(iosPluginsSwift([]));
    expect(
      readFileSync(
        path.join(
          templates,
          'android/app/src/main/java/dev/angularlynx/shell/AngularLynxPlugins.kt',
        ),
        'utf8',
      ),
    ).toBe(androidPluginsKotlin([]));
  });
});
