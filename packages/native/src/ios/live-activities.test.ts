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

import { TEMPLATES_DIR } from '../generate.ts';
import {
  type NativeAppOptions,
  resolveAppOptions,
  type WidgetOptions,
} from '../options.ts';
import {
  IOS_LIVE_ACTIVITY_SOURCES,
  liveActivityFiles,
} from './live-activities.ts';
import { iosGenerator } from './project.ts';

const WALK: WidgetOptions = { id: 'walk', name: 'Walk', sizes: ['small'] };
const DELIVERY = { kind: 'delivery', swift: 'live/delivery' };

const VALUES = 'struct DeliveryValues: Codable, Hashable {}\n';
const ACTIVITY =
  '@available(iOS 16.2, *)\nstruct DeliveryActivity: Widget {}\n';

describe('the iOS live activities', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-activities-'));
    dir = path.join(root, 'ios');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /**
   * Writes the app's own Swift for the kind `delivery`.
   */
  const swift = (files: Record<string, string>) => {
    for (const [name, source] of Object.entries(files)) {
      const file = path.join(root, 'live/delivery', name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
  };
  const resolve = (options: Partial<NativeAppOptions>) =>
    resolveAppOptions(
      { appId: 'com.example.notes', ...options },
      { projectName: 'my-app' },
    );
  const generate = (options: Partial<NativeAppOptions> = {}) => {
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
  /**
   * The files that belong to an extension, or don't, by the project's list.
   */
  const listOf = (id: string) =>
    new RegExp(
      `${id} /\\* PBXFileSystemSynchronizedBuildFileExceptionSet \\*/ = \\{[\\s\\S]*?membershipExceptions = \\(([\\s\\S]*?)\\);`,
    )
      .exec(read('App.xcodeproj/project.pbxproj'))![1]!
      .split(',')
      .map((file) => file.trim())
      .filter(Boolean);
  const EXTENSION = {
    leavesOut: 'F0583A2CD64E4917B9A1E06D',
    takesFromApp: '3E76B1F9C2084D5AA81C5D27',
  };
  const PROTECTED_LEAVES_OUT = '8E61F40B7C2D45A9D3950BF2';

  it('leave nothing of theirs in an app without any', () => {
    for (const options of [
      {},
      { widgets: [{ ...WALK, showWhenLocked: true }] },
    ]) {
      generate(options);
      const left = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.(swift|plist|pbxproj)$/.test(file))
        .filter(
          (file) =>
            /activity|activities/i.test(path.basename(file)) ||
            /ActivityKit|NSSupportsLiveActivities|PlainLiveActivity/.test(
              read(file),
            ),
        );
      expect(left).toEqual([]);
    }
  });

  it('leave out every file of the template that is about them', () => {
    const template = path.join(TEMPLATES_DIR, 'ios');
    const files = readdirSync(template, {
      recursive: true,
      encoding: 'utf8',
    }).filter((file) =>
      /(LiveActivity|LiveActivities)[^/]*\.swift$/.test(file),
    );
    expect(files.sort()).toEqual([...IOS_LIVE_ACTIVITY_SOURCES].sort());
  });

  it('come with their module, an extension, and what takes a tap', () => {
    generate({ liveActivities: [{ kind: 'timer' }] });
    for (const file of IOS_LIVE_ACTIVITY_SOURCES) {
      expect(exists(file), file).toBe(true);
    }
    expect(read('App/LynxViewController.swift')).toContain(
      'NSClassFromString("AngularLynxLiveActivitiesModule")',
    );
    expect(read('App/LiveActivitiesModule.swift')).toContain(
      '@objc(AngularLynxLiveActivitiesModule)',
    );
    expect(read('App/LynxViewController.swift')).toContain(
      'ShortcutCenter.shared.initialRoute',
    );
    expect(read('App/Info.plist')).toMatch(
      /<key>NSSupportsLiveActivities<\/key>\s*<true\/>/,
    );
    expect(read('WidgetKitExtension/WidgetKitExtensionBundle.swift')).toContain(
      [
        '  var body: some Widget {',
        '    if #available(iOS 16.2, *) {',
        '      PlainLiveActivity<TimerAttributes>()',
        '    }',
        '  }',
      ].join('\n'),
    );
  });

  it('need no App Group, nor any of the code of a widget', () => {
    generate({ liveActivities: [{ kind: 'timer' }] });
    const project = read('App.xcodeproj/project.pbxproj');
    expect(project).toContain('WidgetKitExtension.appex');
    expect(project).not.toContain('ProtectedWidgetKitExtension');
    expect(project).not.toContain('Config/WidgetKitExtension.entitlements');
    expect(exists('Config/App.entitlements')).toBe(false);
    expect(read('WidgetKitExtension/Info.plist')).not.toMatch(
      /AngularLynxWidgetGroup/,
    );
    expect(exists('App/WidgetsModule.swift')).toBe(false);
    expect(
      readdirSync(path.join(dir, 'WidgetKitExtension'))
        .filter((file) => file.endsWith('.swift'))
        .sort(),
    ).toEqual([
      'AppIconImage.swift',
      'LiveActivityDrawing.swift',
      'WidgetKitExtensionBundle.swift',
    ]);
    expect(listOf(EXTENSION.takesFromApp)).toEqual([
      'WidgetLink.swift',
      'AngularLynxLiveActivities.swift',
      'LiveActivityKind.swift',
      'LiveActivityState.swift',
    ]);
  });

  it("have an extension that isn't signed with the app's entitlements", () => {
    generate({ signInWithApple: true, liveActivities: [{ kind: 'timer' }] });
    // The extension's target reads this file too.
    expect(read('Config/App.xcconfig')).toContain(
      'CODE_SIGN_ENTITLEMENTS = Config/App.entitlements\n',
    );
    const configurations = read('App.xcodeproj/project.pbxproj')
      .split('isa = XCBuildConfiguration;')
      .filter((settings) => settings.includes('.WidgetKitExtension"'));
    expect(configurations).toHaveLength(2);
    for (const settings of configurations) {
      expect(settings).toContain('CODE_SIGN_ENTITLEMENTS = "";');
    }
  });

  it('are apart from the widgets a locked phone hides', () => {
    swift({
      'DeliveryActivity.swift': ACTIVITY,
      'DeliveryValues.swift': VALUES,
    });
    generate({ widgets: [WALK], liveActivities: [DELIVERY] });
    expect(listOf(EXTENSION.leavesOut)).toEqual([
      'Info.plist',
      'ProtectedWidgetKitExtensionBundle.swift',
      'WidgetDrawing.swift',
      'WidgetImages.swift',
      'WidgetProvider.swift',
    ]);
    expect(listOf(PROTECTED_LEAVES_OUT)).toEqual([
      'Info.plist',
      'WidgetKitExtensionBundle.swift',
      'LiveActivityDrawing.swift',
      'LiveActivities/delivery/DeliveryActivity.swift',
    ]);
    expect(
      read('WidgetKitExtension/ProtectedWidgetKitExtensionBundle.swift'),
    ).not.toContain('DeliveryActivity');
    expect(exists('Config/WidgetKitExtension.entitlements')).toBe(false);
  });

  it('share the extension of the widgets a locked phone shows', () => {
    generate({
      widgets: [{ ...WALK, showWhenLocked: true }],
      liveActivities: [{ kind: 'timer' }],
    });
    expect(listOf(EXTENSION.leavesOut)).toEqual(['Info.plist']);
    expect(listOf(EXTENSION.takesFromApp)).toEqual([
      'WidgetLink.swift',
      'WidgetContent.swift',
      'WidgetStore.swift',
      'AngularLynxLiveActivities.swift',
      'LiveActivityKind.swift',
      'LiveActivityState.swift',
    ]);
    expect(read('WidgetKitExtension/WidgetKitExtensionBundle.swift')).toMatch(
      /Widget_walk\(\)\n {4}if #available\(iOS 16\.2, \*\) \{\n {6}PlainLiveActivity/,
    );
    expect(read('Config/WidgetKitExtension.entitlements')).toContain(
      'group.com.example.notes',
    );
  });

  it("each have a type, which the app's own Swift draws", () => {
    swift({
      'DeliveryActivity.swift': ACTIVITY,
      'DeliveryValues.swift': VALUES,
      'views/Lock Screen+Map.swift': 'struct Map {}\n',
      '.DS_Store': 'Finder',
    });
    generate({ liveActivities: [{ kind: 'order-status' }, DELIVERY] });
    const kinds = read('App/AngularLynxLiveActivities.swift');
    expect(kinds).toContain(
      '  [OrderStatusAttributes.self, DeliveryAttributes.self]',
    );
    expect(kinds).toContain(
      [
        'struct OrderStatusAttributes: LiveActivityKind {',
        '  typealias Values = NoLiveActivityValues',
        '  typealias ContentState = LiveActivityState<NoLiveActivityValues>',
        '',
        '  static let kind = "order-status"',
      ].join('\n'),
    );
    expect(kinds).toContain('  typealias Values = DeliveryValues');
    expect(read('WidgetKitExtension/WidgetKitExtensionBundle.swift')).toContain(
      '      PlainLiveActivity<OrderStatusAttributes>()\n      DeliveryActivity()\n',
    );
    // The values are the one file of its own that the app is built from too.
    expect(read('App/LiveActivities/DeliveryValues.swift')).toBe(VALUES);
    expect(listOf(EXTENSION.takesFromApp)).toContain(
      'LiveActivities/DeliveryValues.swift',
    );
    const folder = 'WidgetKitExtension/LiveActivities/delivery';
    expect(read(`${folder}/DeliveryActivity.swift`)).toBe(ACTIVITY);
    expect(exists(`${folder}/views/Lock Screen+Map.swift`)).toBe(true);
    expect(exists(`${folder}/DeliveryValues.swift`)).toBe(false);
    expect(exists(`${folder}/.DS_Store`)).toBe(false);
  });

  it('name a file with a space as Xcode does', () => {
    swift({
      'DeliveryActivity.swift': ACTIVITY,
      'Lock Screen.swift': 'struct Map {}\n',
    });
    generate({ widgets: [WALK], liveActivities: [DELIVERY] });
    expect(listOf(PROTECTED_LEAVES_OUT)).toContain(
      '"LiveActivities/delivery/Lock Screen.swift"',
    );
    expect(read('App/AngularLynxLiveActivities.swift')).toContain(
      '  typealias Values = NoLiveActivityValues',
    );
  });

  it('drop the Swift the app has deleted', () => {
    swift({ 'DeliveryActivity.swift': ACTIVITY, 'Map.swift': 'struct Map {}' });
    generate({ liveActivities: [DELIVERY] });
    rmSync(path.join(root, 'live/delivery/Map.swift'));
    iosGenerator.writePlugins(
      dir,
      resolve({ liveActivities: [DELIVERY] }),
      root,
    );
    expect(
      readdirSync(path.join(dir, 'WidgetKitExtension/LiveActivities/delivery')),
    ).toEqual(['DeliveryActivity.swift']);
  });

  it.each<[string, Record<string, string>, string]>([
    ['no folder', {}, 'live/delivery, which is not a folder.'],
    [
      'nothing that draws it',
      { 'Delivery.swift': '// struct DeliveryActivity: Widget {}\n' },
      'live/delivery has no DeliveryActivity, which draws the live activity "delivery".',
    ],
    [
      'its values in another file',
      { 'DeliveryActivity.swift': `${ACTIVITY}${VALUES}` },
      'live/delivery/DeliveryActivity.swift declares DeliveryValues. Give it a file of its own, DeliveryValues.swift',
    ],
    [
      'no values in the file for them',
      {
        'DeliveryActivity.swift': ACTIVITY,
        'DeliveryValues.swift': 'struct Values {}\n',
      },
      "live/delivery/DeliveryValues.swift doesn't declare DeliveryValues.",
    ],
  ])('say what is missing: %s', (_, files, message) => {
    swift(files);
    expect(() =>
      liveActivityFiles(resolve({ liveActivities: [DELIVERY] }), root),
    ).toThrow(message);
  });
});
