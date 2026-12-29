import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { removeMarkedLines, removeTemplateFiles } from '../features.ts';
import {
  type ResolvedApp,
  type ResolvedWidget,
  type WidgetSize,
  shortcutIdentifier,
} from '../options.ts';
import { stringResource } from './string-resource.ts';

const SHELL_SOURCES = 'app/src/main/java/dev/angularlynx/shell';
const RESOURCES = 'app/src/main/res';

/** The list of the app's widgets the generator writes, empty in the template. */
const WIDGETS_KOTLIN = `${SHELL_SOURCES}/AngularLynxWidgets.kt`;

/**
 * The code and resources behind `LynxWidgets`, which only an app with
 * `widgets` keeps. The resources all start with `angular_lynx_widget`, and
 * those written for each widget with `angular_lynx_app_widget`.
 */
export const ANDROID_WIDGET_SOURCES: readonly string[] = [
  ...['WidgetsModule', 'WidgetContent', 'WidgetDrawing', 'WidgetBitmaps'].map(
    (name) => `${SHELL_SOURCES}/${name}.kt`,
  ),
  `${SHELL_SOURCES}/WidgetStore.kt`,
  WIDGETS_KOTLIN,
  ...[
    '',
    '_background',
    '_column',
    '_column_rest',
    '_decoration',
    '_image',
    ...['column', 'row'].flatMap((parent) =>
      ['', '_wide', '_tall', '_wide_tall'].map(
        (fills) => `_in_${parent}${fills}`,
      ),
    ),
    '_padded',
    '_progress',
    '_row',
    '_row_rest',
    '_space',
    '_text_start',
    '_text_center',
    '_text_end',
    '_themed',
  ].map((name) => `${RESOURCES}/layout/angular_lynx_widget${name}.xml`),
  `${RESOURCES}/layout-night/angular_lynx_widget_themed.xml`,
  ...['_background', '_bar', '_progress'].map(
    (name) => `${RESOURCES}/drawable/angular_lynx_widget${name}.xml`,
  ),
  ...['values', 'values-night', 'values-v31', 'values-night-v31'].map(
    (folder) => `${RESOURCES}/${folder}/angular_lynx_widget.xml`,
  ),
];

/**
 * The files whose lines between `// angular-lynx:widgets` markers register the
 * module and take a widget's route to the router.
 */
export const ANDROID_WIDGET_MARKED: readonly string[] = [
  `${SHELL_SOURCES}/MainActivity.kt`,
  `${SHELL_SOURCES}/ShortcutsModule.kt`,
];

/** Takes the widgets' code out of an app without any. */
export const leaveOutWidgets = (dir: string): void => {
  removeTemplateFiles(dir, ANDROID_WIDGET_SOURCES);
  for (const file of ANDROID_WIDGET_MARKED) {
    removeMarkedLines(path.join(dir, file), 'widgets');
  }
};

/**
 * What a widget's resources are named, which take no capitals.
 */
const resourceName = (id: string): string =>
  `angular_lynx_app_widget_${shortcutIdentifier(id).toLowerCase()}`;

/**
 * The receiver of a widget: Android knows the widget by the name of its class.
 */
const className = (id: string): string => `Widget_${shortcutIdentifier(id)}`;

/** A size in dp, for the cells Android's table of sizes gives. */
const CELLS = { 2: 110, 4: 250 } as const;

const SIZES: Readonly<
  Record<WidgetSize, { readonly across: 2 | 4; readonly down: 2 | 4 }>
> = {
  small: { across: 2, down: 2 },
  medium: { across: 4, down: 2 },
  large: { across: 4, down: 4 },
};

const lines = (...text: (string | false)[]): string =>
  [...text.filter((line) => line !== false), ''].join('\n');

const XML = '<?xml version="1.0" encoding="utf-8"?>';
const ANDROID = 'xmlns:android="http://schemas.android.com/apk/res/android"';

/**
 * What Android's list of widgets says of one, and how far the person can
 * stretch it: from its smallest size to its largest.
 */
export const widgetInfoXml = (
  widget: ResolvedWidget,
  category: string,
): string => {
  const across = widget.sizes.map((size) => SIZES[size].across);
  const down = widget.sizes.map((size) => SIZES[size].down);
  const first = SIZES[widget.sizes[0]!];
  const span = (cells: readonly (2 | 4)[]) => ({
    least: CELLS[Math.min(...cells) as 2 | 4],
    stretches: new Set(cells).size > 1,
  });
  const width = span(across);
  const height = span(down);
  const resize = [
    width.stretches && 'horizontal',
    height.stretches && 'vertical',
  ].filter(Boolean);
  const name = resourceName(widget.id);
  return lines(
    XML,
    "<!-- Written from angular.json's widgets. -->",
    `<appwidget-provider ${ANDROID}`,
    widget.description !== undefined &&
      `    android:description="@string/${name}_description"`,
    `    android:initialLayout="@layout/${name}"`,
    `    android:minHeight="${CELLS[first.down]}dp"`,
    `    android:minResizeHeight="${height.least}dp"`,
    `    android:minResizeWidth="${width.least}dp"`,
    `    android:minWidth="${CELLS[first.across]}dp"`,
    `    android:previewLayout="@layout/${name}"`,
    `    android:resizeMode="${resize.join('|') || 'none'}"`,
    `    android:targetCellHeight="${first.down}"`,
    `    android:targetCellWidth="${first.across}"`,
    // The app says when it changes, and Android calls no more often than
    // every half hour, running the app each time.
    '    android:updatePeriodMillis="0"',
    `    android:widgetCategory="${category}" />`,
  );
};

