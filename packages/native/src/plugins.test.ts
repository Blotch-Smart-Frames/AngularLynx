import {
  existsSync,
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
  androidResources,
  checkAndroidResources,
  checkIosResources,
  checkJvmPackages,
  checkSwiftTypes,
  copyPluginResources,
  copyPluginSources,
  iosPluginsSwift,
  pluginInputFiles,
  readNativePlugins,
  swiftTypeNames,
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

describe("readNativePlugins' Android resources", () => {
  it('takes android/res as the resource folder when the manifest names none', () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'android/res/values/colors.xml': '<resources/>',
    });
    expect(read('native/greeter')[0]!.android.resDir).toBe(
      path.join(root, 'native/greeter/android/res'),
    );
  });

  it('takes the folder resDir names, inside or outside the sources', () => {
    plugin('native/named', only('android', { resDir: 'resources' }), {
      'resources/values/colors.xml': '<resources/>',
    });
    expect(read('native/named')[0]!.android).toEqual({
      resDir: path.join(root, 'native/named/resources'),
      modules: [],
      elements: [],
    });
  });

  it('has none without res/ or resDir', () => {
    plugin('native/greeter', GREETER, greeterFiles);
    expect(read('native/greeter')[0]!.android.resDir).toBeUndefined();
  });

  it('rejects a resDir that is not a folder inside the plugin, or on iOS', () => {
    plugin('native/missing', only('android', { resDir: 'res' }));
    expect(() => read('native/missing')).toThrow(
      /platforms\.android\.resDir "res" is not a folder inside the plugin/,
    );
    // iOS has no res folder: its resources are compiled from the sources.
    plugin('native/ios', only('ios', { resDir: 'res' }));
    expect(() => read('native/ios')).toThrow(/platforms\.ios has no "resDir"/);
  });
});

describe('androidResources', () => {
  let count = 0;
  /**
   * The resources of a plugin folder of its own, so one case's files aren't
   * another's.
   */
  const resources = (files: Record<string, string>) => {
    const folder = `native/res-${++count}`;
    plugin(folder, only('android', { resDir: 'res' }), files);
    return androidResources(path.join(root, folder, 'res'), 'res/res');
  };

  it("names each value's resource, and each file's by its folder and name", () => {
    expect(
      resources({
        'res/values/colors.xml': `<?xml version="1.0" encoding="utf-8"?>
          <!-- <color name="commented">#000</color> -->
          <resources xmlns:tools="http://schemas.android.com/tools">
            <color name="brand">#123456</color>
            <string name="greeting"><![CDATA[<b>Hi</b>]]></string>
            <style name="Theme.Greeter" parent="Theme.Material3.DayNight">
              <item name="colorPrimary">@color/brand</item>
            </style>
            <item type="dimen" name="gap">4dp</item>
            <declare-styleable name="GreeterView">
              <attr name="tone" format="color" />
              <attr name="android:text" />
            </declare-styleable>
            <string-array name="greetings"><item>Hi</item></string-array>
          </resources>`,
        'res/values-night/colors.xml':
          '<resources><color name="brand">#654321</color></resources>',
        'res/drawable/ic_wave.xml': '<vector/>',
        'res/drawable-hdpi/photo.9.png': '',
        'res/font/source_sans.ttf': '',
        'res/.DS_Store': '',
      }).map(({ type, name, file }) => `${type}/${name} ${file}`),
    ).toEqual([
      'drawable/ic_wave res/res/drawable/ic_wave.xml',
      'drawable/photo res/res/drawable-hdpi/photo.9.png',
      'font/source_sans res/res/font/source_sans.ttf',
      'color/brand res/res/values/colors.xml',
      'string/greeting res/res/values/colors.xml',
      // As R names it: R.style.Theme_Greeter.
      'style/Theme_Greeter res/res/values/colors.xml',
      'dimen/gap res/res/values/colors.xml',
      'styleable/GreeterView res/res/values/colors.xml',
      // A new attribute, declared with its format; android:text is the
      // platform's.
      'attr/tone res/res/values/colors.xml',
      'array/greetings res/res/values/colors.xml',
      'color/brand res/res/values-night/colors.xml',
    ]);
  });

  it("declares a styleable's attribute by its format or its values, not by how its tag closes", () => {
    expect(
      resources({
        'res/values/attrs.xml': `<resources>
            <declare-styleable name="Wave">
              <attr name="tone"></attr>
              <attr name="shade" />
              <attr name="size" format="dimension"></attr>
              <attr name="mode">
                <enum name="calm" value="0" />
                <enum name="rough" value="1" />
              </attr>
              <attr name="edges"><flag name="top" value="1" /></attr>
            </declare-styleable>
          </resources>`,
      }).map(({ type, name }) => `${type}/${name}`),
    ).toEqual(['styleable/Wave', 'attr/size', 'attr/mode', 'attr/edges']);
  });

  it('rejects a file or folder Android reads no resources from', () => {
    expect(() => resources({ 'res/colors.xml': '' })).toThrow(
      'res/res/colors.xml is not in a resource folder, such as values/ or drawable/.',
    );
    expect(() => resources({ 'res/images/a.png': '' })).toThrow(
      'res/res/images is not a folder Android reads resources from, such as values/, values-night/, drawable/ or font/.',
    );
    expect(() => resources({ 'res/drawable/icons/a.png': '' })).toThrow(
      'res/res/drawable/icons: Android reads no folders inside a resource folder. Put its files in drawable/ itself.',
    );
    expect(() => resources({ 'res/values/colors.json': '' })).toThrow(
      'res/res/values/colors.json: a values folder holds XML files.',
    );
  });
});

