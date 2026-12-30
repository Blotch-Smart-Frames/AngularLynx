import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderEjectedProject } from '../eject.ts';
import { TEMPLATES_DIR } from '../generate.ts';
import { type NativeAppOptions, resolveAppOptions } from '../options.ts';
import { readWatchApp } from '../watch-app.ts';
import { iosGenerator } from './project.ts';
import {
  checkWatchSdk,
  explainMissingWatchOs,
  iosWatchApp,
  watchAppWarnings,
} from './watch-app.ts';

const PROJECT = 'App.xcodeproj/project.pbxproj';
const SOURCE = '@main struct CookApp {}';
const ICON_SET = 'Assets.xcassets/AppIcon.appiconset';

const plist = (entries: Record<string, string>) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    '<dict>',
    ...Object.entries(entries).map(
      ([key, value]) => `\t<key>${key}</key>\n\t<string>${value}</string>`,
    ),
    '</dict>',
    '</plist>',
  ].join('\n');

describe('the Apple Watch app', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-watch-'));
    dir = path.join(root, 'ios');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Writes files of the watch app, relative to its ios folder.
   */
  const write = (files: Record<string, string | Buffer>) => {
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(root, 'native/watch/ios', name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, contents);
    }
  };
  const resolve = (options: Partial<NativeAppOptions> = {}) =>
    resolveAppOptions(
      {
        appId: 'com.example.cook',
        version: '1.4.0',
        buildNumber: 42,
        watchApp: { path: 'native/watch' },
        ...options,
      },
      { projectName: 'cook' },
    );
  const generate = (options?: Partial<NativeAppOptions>) => {
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(TEMPLATES_DIR, 'ios'), dir, { recursive: true });
    const app = resolve(options);
    iosGenerator.configure(dir, app, root);
    iosGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
    iosGenerator.writePlugins(dir, app, root);
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  const exists = (file: string) => existsSync(path.join(dir, file));
  const watchFiles = () =>
    readdirSync(path.join(dir, 'WatchApp'), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(
          path.join(dir, 'WatchApp'),
          path.join(entry.parentPath, entry.name),
        ),
      )
      .sort();
  /**
   * The settings of one of the watch target's configurations.
   */
  const settings = (id = '056D3BE859371C081B075445') =>
    new RegExp(
      `^\\t\\t${id} /\\* \\w+ \\*/ = \\{[\\s\\S]*?buildSettings = \\{\\n([\\s\\S]*?)\\n\\t\\t\\t\\};`,
      'm',
    )
      .exec(read(PROJECT))![1]!
      .split('\n')
      .map((line) => line.trim());

  it("is an app of its own inside the iPhone app's, with its version", () => {
    write({ 'CookApp.swift': SOURCE });
    generate();
    const project = read(PROJECT);
    expect(settings()).toEqual([
      'ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;',
      'CODE_SIGN_ENTITLEMENTS = "";',
      'CODE_SIGN_STYLE = Automatic;',
      'GENERATE_INFOPLIST_FILE = YES;',
      'INFOPLIST_KEY_CFBundleDisplayName = "$(ANGULAR_LYNX_DISPLAY_NAME)";',
      'INFOPLIST_KEY_WKCompanionAppBundleIdentifier = "com.example.cook";',
      'LD_RUNPATH_SEARCH_PATHS = (',
      '"$(inherited)",',
      '"@executable_path/Frameworks",',
      ');',
      'PRODUCT_BUNDLE_IDENTIFIER = "com.example.cook.watchkitapp";',
      'PRODUCT_NAME = WatchApp;',
      'SDKROOT = watchos;',
      'SKIP_INSTALL = YES;',
      'TARGETED_DEVICE_FAMILY = 4;',
      'WATCHOS_DEPLOYMENT_TARGET = 10.0;',
    ]);
    // The version and the build number come from the file the app reads too.
    for (const id of ['056D3BE859371C081B075445', '302CE26AEA7B65F614CEE22C']) {
      expect(project).toMatch(
        new RegExp(
          `${id} /\\* \\w+ \\*/ = \\{\\n\\t\\t\\tisa = XCBuildConfiguration;\\n\\t\\t\\tbaseConfigurationReference = 33520879069FA35A78AACE2A `,
        ),
      );
    }
    expect(read('Config/App.xcconfig')).toContain('MARKETING_VERSION = 1.4.0');
    expect(project).toContain('dstPath = "$(CONTENTS_FOLDER_PATH)/Watch";');
    expect(project).toContain('dstSubfolderSpec = 16;');
    expect(project).toContain('explicitFileType = wrapper.application;');
    expect(watchFiles()).toEqual([
      'AngularLynxIcon.xcassets/AppIcon.appiconset/AppIcon.png',
      'AngularLynxIcon.xcassets/AppIcon.appiconset/Contents.json',
      'CookApp.swift',
    ]);
  });

  it('is beside the extensions, each object defined once', () => {
    write({ 'CookApp.swift': SOURCE });
    generate({
      shareTarget: { mimeTypes: ['text/plain'] },
      liveActivities: [{ kind: 'timer' }],
    });
    const project = read(PROJECT);
    const targets = /targets = \(\n([^)]*)\);/.exec(project)![1]!;
    expect(targets.match(/(?<=\/\* )\w+/g)).toEqual([
      'App',
      'ShareExtension',
      'WidgetKitExtension',
      'WatchApp',
    ]);
    const defined = [...project.matchAll(/^\t\t([0-9A-F]{24}) .*= \{/gm)].map(
      ([, id]) => id!,
    );
    expect(new Set(defined).size).toBe(defined.length);
    // Every object that's named is there.
    for (const [id] of project.matchAll(/\b[0-9A-F]{24}\b/g)) {
      expect(defined).toContain(id);
    }
    // One phase for all the extensions, and one for the watch app.
    expect(project.match(/name = "Embed [\w ]+";/g)).toEqual([
      'name = "Embed Frameworks";',
      'name = "Embed Foundation Extensions";',
      'name = "Embed Watch Content";',
    ]);
  });

  it('adds nothing to an app that only talks to one', () => {
    write({ 'CookApp.swift': SOURCE });
    generate({ watchApp: true });
    expect(exists('WatchApp')).toBe(false);
    expect(read(PROJECT)).toBe(
      readFileSync(path.join(TEMPLATES_DIR, 'ios', PROJECT), 'utf8'),
    );
  });

  it('takes its Info.plist, its entitlements and a name of its own', () => {
    write({
      'CookApp.swift': SOURCE,
      'Info.plist': plist({ NSHealthShareUsageDescription: 'Heart rate' }),
      'WatchApp.entitlements': plist({}),
      '.DS_Store': 'x',
    });
    generate();
    expect(settings()).toEqual(
      expect.arrayContaining([
        'CODE_SIGN_ENTITLEMENTS = "WatchApp/WatchApp.entitlements";',
        'INFOPLIST_FILE = WatchApp/Info.plist;',
        'INFOPLIST_KEY_CFBundleDisplayName = "$(ANGULAR_LYNX_DISPLAY_NAME)";',
      ]),
    );
    // Xcode would copy them into the app as files of it.
    expect(read(PROJECT)).toMatch(
      /membershipExceptions = \(\n\t\t\t\tInfo\.plist,\n\t\t\t\tWatchApp\.entitlements,\n\t\t\t\);\n\t\t\ttarget = 06B868B88326177407E2BCF3/,
    );
    expect(watchFiles()).not.toContain('.DS_Store');

    write({ 'Info.plist': plist({ CFBundleDisplayName: 'Cook timers' }) });
    generate();
    expect(settings().join('\n')).not.toContain('CFBundleDisplayName');
    expect(read('WatchApp/Info.plist')).toContain('Cook timers');
  });

  it("has the iPhone app's icon, or its own", () => {
    write({
      'CookApp.swift': SOURCE,
      // A catalog with images and no icon.
      'Assets.xcassets/Pan.imageset/Contents.json': '{}',
    });
    const icon = png(1024, 1024);
    writeFileSync(path.join(root, 'icon.png'), icon);
    generate({ icon: 'icon.png' });
    const copied = 'WatchApp/AngularLynxIcon.xcassets/AppIcon.appiconset';
    expect(readFileSync(path.join(dir, copied, 'AppIcon.png'))).toEqual(icon);
    expect(JSON.parse(read(`${copied}/Contents.json`)).images).toEqual([
      {
        filename: 'AppIcon.png',
        idiom: 'universal',
        platform: 'watchos',
        size: '1024x1024',
      },
    ]);

    write({
      [`${ICON_SET}/Contents.json`]: JSON.stringify({
        images: [{ filename: 'Own.png', platform: 'watchos' }],
      }),
      [`${ICON_SET}/Own.png`]: icon,
    });
    generate({ icon: 'icon.png' });
    expect(exists('WatchApp/AngularLynxIcon.xcassets')).toBe(false);
    expect(exists(`WatchApp/${ICON_SET}/Own.png`)).toBe(true);
  });

  it("names the file that's wrong in an icon of its own", () => {
    write({ 'CookApp.swift': SOURCE });
    const check = (files: Record<string, string>) => {
      rmSync(path.join(root, 'native/watch/ios/Assets.xcassets'), {
        recursive: true,
        force: true,
      });
      write(files);
      return () => iosWatchApp(resolve(), root);
    };
    const contents = `${ICON_SET}/Contents.json`;
    expect(
      check({ 'Assets.xcassets/Icon.appiconset/Contents.json': '{}' }),
    ).toThrow(
      "native/watch/ios/Assets.xcassets/Icon.appiconset isn't the watch app's icon: Xcode looks for AppIcon.appiconset.",
    );
    expect(check({ [`${ICON_SET}/AppIcon.png`]: '' })).toThrow(
      `native/watch/ios/${ICON_SET} has no Contents.json`,
    );
    expect(check({ [contents]: 'no' })).toThrow(
      `native/watch/ios/${contents} is not valid JSON`,
    );
    expect(
      check({
        [contents]: '{"images":[{"platform":"watchos","filename":"Pan.png"}]}',
      }),
    ).toThrow(
      `native/watch/ios/${contents} names Pan.png, which isn't beside it.`,
    );
    for (const images of [
      undefined,
      [{ idiom: 'universal', platform: 'watchos' }],
      [{ idiom: 'universal', platform: 'ios', filename: 'Pan.png' }],
      [{ filename: 'Pan.png' }],
    ]) {
      expect(
        check({
          [contents]: JSON.stringify({ images }),
          [`${ICON_SET}/Pan.png`]: '',
        }),
      ).toThrow(`native/watch/ios/${contents} has no image for watchOS.`);
    }
    expect(
      check({
        [contents]: '{"images":[{"idiom":"watch","filename":"Pan.png"}]}',
        [`${ICON_SET}/Pan.png`]: '',
      })(),
    ).toMatchObject({ hasIcon: true });
  });

  it('drops what the app has deleted', () => {
    write({ 'CookApp.swift': SOURCE, 'Old.swift': '' });
    generate();
    rmSync(path.join(root, 'native/watch/ios/Old.swift'));
    iosGenerator.writePlugins(dir, resolve(), root);
    expect(watchFiles()).not.toContain('Old.swift');
  });

  it("refuses a folder it can't be built from", () => {
    const check = () => iosWatchApp(resolve(), root);
    expect(check).toThrow(
      'watchApp has the path native/watch, which is not a folder.',
    );
    mkdirSync(path.join(root, 'native/watch'), { recursive: true });
    expect(check).toThrow('native/watch, which watchApp names, has no ios');
    // A Wear OS app alone is fine.
    mkdirSync(path.join(root, 'native/watch/android'));
    expect(check()).toBeUndefined();
    generate();
    expect(exists('WatchApp')).toBe(false);
    expect(watchAppWarnings(resolve(), root)).toEqual([]);
    write({ 'Info.plist': plist({}) });
    expect(check).toThrow('native/watch/ios has no Swift in it');
    write({ 'CookApp.swift': SOURCE, 'Cook.entitlements': plist({}) });
    expect(check).toThrow(
      "native/watch/ios/Cook.entitlements isn't what the watch app is signed with. Call it native/watch/ios/WatchApp.entitlements.",
    );
  });

  it('is checked without an app to build', () => {
    for (const value of [undefined, true]) readWatchApp(value, root);
    expect(() => readWatchApp({ path: 'native/watch' }, root)).toThrow(
      'which is not a folder',
    );
    expect(() => readWatchApp({}, root)).toThrow(
      "needs the watch app's folder",
    );
  });

  it('goes with an ejected project', () => {
    write({ 'CookApp.swift': SOURCE });
    const files = renderEjectedProject({
      platform: 'ios',
      projectRoot: root,
      projectName: 'cook',
      app: { appId: 'com.example.cook', watchApp: { path: 'native/watch' } },
      generatorVersion: '1.0.0',
    });
    expect(files.get('WatchApp/CookApp.swift')?.toString()).toBe(SOURCE);
    expect(files.get(PROJECT)?.toString()).toContain(
      '/* Embed Watch Content */',
    );
  });

  it('says what of its Info.plist it gets from the iPhone app instead', () => {
    const warnings = (entries: Record<string, string>) => {
      write({ 'CookApp.swift': SOURCE, 'Info.plist': plist(entries) });
      return watchAppWarnings(resolve(), root);
    };
    write({ 'CookApp.swift': SOURCE });
    expect(watchAppWarnings(resolve(), root)).toEqual([]);
    expect(warnings({ NSHealthShareUsageDescription: 'Why' })).toEqual([]);
    // The same, or Xcode's own way to say so.
    expect(
      warnings({
        CFBundleShortVersionString: '1.4.0',
        CFBundleVersion: '$(CURRENT_PROJECT_VERSION)',
        CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
        WKCompanionAppBundleIdentifier: 'com.example.cook',
      }),
    ).toEqual([]);
    expect(
      warnings({
        CFBundleShortVersionString: '2.0',
        CFBundleVersion: '7',
        CFBundleIdentifier: 'com.example.watch',
        WKCompanionAppBundleIdentifier: 'com.example.phone',
      }),
    ).toEqual([
      "native/watch/ios/Info.plist has the CFBundleShortVersionString 2.0, but the watch app gets 1.4.0: the iPhone app's version. Take CFBundleShortVersionString out of the file.",
      "native/watch/ios/Info.plist has the CFBundleVersion 7, but the watch app gets 42: the iPhone app's buildNumber. Take CFBundleVersion out of the file.",
      "native/watch/ios/Info.plist has the CFBundleIdentifier com.example.watch, but the watch app gets com.example.cook.watchkitapp: made from the iPhone app's appId. Take CFBundleIdentifier out of the file.",
      "native/watch/ios/Info.plist has the WKCompanionAppBundleIdentifier com.example.phone, but the watch app gets com.example.cook: the iPhone app's appId. Take WKCompanionAppBundleIdentifier out of the file.",
    ]);
    // Not what a comment says.
    write({
      'Info.plist': `<!-- ${plist({ CFBundleVersion: '7' })} -->`,
    });
    expect(watchAppWarnings(resolve(), root)).toEqual([]);
  });

  it('says how to install watchOS, or do without', async () => {
    const xcrun = path.join(root, 'bin/xcrun');
    mkdirSync(path.dirname(xcrun));
    vi.stubEnv('PATH', `${path.dirname(xcrun)}:${process.env['PATH']}`);
    const answer = (body: string) => {
      writeFileSync(xcrun, `#!/bin/sh\n${body}\n`);
      chmodSync(xcrun, 0o755);
    };
    answer(`[ "$*" = "--sdk watchos --show-sdk-version" ] && echo 27.3`);
    await checkWatchSdk('native/watch/ios');
    answer('exit 1');
    await expect(checkWatchSdk('native/watch/ios')).rejects.toThrow(
      "The watch app in native/watch/ios needs the watchOS SDK, which this Xcode doesn't have. Install watchOS in Xcode's settings under Components, or run `xcodebuild -downloadPlatform watchOS`. To build without the watch app, set watchApp to true in angular.json.",
    );

    const error = new Error(
      'This scheme builds an embedded Apple Watch app. watchOS 27.3 must be installed in order to run the scheme',
    );
    expect(explainMissingWatchOs(error, resolve()).message).toMatch(
      /^Xcode can't build the watch app without watchOS\. Install watchOS [\s\S]*embedded Apple Watch app/,
    );
    // Beside another error, in an app without a watch app.
    expect(explainMissingWatchOs(error, resolve({ watchApp: true }))).toBe(
      error,
    );
    const other = new Error('error: Something else');
    expect(explainMissingWatchOs(other, resolve())).toBe(other);
  });
});

/**
 * The start of a PNG, which is all the generator reads of an icon.
 */
const png = (width: number, height: number): Buffer => {
  const header = Buffer.alloc(24);
  header.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
};
