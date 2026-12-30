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
import { type NativeAppOptions, resolveAppOptions } from '../options.ts';
import {
  ANDROID_LIVE_ACTIVITY_MARKED,
  ANDROID_LIVE_ACTIVITY_SOURCES,
} from './live-activities.ts';
import { ANDROID_IN_FRONT_SOURCE, androidGenerator } from './project.ts';
import {
  ANDROID_ROUTE_TAP_MARKED,
  ANDROID_ROUTE_TAP_SOURCE,
} from './route-taps.ts';

const SHELL = 'app/src/main/java/dev/angularlynx/shell';
const MANIFEST = 'app/src/main/AndroidManifest.xml';
const PERMISSION = 'android.permission.POST_PROMOTED_NOTIFICATIONS';

const ACTIVITIES: Partial<NativeAppOptions> = {
  liveActivities: [{ kind: 'timer' }],
  permissions: { notifications: 'Shows how long your timer has left' },
};

describe('the Android live activities', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-activities-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const generate = (options: Partial<NativeAppOptions> = {}) => {
    rmSync(dir, { recursive: true, force: true });
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    const app = resolveAppOptions(options, { projectName: 'my-app' });
    androidGenerator.configure(dir, app, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
  const exists = (file: string) => existsSync(path.join(dir, file));

  it('add nothing to an app without any', () => {
    generate({ permissions: ACTIVITIES.permissions });
    for (const file of [
      ...ANDROID_LIVE_ACTIVITY_SOURCES,
      ANDROID_ROUTE_TAP_SOURCE,
      ANDROID_IN_FRONT_SOURCE,
    ]) {
      expect(exists(file), file).toBe(false);
    }
    expect(read(ANDROID_LIVE_ACTIVITY_MARKED)).not.toMatch(
      /LiveActivity|LiveActivities|live-activities/,
    );
    expect(read(MANIFEST)).not.toContain(PERMISSION);
    expect(read(MANIFEST)).not.toContain('LiveActivityReceiver');
  });

  it('come with their code, a receiver only the app can reach, and the permission', () => {
    generate(ACTIVITIES);
    for (const file of [
      ...ANDROID_LIVE_ACTIVITY_SOURCES,
      ANDROID_ROUTE_TAP_SOURCE,
      ANDROID_IN_FRONT_SOURCE,
    ]) {
      expect(exists(file), file).toBe(true);
    }
    expect(read(ANDROID_LIVE_ACTIVITY_MARKED)).toContain(
      'registerModule(LiveActivitiesModule.NAME',
    );
    expect(read(MANIFEST)).toContain(
      `<uses-permission android:name="${PERMISSION}" />`,
    );
    expect(read(MANIFEST)).toMatch(
      /<receiver\s+android:name="\.LiveActivityReceiver"\s+android:exported="false" \/>/,
    );
  });

  it('have the code that hears a tap, and none of the widgets', () => {
    generate(ACTIVITIES);
    for (const file of ANDROID_ROUTE_TAP_MARKED) {
      expect(read(file), file).toContain('angular-lynx:route-taps');
    }
    expect(exists(`${SHELL}/WidgetsModule.kt`)).toBe(false);
    generate({ widgets: [{ id: 'walk', name: 'Walk', sizes: ['small'] }] });
    expect(exists(ANDROID_ROUTE_TAP_SOURCE)).toBe(true);
    expect(exists(ANDROID_LIVE_ACTIVITY_SOURCES[0]!)).toBe(false);
  });

  it('leave what tells whether the app is on the screen to LynxHealth', () => {
    generate({
      permissions: { health: { reason: 'Shows your sleep', data: ['sleep'] } },
    });
    expect(exists(ANDROID_IN_FRONT_SOURCE)).toBe(true);
    expect(exists(ANDROID_LIVE_ACTIVITY_SOURCES[0]!)).toBe(false);
  });

  it('are each in the channel angular.json gives, or else the first', () => {
    generate({
      ...ACTIVITIES,
      liveActivities: [
        { kind: 'timer' },
        { kind: 'order-status', channel: 'orders' },
      ],
      notifications: {
        channels: [
          { id: 'general', name: 'General', importance: 'default' },
          { id: 'orders', name: 'Orders', importance: 'high' },
        ],
      },
    });
    expect(read(`${SHELL}/AngularLynxLiveActivities.kt`)).toContain(
      [
        '    val channels: Map<String, String> = mapOf(',
        '        "timer" to "general",',
        '        "order-status" to "orders",',
        '    )',
      ].join('\n'),
    );
  });

  it('can be changed by a background refresh, which has no screen', () => {
    generate({ ...ACTIVITIES, backgroundRefresh: true });
    // Its list goes by names, so nothing else notices a wrong one.
    const [, name, module] = /"(\w*LiveActivities)" to "(\w+)"/.exec(
      read(`${SHELL}/BackgroundRefreshModule.kt`),
    )!;
    const source = read(`${SHELL}/${module}.kt`);
    expect(source).toContain(`class ${module}(`);
    expect(source).toContain(`const val NAME = "${name}"`);
  });

  it('are prominent only if Android promotes one as the shell shows it', () => {
    generate(ACTIVITIES);
    const source = read(`${SHELL}/LiveActivityNotifications.kt`);
    // Android promotes one only with a yes for the app, a yes for the
    // notification and a channel that isn't minimized. The shell's unit tests
    // have no Android to ask, so this checks that it's asked, and about what
    // show() posts.
    expect(source).toMatch(
      /manager\.canPostPromotedNotifications\(\) && isPromotable &&\s+AngularLynxLiveActivities\.channels\.keys\.any \{ importance\(it\) > NotificationManagerCompat\.IMPORTANCE_MIN \}/,
    );
    expect(source).toMatch(
      /NotificationCompat\.hasPromotableCharacteristics\(draw\(.*\)\.goesOn\(\)\.build\(\)\)/,
    );
    expect(source).toMatch(
      /fun show\(.*\) = post\(activity, timeout\) \{\s*goesOn\(\)/,
    );
    expect(source).toMatch(/\bdraw\(activity, channel\)/);
  });

  it("have a list that says the same as the template's, for a project with none", () => {
    generate(ACTIVITIES);
    const file = `${SHELL}/AngularLynxLiveActivities.kt`;
    const template = readFileSync(
      path.join(TEMPLATES_DIR, 'android', file),
      'utf8',
    );
    expect(read(file).split('= mapOf(')[0]).toBe(
      template.split('= emptyMap()')[0],
    );
  });

  it('leave out every file of the template that is about them', () => {
    const folder = path.join(TEMPLATES_DIR, 'android', SHELL);
    expect(
      readdirSync(folder)
        .filter((file) => /LiveActivity|LiveActivities/.test(file))
        .map((file) => `${SHELL}/${file}`)
        .sort(),
    ).toEqual([...ANDROID_LIVE_ACTIVITY_SOURCES].sort());
  });
});