describe('checkAndroidResources', () => {
  /**
   * The generated project's app/, with the shell's resources.
   */
  const appDir = () => {
    const dir = path.join(root, 'app');
    for (const [file, contents] of Object.entries({
      'src/main/res/values/colors.xml':
        '<resources><color name="splash_background">#fff</color></resources>',
      'src/main/res/values/themes.xml':
        '<resources><style name="Theme.App" parent="Theme.Material3.DayNight" /></resources>',
      'src/main/res/drawable/ic_launcher_foreground.xml': '<vector/>',
      'src/debug/res/xml/network_security_config.xml': '<network/>',
      'build.gradle.kts':
        'resValue("string", "app_name", appConfig("appName"))',
    })) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), contents);
    }
    return dir;
  };

  it("refuses a plugin resource of the same name as one of the shell's", () => {
    plugin('native/brand', only('android', {}), {
      'android/res/values/colors.xml':
        '<resources><color name="splash_background">#000</color></resources>',
    });
    expect(() => checkAndroidResources(read('native/brand'), appDir())).toThrow(
      "The native plugin file brand/android/res/values/colors.xml defines the color splash_background, which the shell defines too (src/main/res/values/colors.xml), and an app has one R. Give the plugin's resources a prefix of its own, e.g. brand_splash_background.",
    );
    plugin('native/named', only('android', {}), {
      'android/res/values/strings.xml':
        '<resources><string name="app_name">Hi</string></resources>',
    });
    expect(() => checkAndroidResources(read('native/named'), appDir())).toThrow(
      'defines the string app_name, which the shell defines too (build.gradle.kts)',
    );
    plugin('native/theme', only('android', {}), {
      'android/res/values/themes.xml':
        '<resources><style name="Theme_App" /></resources>',
    });
    expect(() => checkAndroidResources(read('native/theme'), appDir())).toThrow(
      'defines the style Theme_App, which the shell defines too',
    );
  });

  it("refuses two plugins' resources of the same name, and passes the rest", () => {
    plugin('native/a', only('android', {}), {
      'android/res/values/colors.xml':
        '<resources><color name="a_tone">#000</color></resources>',
      'android/res/values-night/colors.xml':
        '<resources><color name="a_tone">#fff</color></resources>',
      'android/res/drawable/wave.xml': '<vector/>',
    });
    plugin('native/b', only('android', {}), {
      'android/res/drawable-night/wave.xml': '<vector/>',
    });
    plugin('native/c', only('ios', {}));
    expect(() =>
      checkAndroidResources(read('native/a', 'native/c'), appDir()),
    ).not.toThrow();
    expect(() =>
      checkAndroidResources(read('native/a', 'native/b'), appDir()),
    ).toThrow(
      'The native plugin file b/android/res/drawable-night/wave.xml defines the drawable wave, which the plugin file a/android/res/drawable/wave.xml defines too',
    );
  });
});

describe('copyPluginResources', () => {
  it("copies each plugin's resource folder over the last copy", () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'android/res/values/colors.xml': '<resources/>',
    });
    plugin('native/no-res', only('android', {}));
    const into = path.join(root, 'out/plugin-res');
    mkdirSync(path.join(into, 'stale'), { recursive: true });
    copyPluginResources(read('native/greeter', 'native/no-res'), into);
    expect(
      readFileSync(path.join(into, 'greeter/values/colors.xml'), 'utf8'),
    ).toBe('<resources/>');
    expect(existsSync(path.join(into, 'stale'))).toBe(false);
    expect(existsSync(path.join(into, 'no-res'))).toBe(false);
  });
});