/** The app's icon and the widget's name, until the app fills it. */
export const widgetPlaceholderXml = (widget: ResolvedWidget): string =>
  lines(
    XML,
    "<!-- Written from angular.json's widgets. -->",
    `<FrameLayout ${ANDROID}`,
    '    android:id="@android:id/background"',
    '    android:layout_width="match_parent"',
    '    android:layout_height="match_parent"',
    '    android:layoutDirection="locale">',
    '',
    '    <ImageView',
    '        android:layout_width="match_parent"',
    '        android:layout_height="match_parent"',
    '        android:importantForAccessibility="no"',
    '        android:scaleType="fitXY"',
    '        android:src="@drawable/angular_lynx_widget_background" />',
    '',
    '    <LinearLayout',
    '        android:layout_width="match_parent"',
    '        android:layout_height="match_parent"',
    '        android:gravity="center"',
    '        android:orientation="vertical"',
    '        android:padding="16dp">',
    '',
    '        <ImageView',
    '            android:layout_width="40dp"',
    '            android:layout_height="40dp"',
    '            android:importantForAccessibility="no"',
    '            android:src="@mipmap/ic_launcher" />',
    '',
    '        <TextView',
    '            android:layout_width="wrap_content"',
    '            android:layout_height="wrap_content"',
    '            android:layout_marginTop="8dp"',
    '            android:ellipsize="end"',
    '            android:maxLines="2"',
    `            android:text="@string/${resourceName(widget.id)}_name"`,
    '            android:textAlignment="center"',
    '            android:textColor="@color/angular_lynx_widget_text"',
    '            android:textSize="14sp" />',
    '    </LinearLayout>',
    '</FrameLayout>',
  );

export const widgetStringsXml = (app: ResolvedApp): string => {
  const string = (name: string, text: string) =>
    `    <string name="${name}" formatted="false">${stringResource(text)}</string>`;
  return lines(
    XML,
    "<!-- Written from angular.json's widgets. -->",
    '<resources>',
    ...app.widgets.flatMap(({ id, name, description }) => [
      string(`${resourceName(id)}_name`, name),
      description !== undefined &&
        string(`${resourceName(id)}_description`, description),
    ]),
    '</resources>',
  );
};

/** The widgets for WidgetsModule.kt, with a receiver class for each. */
export const widgetsKotlin = (app: ResolvedApp): string =>
  lines(
    "// Written by @blotch/angular-lynx-native from angular.json's `widgets`: a",
    '// generated project gets a new copy on every build, so change angular.json',
    '// rather than this file. In an ejected project it is yours, and `widgets` no',
    '// longer applies.',
    'package dev.angularlynx.shell',
    '',
    "/** The app's Home Screen widgets. */",
    'internal object AngularLynxWidgets {',
    '    val all: List<WidgetInfo> = listOf(',
    ...app.widgets.flatMap(({ id, sizes, showWhenLocked }) => [
      '        WidgetInfo(',
      `            id = "${id}",`,
      `            sizes = listOf(${sizes.map((size) => `"${size}"`).join(', ')}),`,
      `            showWhenLocked = ${showWhenLocked},`,
      `            provider = ${className(id)}::class.java,`,
      `            placeholder = R.layout.${resourceName(id)},`,
      '        ),',
    ]),
    '    )',
    '}',
    ...app.widgets.flatMap(({ id }) => [
      '',
      `internal class ${className(id)} : WidgetProvider("${id}")`,
    ]),
  );

/**
 * A receiver for each widget. Not exported: only Android itself, which may
 * call it anyway, tells about widgets.
 */
export const widgetEntries = (app: ResolvedApp): string =>
  app.widgets
    .flatMap(({ id }) => [
      '<receiver',
      `    android:name=".${className(id)}"`,
      '    android:exported="false"',
      `    android:label="@string/${resourceName(id)}_name">`,
      '    <intent-filter>',
      '        <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />',
      '    </intent-filter>',
      '    <meta-data',
      '        android:name="android.appwidget.provider"',
      `        android:resource="@xml/${resourceName(id)}" />`,
      '</receiver>',
    ])
    .join('\n');

/** Writes what Android reads of each widget. */
export const writeWidgets = (dir: string, app: ResolvedApp): void => {
  // Without any, the template's empty list goes with the rest (leaveOut).
  if (app.widgets.length === 0) return;
  const write = (file: string, text: string) => {
    const target = path.join(dir, file);
    if (!existsSync(path.dirname(target))) {
      mkdirSync(path.dirname(target), { recursive: true });
    }
    writeFileSync(target, text);
  };
  for (const widget of app.widgets) {
    const name = resourceName(widget.id);
    write(`${RESOURCES}/layout/${name}.xml`, widgetPlaceholderXml(widget));
    write(`${RESOURCES}/xml/${name}.xml`, widgetInfoXml(widget, 'home_screen'));
    // Android 16 lets a widget stay out of the lock screen's list. Older
    // versions don't know the word, and the build tools refuse it for them.
    if (!widget.showWhenLocked) {
      write(
        `${RESOURCES}/xml-v36/${name}.xml`,
        widgetInfoXml(widget, 'home_screen|not_keyguard'),
      );
    }
  }
  write(
    `${RESOURCES}/values/angular_lynx_app_widgets.xml`,
    widgetStringsXml(app),
  );
  write(WIDGETS_KOTLIN, widgetsKotlin(app));
};
