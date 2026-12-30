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
import { resolveAppOptions, type WidgetOptions } from '../options.ts';
import { androidGenerator } from './project.ts';
import {
  ANDROID_ROUTE_TAP_MARKED,
  ANDROID_ROUTE_TAP_SOURCE,
} from './route-taps.ts';
import {
  ANDROID_WIDGET_MARKED,
  ANDROID_WIDGET_SOURCES,
  widgetInfoXml,
} from './widgets.ts';

const WALK: WidgetOptions = {
  id: 'my-Walk',
  name: "Today's walk",
  description: 'How far you walked',
  sizes: ['small', 'medium'],
};

const SHELL = 'app/src/main/java/dev/angularlynx/shell';
const RESOURCES = 'app/src/main/res';

describe('the Android widgets', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-widgets-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const generate = (widgets?: readonly WidgetOptions[]) => {
    cpSync(path.join(TEMPLATES_DIR, 'android'), dir, { recursive: true });
    const app = resolveAppOptions(
      { ...(widgets && { widgets }) },
      { projectName: 'my-app' },
    );
    androidGenerator.configure(dir, app, dir);
    androidGenerator.leaveOut(
      dir,
      { canvas: true, webgl: true, secureRandom: true, webSocket: true },
      app,
    );
  };
  const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');

  /**
   * Every file of the project with something about widgets in it.
   */
  const mentions = () =>
    readdirSync(path.join(dir, 'app/src/main'), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(dir, path.join(entry.parentPath, entry.name)),
      )
      .filter(
        (file) =>
          /widget/i.test(file) ||
          (/\.(kt|xml)$/.test(file) &&
            /angular_lynx_(app_)?widget|\bWidgets?(Module|Provider)?\b/.test(
              read(file)
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/<!--[\s\S]*?-->/g, '')
                .replace(/\/\/.*$/gm, ''),
            )),
      )
      .sort();

  it('are the only thing of theirs an app without any has: nothing', () => {
    generate();
    // The background refresh looks the module up by its name, and finds none.
    expect(mentions()).toEqual([]);
    expect(read(ANDROID_WIDGET_MARKED)).not.toContain('angular-lynx:widgets');
    // Nor the code for a tap on one.
    expect(existsSync(path.join(dir, ANDROID_ROUTE_TAP_SOURCE))).toBe(false);
    for (const file of ANDROID_ROUTE_TAP_MARKED) {
      expect(read(file)).not.toMatch(/route-taps|RouteTap/);
    }
    const manifest = read('app/src/main/AndroidManifest.xml');
    expect(manifest).not.toContain('<receiver');
  });

  it('stay whole in an app with one, and so does the code that hears a tap', () => {
    generate([WALK]);
    for (const file of ANDROID_WIDGET_SOURCES) {
      expect(existsSync(path.join(dir, file)), file).toBe(true);
    }
    expect(read(`${SHELL}/MainActivity.kt`)).toContain(
      'registerModule(WidgetsModule.NAME',
    );
    expect(read(`${SHELL}/ShortcutsModule.kt`)).toContain('fun open(route');
  });

  it('leave out every file of the template that is about them', () => {
    // One more layout would otherwise stay in every app.
    const template = path.join(TEMPLATES_DIR, 'android');
    const files = readdirSync(path.join(template, 'app/src/main'), {
      recursive: true,
      encoding: 'utf8',
    })
      .map((file) => path.join('app/src/main', file))
      .filter((file) => /widget[^/]*\.(kt|xml)$/i.test(file));
    expect(files.sort()).toEqual([...ANDROID_WIDGET_SOURCES].sort());
  });

  it('each have a receiver only Android calls', () => {
    generate([WALK, { id: 'weather', name: 'Weather', sizes: ['large'] }]);
    const manifest = read('app/src/main/AndroidManifest.xml');
    expect(manifest.match(/<receiver/g)).toHaveLength(2);
    expect(manifest).toContain(
      [
        '        <receiver',
        '            android:name=".Widget_my_Walk"',
        '            android:exported="false"',
        '            android:label="@string/angular_lynx_app_widget_my_walk_name">',
        '            <intent-filter>',
        '                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />',
        '            </intent-filter>',
        '            <meta-data',
        '                android:name="android.appwidget.provider"',
        '                android:resource="@xml/angular_lynx_app_widget_my_walk" />',
        '        </receiver>',
      ].join('\n'),
    );
  });

  it("take a route in one place, for MainActivity's tap of the app's own", () => {
    generate([WALK]);
    // private-start.test.ts checks that MainActivity asks only about those. The
    // JVM's tests have no intents to try this with.
    expect(read(`${SHELL}/WidgetsModule.kt`)).toContain('RouteTap.put(intent');
    const tap = read(ANDROID_ROUTE_TAP_SOURCE);
    expect(tap.match(/getStringExtra\(/g)).toHaveLength(1);
    expect(tap).toContain(
      'intent.getStringExtra(EXTRA_ROUTE)?.takeIf(::isRoute)',
    );
    expect(read(`${SHELL}/MainActivity.kt`)).not.toContain(
      'angularLynxWidgetRoute',
    );
  });

  it('build the intent of a tap from the parts it is told apart by', () => {
    generate([WALK]);
    const module = read(`${SHELL}/WidgetsModule.kt`);
    expect(module).toContain(
      'if (parts.isPrivate) PrivateStart.intent(context) else Intent(context, MainActivity::class.java)',
    );
    expect(module).toContain('parts.action?.let { intent.setAction(it) }');
    expect(module).toContain('parts.category?.let { intent.addCategory(it) }');
    expect(module).toContain(
      'parts.data?.let { (scheme, rest) -> intent.setData(Uri.fromParts(scheme, rest, null)) }',
    );
  });

  it('are listed in Kotlin, with a class for each', () => {
    generate([
      WALK,
      {
        id: 'weather',
        name: 'Weather',
        sizes: ['large'],
        showWhenLocked: true,
      },
    ]);
    const kotlin = read(`${SHELL}/AngularLynxWidgets.kt`);
    expect(kotlin).toContain(
      [
        '    val all: List<WidgetInfo> = listOf(',
        '        WidgetInfo(',
        '            id = "my-Walk",',
        '            sizes = listOf("small", "medium"),',
        '            showWhenLocked = false,',
        '            provider = Widget_my_Walk::class.java,',
        '            placeholder = R.layout.angular_lynx_app_widget_my_walk,',
        '        ),',
        '        WidgetInfo(',
        '            id = "weather",',
        '            sizes = listOf("large"),',
        '            showWhenLocked = true,',
      ].join('\n'),
    );
    expect(kotlin).toContain(
      'internal class Widget_my_Walk : WidgetProvider("my-Walk")\n',
    );
  });

  it('stay out of the lock screen where Android asks, unless they show there', () => {
    generate([
      WALK,
      {
        id: 'weather',
        name: 'Weather',
        sizes: ['large'],
        showWhenLocked: true,
      },
    ]);
    const category = (file: string) =>
      /widgetCategory="([^"]*)"/.exec(read(`${RESOURCES}/${file}`))?.[1];
    expect(category('xml/angular_lynx_app_widget_my_walk.xml')).toBe(
      'home_screen',
    );
    expect(category('xml-v36/angular_lynx_app_widget_my_walk.xml')).toBe(
      'home_screen|not_keyguard',
    );
    expect(category('xml/angular_lynx_app_widget_weather.xml')).toBe(
      'home_screen',
    );
    expect(
      existsSync(
        path.join(
          dir,
          RESOURCES,
          'xml-v36/angular_lynx_app_widget_weather.xml',
        ),
      ),
    ).toBe(false);
  });

  it('show their name until the app fills them', () => {
    generate([WALK, { id: 'weather', name: 'Weather', sizes: ['large'] }]);
    const placeholder = read(
      `${RESOURCES}/layout/angular_lynx_app_widget_my_walk.xml`,
    );
    expect(placeholder).toContain(
      'android:text="@string/angular_lynx_app_widget_my_walk_name"',
    );
    expect(placeholder).toContain('android:src="@mipmap/ic_launcher"');
    const strings = read(`${RESOURCES}/values/angular_lynx_app_widgets.xml`);
    expect(strings).toContain(
      `<string name="angular_lynx_app_widget_my_walk_name" formatted="false">Today\\'s walk</string>`,
    );
    expect(strings).toContain('How far you walked');
    expect(strings).not.toContain('weather_description');
  });

  describe('stretch between the sizes they have', () => {
    const info = (...sizes: WidgetOptions['sizes']) => {
      const xml = widgetInfoXml(
        { ...WALK, sizes, showWhenLocked: false },
        'home_screen',
      );
      const value = (name: string) =>
        new RegExp(`android:${name}="([^"]*)"`).exec(xml)?.[1];
      return [
        `${value('targetCellWidth')}x${value('targetCellHeight')}`,
        `${value('minWidth')} ${value('minHeight')}`,
        `${value('minResizeWidth')} ${value('minResizeHeight')}`,
        value('resizeMode'),
      ];
    };

    it('starts at the first', () => {
      expect(info('medium', 'small')).toEqual([
        '4x2',
        '250dp 110dp',
        '110dp 110dp',
        'horizontal',
      ]);
      expect(info('large', 'medium')).toEqual([
        '4x4',
        '250dp 250dp',
        '250dp 110dp',
        'vertical',
      ]);
      expect(info('small', 'large')).toEqual([
        '2x2',
        '110dp 110dp',
        '110dp 110dp',
        'horizontal|vertical',
      ]);
    });

    it('stays as it is with one', () => {
      expect(info('small').at(-1)).toBe('none');
    });
  });
});