describe('checkIosResources', () => {
  /**
   * The generated project's App/, with the shell's catalog and a resource.
   */
  const appDir = () => {
    const dir = path.join(root, 'App');
    for (const file of [
      'Assets.xcassets/Contents.json',
      'Assets.xcassets/AppIcon.appiconset/Contents.json',
      'Assets.xcassets/LaunchBackground.colorset/Contents.json',
      'Info.plist',
      'AppDelegate.swift',
      'PrivacyInfo.xcprivacy',
    ]) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), '{}');
    }
    return dir;
  };

  it("refuses an asset of the same name as one in the shell's catalog", () => {
    plugin('native/brand', only('ios', {}), {
      'ios/Brand.xcassets/Contents.json': '{}',
      'ios/Brand.xcassets/LaunchBackground.colorset/Contents.json': '{}',
    });
    expect(() => checkIosResources(read('native/brand'), appDir())).toThrow(
      "The native plugin file brand/ios/Brand.xcassets/LaunchBackground.colorset names the asset LaunchBackground, which the shell names too (Assets.xcassets/LaunchBackground.colorset). The app compiles every catalog into one, where Xcode keeps one of the two and only warns: give the plugin's assets a prefix of its own, e.g. BrandLaunchBackground.",
    );
  });

  it("refuses two plugins' assets or files of the same name, and passes the rest", () => {
    plugin('native/a', only('ios', {}), {
      'ios/A.swift': '',
      'ios/Colors.xcassets/Contents.json': '{}',
      'ios/Colors.xcassets/Tone.colorset/Contents.json': '{}',
      // A folder that provides a namespace puts its name before its assets'.
      'ios/Colors.xcassets/Icons/Contents.json':
        '{"properties":{"provides-namespace":true}}',
      'ios/Colors.xcassets/Icons/Wave.imageset/Contents.json': '{}',
      'ios/Fonts/Source.ttf': '',
      'ios/en.lproj/Localizable.strings': '',
      // Copied as one folder.
      'ios/Kit.bundle/a.png': '',
      'ios/Kit.bundle/b.png': '',
      // actool reports what's wrong with it.
      'ios/Colors.xcassets/Broken/Contents.json': '{',
      'ios/Colors.xcassets/Broken/Tint.colorset/Contents.json': '{}',
      'ios/.hidden/Source.ttf': '',
    });
    plugin('native/b', only('ios', {}), {
      'ios/B.swift': '',
      'ios/B.h': '',
      'ios/Colors.xcassets/Contents.json': '{}',
      'ios/Colors.xcassets/Wave.imageset/Contents.json': '{}',
      'ios/Main.storyboard': '',
      'ios/fr.lproj/Localizable.strings': '',
    });
    plugin('native/c', only('ios', {}), {
      'ios/Colors.xcassets/Contents.json': '{}',
      'ios/Colors.xcassets/Tone.colorset/Contents.json': '{}',
    });
    plugin('native/d', only('ios', {}), { 'ios/More/Source.ttf': '' });
    plugin('native/e', only('ios', {}), {
      'ios/en.lproj/Localizable.strings': '',
    });
    plugin('native/f', only('ios', {}), { 'ios/PrivacyInfo.xcprivacy': '' });

    expect(() =>
      checkIosResources(read('native/a', 'native/b'), appDir()),
    ).not.toThrow();
    expect(() =>
      checkIosResources(read('native/a', 'native/c'), appDir()),
    ).toThrow(
      'The native plugin file c/ios/Colors.xcassets/Tone.colorset names the asset Tone, which the plugin file a/ios/Colors.xcassets/Tone.colorset names too.',
    );
    expect(() =>
      checkIosResources(read('native/a', 'native/d'), appDir()),
    ).toThrow(
      "The native plugin file d/ios/More/Source.ttf is copied into the app as Source.ttf, as the plugin file a/ios/Fonts/Source.ttf is. Xcode copies a plugin's resources to the top of the app, out of their folders: give the file a name of its own.",
    );
    expect(() =>
      checkIosResources(read('native/a', 'native/e'), appDir()),
    ).toThrow('is copied into the app as en.lproj/Localizable.strings');
    expect(() => checkIosResources(read('native/f'), appDir())).toThrow(
      'is copied into the app as PrivacyInfo.xcprivacy, as the shell file PrivacyInfo.xcprivacy is.',
    );
  });

  it("refuses an image in a sprite atlas of the same name as another plugin's", () => {
    plugin('native/a', only('ios', {}), {
      'ios/A.xcassets/Contents.json': '{}',
      'ios/A.xcassets/Sprites.spriteatlas/Contents.json':
        '{"properties":{"provides-namespace":true}}',
      'ios/A.xcassets/Sprites.spriteatlas/Wave.imageset/Contents.json': '{}',
      'ios/A.xcassets/Plain.spriteatlas/Contents.json': '{}',
      'ios/A.xcassets/Plain.spriteatlas/Tide.imageset/Contents.json': '{}',
    });
    plugin('native/b', only('ios', {}), {
      'ios/B.xcassets/Contents.json': '{}',
      'ios/B.xcassets/Sprites/Contents.json':
        '{"properties":{"provides-namespace":true}}',
      'ios/B.xcassets/Sprites/Wave.imageset/Contents.json': '{}',
    });
    plugin('native/c', only('ios', {}), {
      'ios/C.xcassets/Contents.json': '{}',
      'ios/C.xcassets/Tide.imageset/Contents.json': '{}',
    });
    expect(() =>
      checkIosResources(read('native/a', 'native/b'), appDir()),
    ).toThrow(
      'The native plugin file b/ios/B.xcassets/Sprites/Wave.imageset names the asset Sprites/Wave, which the plugin file a/ios/A.xcassets/Sprites.spriteatlas/Wave.imageset names too.',
    );
    expect(() =>
      checkIosResources(read('native/a', 'native/c'), appDir()),
    ).toThrow(
      'The native plugin file c/ios/C.xcassets/Tide.imageset names the asset Tide, which the plugin file a/ios/A.xcassets/Plain.spriteatlas/Tide.imageset names too.',
    );
  });

  it('refuses two bundles of one name in one plugin, which Xcode copies to one place', () => {
    plugin('native/kit', only('ios', {}), {
      'ios/UI/Kit.bundle/a.png': '',
      'ios/UI/Kit.bundle/b.png': '',
      'ios/Data/Kit.bundle/c.json': '',
    });
    expect(() => checkIosResources(read('native/kit'), appDir())).toThrow(
      'The native plugin file kit/ios/UI/Kit.bundle/a.png is copied into the app as Kit.bundle, as the plugin file kit/ios/Data/Kit.bundle/c.json is.',
    );
  });

  it("refuses a plugin's Info.plist, which the app's processed one is copied as", () => {
    plugin('native/plist', only('ios', {}), { 'ios/Info.plist': '' });
    expect(() => checkIosResources(read('native/plist'), appDir())).toThrow(
      "The native plugin file plist/ios/Info.plist is copied into the app as Info.plist, as the shell's App/Info.plist is.",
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
    for (const [, tag] of list.matchAll(/'([^']+)'/g)) {
      expect(RESERVED_TAGS).toContain(tag);
    }
  });
});

