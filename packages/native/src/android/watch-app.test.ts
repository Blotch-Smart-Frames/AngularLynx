import {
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderEjectedProject } from '../eject.ts';
import { TEMPLATES_DIR } from '../generate.ts';
import { type NativeAppOptions, resolveAppOptions } from '../options.ts';
import { readWatchApp } from '../watch-app.ts';
import { androidGenerator } from './project.ts';
import { androidWatchApp, androidWatchAppWarnings } from './watch-app.ts';

const manifest = ({
  root = '',
  application = '',
  activity = '.CookActivity',
}: {
  readonly root?: string;
  readonly application?: string;
  readonly activity?: string;
} = {}) =>
  [
    `<manifest xmlns:android="http://schemas.android.com/apk/res/android"${root}>`,
    `    <application${application}>`,
    '        <activity',
    `            android:name="${activity}"`,
    '            android:exported="true" />',
    '    </application>',
    '</manifest>',
  ].join('\n');

const LEAN = {
  'AndroidManifest.xml': manifest(),
  'CookActivity.kt': 'package com.example.cook\n\nclass CookActivity',
};

describe('the Wear OS app', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-wear-'));
    dir = path.join(root, 'android');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Replaces the watch app's android folder with these files.
   */
  const write = (files: Record<string, string>) => {
    const folder = path.join(root, 'native/watch/android');
    rmSync(folder, { recursive: true, force: true });
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(folder, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, contents);
    }
  };
  const resolve = (options: Partial<NativeAppOptions> = {}) =>
    resolveAppOptions(
      {
        appId: 'com.example.app',
        appName: 'Cook',
        version: '1.4.0',
        buildNumber: 42,
        watchApp: { path: 'native/watch' },
        ...options,
      },
      { projectName: 'cook' },
    );
  const read = (options?: Partial<NativeAppOptions>) =>
    androidWatchApp(resolve(options), root);
  const generate = (options?: Partial<NativeAppOptions>) => {
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    const app = resolve(options);
    androidGenerator.configure(dir, app, root);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
    androidGenerator.writePlugins(dir, app, root);
  };
  const text = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  /**
   * The files under one of the module's folders.
   */
  const files = (folder: string) =>
    readdirSync(path.join(dir, 'watch/src', folder), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(
          path.join(dir, 'watch/src', folder),
          path.join(entry.parentPath, entry.name),
        ),
      )
      .sort();

  it('is a module of its own, which only an app with one has', () => {
    const include = 'include(":watch")';
    const compose = 'id("org.jetbrains.kotlin.plugin.compose") version';
    write(LEAN);
    generate();
    expect(text('settings.gradle.kts')).toContain(include);
    expect(text('build.gradle.kts')).toContain(compose);
    // The phone app is built without Compose.
    expect(text('app/build.gradle.kts')).not.toContain('compose');
    // Wear OS connects only apps of one ID and key.
    const gradle = text('watch/build.gradle.kts');
    expect(gradle).toContain(
      'applicationId = phone.defaultConfig.applicationId',
    );
    expect(gradle).toContain(
      'signingConfig = phone.buildTypes.getByName("release").signingConfig',
    );

    rmSync(path.join(root, 'native'), { recursive: true });
    mkdirSync(path.join(root, 'native/watch/ios'), { recursive: true });
    for (const watchApp of [
      true,
      false,
      // Only an Apple Watch app.
      { path: 'native/watch' },
    ]) {
      generate({ watchApp });
      expect(existsSync(path.join(dir, 'watch'))).toBe(false);
      expect(text('settings.gradle.kts')).not.toMatch(/watch|wear/i);
      expect(text('build.gradle.kts')).not.toMatch(/angular-lynx:|plugin\.co/);
    }
    // Configured again, as a project is that's already without it.
    expect(() =>
      androidGenerator.configure(dir, resolve({ watchApp: true }), root),
    ).not.toThrow();
  });

  it('gets from the phone app what it has none of itself', () => {
    write(LEAN);
    generate({ appName: "Cook's 50% & more" });
    expect(text('watch/watch-app.properties')).toContain(
      ['namespace=com.example.cook', 'versionCode=1000000042', ''].join('\n'),
    );
    expect(files('main')).toEqual([
      'AndroidManifest.xml',
      // Gradle compiles nothing beside the manifest.
      'java/CookActivity.kt',
    ]);
    const added = text('watch/src/angular-lynx/AndroidManifest.xml');
    // Without it, Google Play would give a phone this app for its own.
    expect(added).toContain(
      '<uses-feature android:name="android.hardware.type.watch" />',
    );
    expect(added).toContain('android:icon="@mipmap/angular_lynx_watch_icon"');
    expect(added).toContain('android:label="@string/angular_lynx_watch_name"');
    expect(files('angular-lynx')).toEqual([
      'AndroidManifest.xml',
      'res/drawable/angular_lynx_watch_icon_background.xml',
      'res/drawable/angular_lynx_watch_icon_foreground.xml',
      'res/mipmap-anydpi-v26/angular_lynx_watch_icon.xml',
      'res/mipmap/angular_lynx_watch_icon.xml',
      'res/raw/angular_lynx_keep.xml',
      'res/values/angular_lynx_watch.xml',
      'res/values/angular_lynx_watch_name.xml',
    ]);
    expect(
      text('watch/src/angular-lynx/res/values/angular_lynx_watch_name.xml'),
    ).toContain(">Cook\\'s 50% &amp; more</string>");
  });

  // Gradle refuses two resources of one name, and Android Studio gives an
  // app's icon the names that the phone app's has.
  it('has one icon, whichever names its own files have', () => {
    const added = () => text('watch/src/angular-lynx/AndroidManifest.xml');
    const copied = () =>
      files('angular-lynx').filter((file) => /icon|launcher/.test(file));

    write({
      ...LEAN,
      'res/values/ic_launcher_background.xml':
        '<resources><color name="ic_launcher_background">#0F0</color></resources>',
    });
    generate();
    expect(copied()).not.toEqual([]);
    for (const file of copied()) {
      expect(file).not.toContain('ic_launcher');
      expect(text(`watch/src/angular-lynx/${file}`)).not.toContain(
        'ic_launcher',
      );
    }

    // One its manifest doesn't name is still the one it means.
    for (const [file, resource] of [
      ['res/mipmap-hdpi/ic_launcher.webp', '@mipmap/ic_launcher'],
      ['res/drawable/ic_launcher.xml', '@drawable/ic_launcher'],
    ] as const) {
      write({ ...LEAN, [file]: '' });
      generate();
      expect(added()).toContain(`android:icon="${resource}"`);
      expect(copied()).toEqual([]);
    }
  });

  // The two halves are in different apps, so nothing else would notice.
  it("has the capability the phone app's module looks for", () => {
    write(LEAN);
    generate();
    const capability = /<item>(\w+)<\/item>/.exec(
      text('watch/src/angular-lynx/res/values/angular_lynx_watch.xml'),
    )![1];
    expect(
      text('app/src/main/java/dev/angularlynx/shell/WatchAppModule.kt'),
    ).toContain(`"${capability}"`);
    expect(
      text('watch/src/angular-lynx/res/raw/angular_lynx_keep.xml'),
    ).toContain('tools:keep="@array/android_wear_capabilities"');
  });

  it('keeps its own icon, name, capabilities and folders', () => {
    const wear = (item: string) =>
      `<resources><string-array name="android_wear_capabilities"><item>${item}</item></string-array></resources>`;
    const own = {
      'AndroidManifest.xml': manifest({
        application: ' android:icon="@mipmap/cook" android:label="Timers"',
      }),
      'java/com/example/cook/CookActivity.kt': LEAN['CookActivity.kt'],
      'kotlin/com/example/cook/ui/Clock.kt': 'package com.example.cook.ui',
      'proguard-rules.pro': '-keep class com.example.cook.Recipe',
      'res/values/wear.xml': wear('angular_lynx_watch'),
    };
    write(own);
    generate();
    expect(files('main')).toEqual(Object.keys(own).sort());
    expect(files('angular-lynx')).toEqual([
      'AndroidManifest.xml',
      // Its own list needs it as much.
      'res/raw/angular_lynx_keep.xml',
    ]);
    expect(text('watch/src/angular-lynx/AndroidManifest.xml')).not.toMatch(
      /icon|label/,
    );

    write({ ...own, 'res/values/wear.xml': wear('cook_watch') });
    expect(() => read()).toThrow(
      'native/watch/android/res/values/wear.xml lists android_wear_capabilities without angular_lynx_watch, which the phone app finds the watch app by. Add <item>angular_lynx_watch</item> to it.',
    );
    // A list can name it as a string of another file.
    write({
      ...own,
      'res/values/wear.xml': wear('@string/capability'),
      'res/values/strings.xml':
        '<resources><string name="capability">angular_lynx_watch</string></resources>',
    });
    expect(read()?.hasCapabilities).toBe(true);
  });

  it("goes when the app's file does", () => {
    write({ ...LEAN, 'Search.kt': 'package com.example.cook' });
    generate();
    write(LEAN);
    androidGenerator.writePlugins(dir, resolve(), root);
    expect(files('main')).toEqual([
      'AndroidManifest.xml',
      'java/CookActivity.kt',
    ]);
  });

  it('has a version code Google Play has not had', () => {
    write(LEAN);
    const code = (buildNumber: number, own?: number) =>
      read({
        buildNumber,
        watchApp: { path: 'native/watch', android: { buildNumber: own } },
      })?.versionCode;
    expect(code(42)).toBe(1_000_000_042);
    expect(code(1_100_000_000)).toBe(2_100_000_000);
    expect(code(2_026_122_901, 7)).toBe(7);
    // Never cut to fit: that could give one it has had.
    expect(() => code(1_100_000_001)).toThrow(
      "buildNumber 1100000001 is too high to number the Wear OS app by. It gets 1000000000 more, and Google Play's limit is 2100000000. Set watchApp.android.buildNumber to a number of its own.",
    );
    expect(() => code(42, 42)).toThrow(
      "watchApp.android.buildNumber is 42, as the phone app's buildNumber is.",
    );
  });

  it('gets its own libraries', () => {
    write(LEAN);
    const android = (dependencies: unknown) => ({
      watchApp: {
        path: 'native/watch',
        android: { dependencies: dependencies as string[] },
      },
    });
    generate(
      android(['androidx.wear:wear-ongoing:1.1.0', 'com.example:lib:2.0']),
    );
    expect(text('watch/watch-app.properties')).toContain(
      'dependencies=androidx.wear:wear-ongoing:1.1.0 com.example:lib:2.0\n',
    );
    expect(() => read(android(['com.example:lib:2.+']))).toThrow(
      'watchApp: android.dependencies "com.example:lib:2.+" is not a Maven coordinate at one version',
    );
  });

  it('names the package the manifest reads .CookActivity in', () => {
    const packages = (...names: string[]) => {
      write({
        'AndroidManifest.xml': manifest({ activity: 'com.example.lib.Main' }),
        ...Object.fromEntries(
          names.map((name, index) => [`${index}.kt`, `package ${name}`]),
        ),
      });
      return read()?.namespace;
    };
    expect(packages('com.example.cook')).toBe('com.example.cook');
    expect(packages('com.example.cook.ui', 'com.example.cook')).toBe(
      'com.example.cook',
    );
    expect(packages('com.example.cook.ui', 'com.example.cook.data')).toBe(
      'com.example.cook',
    );
    expect(() => packages('com.example.cook', 'org.example')).toThrow(
      'The Kotlin in native/watch/android is in com.example.cook and org.example. Put it all in one package of two parts or more',
    );
    write({
      ...LEAN,
      'Search.kt': '// package com.example.cook\nclass Search',
    });
    expect(() => read()).toThrow(
      'native/watch/android/Search.kt has no package.',
    );
  });

  // Gradle builds it, and it stops as it opens.
  it('has the classes its manifest names', () => {
    const activity = (name: string, kotlin = LEAN['CookActivity.kt']) => {
      write({
        'AndroidManifest.xml': manifest({ activity: name }),
        'CookActivity.kt': kotlin,
        'ui/Clock.kt': 'package com.example.cook.ui\n\nclass Clock',
      });
      return () => read();
    };
    for (const name of [
      '.CookActivity',
      'CookActivity',
      '.ui.Clock',
      'com.example.lib.Main',
      '.CookActivity$Inner',
    ]) {
      expect(activity(name)).not.toThrow();
    }
    expect(activity('.CokActivity')).toThrow(
      'native/watch/android/AndroidManifest.xml names .CokActivity, which is com.example.cook.CokActivity, and no Kotlin in native/watch/android declares that. The watch app would stop as it opens.',
    );
    expect(activity('.Clock')).toThrow('which is com.example.cook.Clock');
  });

  it('is an error without a manifest or Kotlin', () => {
    write({
      'src/main/AndroidManifest.xml': manifest(),
      'A.kt': 'package a.b',
    });
    expect(() => read()).toThrow(
      "native/watch/android has no AndroidManifest.xml, which names the Wear OS app's activity. The folder holds what src/main does in an Android project: the manifest, the Kotlin and res.",
    );
    write({ 'AndroidManifest.xml': manifest() });
    expect(() => read()).toThrow(
      'native/watch/android has no Kotlin in it, which the Wear OS app is made of. To only talk to a watch app you build elsewhere, set watchApp to true.',
    );
  });

  it('is checked without an app to build', () => {
    const watchApp = { path: 'native/watch' };
    write(LEAN);
    expect(() => readWatchApp(watchApp, root)).not.toThrow();
    expect(() => readWatchApp(watchApp, root, 2_000_000_000)).toThrow(
      'buildNumber 2000000000 is too high',
    );
    write({ 'AndroidManifest.xml': manifest() });
    expect(() => readWatchApp(watchApp, root)).toThrow('has no Kotlin');
  });

  it('goes with an ejected project', () => {
    write(LEAN);
    const ejected = renderEjectedProject({
      platform: 'android',
      projectRoot: root,
      projectName: 'cook',
      app: { appId: 'com.example.app', watchApp: { path: 'native/watch' } },
      generatorVersion: '1.0.0',
    });
    expect(ejected.get('watch/src/main/java/CookActivity.kt')?.toString()).toBe(
      LEAN['CookActivity.kt'],
    );
    expect(ejected.get('settings.gradle.kts')?.toString()).toContain(
      'include(":watch")',
    );
  });

  it('says what of its manifest it gets from the phone app instead', () => {
    const warnings = (attributes: string, options?: NativeAppOptions) => {
      write({
        ...LEAN,
        'AndroidManifest.xml': `<!-- android:versionCode="1" -->${manifest({ root: attributes })}`,
      });
      return androidWatchAppWarnings(resolve(options), root);
    };
    expect(warnings('')).toEqual([]);
    expect(
      warnings(' android:versionCode="1000000042" android:versionName="1.4.0"'),
    ).toEqual([]);
    expect(
      warnings(' android:versionCode="7" android:versionName="2.0"'),
    ).toEqual([
      "native/watch/android/AndroidManifest.xml has the android:versionName 2.0, but the watch app gets 1.4.0: the phone app's version. Take android:versionName out of the file.",
      'native/watch/android/AndroidManifest.xml has the android:versionCode 7, but the watch app gets 1000000042: buildNumber with 1000000000 added, or watchApp.android.buildNumber. Take android:versionCode out of the file.',
    ]);
    expect(warnings('', { watchApp: true })).toEqual([]);
  });
});
