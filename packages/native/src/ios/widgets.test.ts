import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';
import {
  type NativeAppOptions,
  resolveAppOptions,
  WIDGET_SCHEME,
  type WidgetOptions,
} from '../options.ts';
import { appExtensionTarget } from './app-extensions.ts';
import { iosGenerator, shareExtension } from './project.ts';
import { IOS_ROUTE_TAP_MARKED, IOS_ROUTE_TAP_SOURCE } from './route-taps.ts';
import { IOS_WIDGET_SOURCES, widgetExtensions } from './widgets.ts';
import { withTargets } from './xcode-targets.ts';

const OPEN: WidgetOptions = {
  id: 'my-Walk',
  name: 'The "daily" walk',
  description: 'How far you walked',
  sizes: ['small', 'large'],
  showWhenLocked: true,
};
const PROTECTED: WidgetOptions = {
  id: 'meeting',
  name: 'Next meeting',
  sizes: ['medium'],
};

const PROJECT = 'App.xcodeproj/project.pbxproj';
const GROUP = [
  '\t<key>com.apple.security.application-groups</key>',
  '\t<array>',
  '\t\t<string>group.com.example.Notes</string>',
  '\t</array>',
].join('\n');

describe('the iOS widgets', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-widgets-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const resolve = (options: Partial<NativeAppOptions>) =>
    resolveAppOptions(
      { appId: 'com.example.Notes', ...options },
      { projectName: 'my-app' },
    );
  const generate = (options: Partial<NativeAppOptions> = {}) => {
    cpSync(path.join(TEMPLATES_DIR, 'ios'), dir, { recursive: true });
    const app = resolve(options);
    iosGenerator.configure(dir, app, dir);
    iosGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  const exists = (file: string) => existsSync(path.join(dir, file));

  it('leave nothing of theirs in an app without any', () => {
    generate();
    const left = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
      (file) =>
        /widget/i.test(file) ||
        (/\.(swift|plist|pbxproj|entitlements)$/.test(file) &&
          !path.basename(file).startsWith('.') &&
          /WidgetKit|WidgetLink|initialRoute|LynxWidgetGroup|angular-lynx:route-taps/.test(
            read(file).replace(/^\s*\/\/.*$/gm, (line) =>
              line.includes('angular-lynx:') ? line : '',
            ),
          )),
    );
    expect(left).toEqual([]);
    expect(exists('Config/App.entitlements')).toBe(false);
  });

  it('come with the code that saves them and hears a tap', () => {
    generate({ widgets: [OPEN] });
    for (const file of IOS_WIDGET_SOURCES)
      expect(exists(file), file).toBe(true);
    expect(exists(`App/${IOS_ROUTE_TAP_SOURCE}`)).toBe(true);
    for (const file of IOS_ROUTE_TAP_MARKED) {
      expect(read(file)).toMatch(/initialRoute/);
    }
    // LynxViewController registers the module by the name it gives itself.
    expect(read('App/LynxViewController.swift')).toContain(
      'NSClassFromString("AngularLynxWidgetsModule")',
    );
    expect(read('App/WidgetsModule.swift')).toContain(
      '@objc(AngularLynxWidgetsModule)',
    );
  });

  it('keep the saved content where the app and the extension both read it', () => {
    generate({ widgets: [OPEN, PROTECTED] });
    const group =
      /<key>AngularLynxWidgetGroup<\/key>\s*<string>group\.com\.example\.Notes<\/string>/;
    expect(read('App/Info.plist')).toMatch(group);
    expect(read('WidgetKitExtension/Info.plist')).toMatch(group);
    expect(read('App/Info.plist')).toMatch(
      /<key>AngularLynxWidgets<\/key>\s*<array>\s*<string>my-Walk<\/string>\s*<string>meeting<\/string>\s*<\/array>/,
    );
    for (const file of [
      'App',
      'WidgetKitExtension',
      'ProtectedWidgetKitExtension',
    ]) {
      expect(read(`Config/${file}.entitlements`)).toContain(GROUP);
    }
    // A tap's link isn't one other apps can open.
    expect(read('App/Info.plist')).not.toContain(WIDGET_SCHEME);
    expect(read(`App/${IOS_ROUTE_TAP_SOURCE}`)).toContain(
      `static let scheme = "${WIDGET_SCHEME}"`,
    );
  });

  it('share the App Group with the Share Extension', () => {
    generate({ widgets: [OPEN], shareTarget: { mimeTypes: ['text/plain'] } });
    expect(
      read('Config/App.entitlements').match(/group\.com\.example\.Notes/g),
    ).toHaveLength(1);
    const project = read(PROJECT);
    expect(project).toContain('path = ShareExtension.appex;');
    expect(project).toContain('path = WidgetKitExtension.appex;');
    // One phase embeds both.
    expect(
      project.match(/name = "Embed Foundation Extensions";/g),
    ).toHaveLength(1);
  });

  it('are hidden on a locked phone by an extension of their own', () => {
    const hides = (name: string) =>
      read(`Config/${name}.entitlements`).includes(
        '<key>com.apple.developer.default-data-protection</key>\n\t<string>NSFileProtectionComplete</string>',
      );
    generate({ widgets: [OPEN, PROTECTED] });
    expect(hides('WidgetKitExtension')).toBe(false);
    expect(hides('ProtectedWidgetKitExtension')).toBe(true);
    const bundle = (name: string) =>
      read(`WidgetKitExtension/${name}Bundle.swift`);
    expect(bundle('WidgetKitExtension')).toContain('    Widget_my_Walk()\n');
    expect(bundle('WidgetKitExtension')).not.toContain('meeting');
    expect(bundle('ProtectedWidgetKitExtension')).toContain(
      '    Widget_meeting()\n',
    );
    expect(bundle('ProtectedWidgetKitExtension')).not.toContain('Walk');
  });

  it('get only the extensions they need', () => {
    generate({ widgets: [PROTECTED] });
    expect(read(PROJECT)).toContain(
      'PRODUCT_BUNDLE_IDENTIFIER = "com.example.Notes.ProtectedWidgetKitExtension";',
    );
    expect(read(PROJECT)).not.toMatch(/\bWidgetKitExtension\.appex/);
    expect(exists('Config/WidgetKitExtension.entitlements')).toBe(false);
    rmSync(dir, { recursive: true });
    generate({ widgets: [OPEN] });
    expect(read(PROJECT)).not.toContain('ProtectedWidgetKitExtension');
  });

  it('are declared to WidgetKit in Swift', () => {
    generate({ widgets: [OPEN, PROTECTED] });
    expect(read('WidgetKitExtension/WidgetKitExtensionBundle.swift')).toContain(
      [
        'struct Widget_my_Walk: Widget {',
        '  var body: some WidgetConfiguration {',
        '    appWidget(',
        '      id: "my-Walk",',
        String.raw`      name: "The \"daily\" walk",`,
        '      description: "How far you walked",',
        '      families: [.systemSmall, .systemLarge])',
      ].join('\n'),
    );
    expect(
      read('WidgetKitExtension/ProtectedWidgetKitExtensionBundle.swift'),
    ).toContain('      description: "",\n      families: [.systemMedium])');
  });

  it("have the app's icon to show before the app fills them", () => {
    generate({ widgets: [OPEN] });
    expect(
      readFileSync(path.join(dir, 'WidgetKitExtension/AppIcon.png')),
    ).toEqual(
      readFileSync(
        path.join(dir, 'App/Assets.xcassets/AppIcon.appiconset/AppIcon.png'),
      ),
    );
  });

  it('are built from one folder, and each extension from its own list', () => {
    const template = readFileSync(
      path.join(TEMPLATES_DIR, 'ios', PROJECT),
      'utf8',
    );
    const app = resolve({
      widgets: [OPEN, PROTECTED],
      shareTarget: { mimeTypes: ['text/plain'] },
    });
    const project = withTargets(
      template,
      [shareExtension(app), ...widgetExtensions(app, dir)].map(
        appExtensionTarget,
      ),
    );
    expect(project.match(/^\t\t\tpath = WidgetKitExtension;$/gm)).toHaveLength(
      1,
    );
    const leftOut = (target: string) =>
      [
        ...project.matchAll(
          /membershipExceptions = \(\n([^)]*)\);\n\t\t\ttarget = [0-9A-F]{24} \/\* (\w+) \*\//g,
        ),
      ]
        .filter(([, , name]) => name === target)
        .map(([, files]) => files!.match(/[\w.]+(?=,)/g));
    expect(leftOut('WidgetKitExtension')).toEqual([
      ['Info.plist', 'ProtectedWidgetKitExtensionBundle.swift'],
      [IOS_ROUTE_TAP_SOURCE, 'WidgetContent.swift', 'WidgetStore.swift'],
    ]);
    expect(leftOut('ProtectedWidgetKitExtension')).toEqual([
      ['Info.plist', 'WidgetKitExtensionBundle.swift'],
      [IOS_ROUTE_TAP_SOURCE, 'WidgetContent.swift', 'WidgetStore.swift'],
    ]);
    expect(leftOut('ShareExtension')).toEqual([['Info.plist']]);

    // Each object is defined once, and every one that's named is there.
    const defined = [...project.matchAll(/^\t\t([0-9A-F]{24}) .*= \{/gm)].map(
      ([, id]) => id,
    );
    expect(new Set(defined).size).toBe(defined.length);
    const named = new Set(project.match(/\b[0-9A-F]{24}\b/g));
    expect([...named].filter((id) => !defined.includes(id))).toEqual([]);
    expect(project.split('{').length).toBe(project.split('}').length);
    expect(project.split('(').length).toBe(project.split(')').length);
  });
});