describe('pluginInputFiles', () => {
  it('lists every manifest and source file, sorted, for the input hash', () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'ios/Sub/NativeSwitch.swift': 'final class NativeSwitch {}',
    });
    const files = pluginInputFiles(['native/greeter'], root).map((file) =>
      path.relative(root, file),
    );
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
    expect(
      pluginInputFiles(['native/linked'], root).map((file) =>
        path.relative(root, file),
      ),
    ).toEqual([
      `native/linked/${PLUGIN_MANIFEST}`,
      'native/linked/ios/Shared.swift',
    ]);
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
    expect(readFileSync(path.join(into, 'greeter/Linked.swift'), 'utf8')).toBe(
      'final class GreeterModule {}',
    );
    expect(() => readFileSync(path.join(into, 'stale'))).toThrow();
  });

  it('leaves the Android resource folder out of the sources it is in', () => {
    plugin('native/greeter', GREETER, {
      ...greeterFiles,
      'android/res/values/colors.xml': '<resources/>',
    });
    const into = path.join(root, 'out/plugins');
    copyPluginSources(read('native/greeter'), 'android', into);
    expect(
      readFileSync(path.join(into, 'greeter/GreeterModule.kt'), 'utf8'),
    ).toContain('class GreeterModule');
    // Under src/main/java, Gradle would read none of it.
    expect(existsSync(path.join(into, 'greeter/res'))).toBe(false);
  });
});

describe('swiftTypeNames', () => {
  it("finds the types a file declares at its top level, not a member's", () => {
    expect(
      swiftTypeNames(
        [
          'import UIKit',
          'final class HapticsModule: NSObject {',
          '  struct Nested {}',
          '}',
          '@available(iOS 16.0, *)',
          'public struct Shortcut {}',
          '@objc(Thing) final class Thing {}',
          'private enum Mode {}',
          'protocol Greeting {}',
          'actor Counter {}',
          'typealias Callback = () -> Void',
          'extension String {}',
          '@interface AngularLynxCanvas : LynxUI',
        ].join('\n'),
      ),
    ).toEqual([
      'HapticsModule',
      'Shortcut',
      'Thing',
      'Mode',
      'Greeting',
      'Counter',
      'Callback',
      'AngularLynxCanvas',
    ]);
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
