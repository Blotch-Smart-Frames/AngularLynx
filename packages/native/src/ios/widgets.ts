import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { removeTemplateFiles } from '../features.ts';
import {
  type ResolvedApp,
  type ResolvedWidget,
  type WidgetSize,
  shortcutIdentifier,
} from '../options.ts';
import { escapeXml, replaceMarker } from '../xml.ts';
import type { AppExtension } from './app-extensions.ts';
import {
  liveActivityAppSources,
  liveActivityBundleLines,
  liveActivityDrawingFiles,
} from './live-activities.ts';
import { IOS_ROUTE_TAP_SOURCE } from './route-taps.ts';
import { swiftString } from './swift-string.ts';

/**
 * What the app and the widget extensions are both built from: the saved
 * content's format and where it is.
 */
const SHARED_SOURCES = ['WidgetContent.swift', 'WidgetStore.swift'] as const;

/**
 * The folder of what draws the widgets and the live activities, which both
 * extensions are built from.
 */
const IOS_WIDGETKIT_DIR = 'WidgetKitExtension';

/** What of that folder only draws widgets. */
const DRAWING_SOURCES = [
  'WidgetDrawing.swift',
  'WidgetImages.swift',
  'WidgetProvider.swift',
] as const;

/** The code behind `LynxWidgets`, which only `widgets` keeps. */
export const IOS_WIDGET_SOURCES: readonly string[] = [
  'App/WidgetsModule.swift',
  'App/WidgetImage.swift',
  ...SHARED_SOURCES.map((file) => `App/${file}`),
  ...DRAWING_SOURCES.map((file) => `${IOS_WIDGETKIT_DIR}/${file}`),
];

/**
 * The extension with the live activities and the widgets that show on a locked
 * phone, and the one with the widgets that don't. What iOS shows while it's locked is set for an extension
 * as a whole, by an entitlement, so an app with both kinds of widget has both.
 * They're named after WidgetKit, which draws more than widgets.
 */
const extensionOf = ({ showWhenLocked }: ResolvedWidget) =>
  showWhenLocked ? 'WidgetKitExtension' : 'ProtectedWidgetKitExtension';

const NAMES = ['WidgetKitExtension', 'ProtectedWidgetKitExtension'] as const;

/**
 * The Swift file that lists an extension's widgets.
 */
const bundleSource = (name: string): string => `${name}Bundle.swift`;

/** The App Group the app leaves what its widgets show in: `group.` and its bundle ID. */
export const widgetGroup = (app: ResolvedApp): string => `group.${app.id}`;

/**
 * The extensions that draw the app's widgets and live activities: none, one or
 * two. Each is built from what it draws alone.
 */
export const widgetExtensions = (
  app: ResolvedApp,
  projectRoot: string,
): readonly AppExtension[] => {
  const hasWidgets = (name: (typeof NAMES)[number]) =>
    app.widgets.some((widget) => extensionOf(widget) === name);
  const hasLiveActivities = (name: (typeof NAMES)[number]) =>
    name === 'WidgetKitExtension' && app.liveActivities.length > 0;
  const names = NAMES.filter(
    (name) => hasWidgets(name) || hasLiveActivities(name),
  );
  return names.map((name) => ({
    name,
    bundleId: `${app.id}.${name}`,
    dir: IOS_WIDGETKIT_DIR,
    // For the App Group, where only widgets read what they show.
    ...(hasWidgets(name) && { entitlements: `Config/${name}.entitlements` }),
    excludes: [
      ...names.filter((other) => other !== name).map(bundleSource),
      ...(app.widgets.length > 0 && !hasWidgets(name) ? DRAWING_SOURCES : []),
      ...(hasLiveActivities(name)
        ? []
        : liveActivityDrawingFiles(app, projectRoot)),
    ],
    appSources: [
      ...new Set([
        ...(hasWidgets(name) ? [IOS_ROUTE_TAP_SOURCE, ...SHARED_SOURCES] : []),
        ...(hasLiveActivities(name)
          ? liveActivityAppSources(app, projectRoot)
          : []),
      ]),
    ],
  }));
};

/**
 * An extension's entitlements: the App Group, and for widgets that don't show
 * on a locked phone the data protection that has WidgetKit hide them.
 */
export const widgetEntitlementsPlist = (
  app: ResolvedApp,
  name: string,
): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<!-- Written by @blotch/angular-lynx-native from widgets in angular.json. -->',
    '<plist version="1.0">',
    '<dict>',
    ...(name === 'ProtectedWidgetKitExtension'
      ? [
          '\t<key>com.apple.developer.default-data-protection</key>',
          '\t<string>NSFileProtectionComplete</string>',
        ]
      : []),
    '\t<key>com.apple.security.application-groups</key>',
    '\t<array>',
    `\t\t<string>${escapeXml(widgetGroup(app))}</string>`,
    '\t</array>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

const FAMILIES: Readonly<Record<WidgetSize, string>> = {
  small: '.systemSmall',
  medium: '.systemMedium',
  large: '.systemLarge',
};

/** The widgets and live activities of one extension, as WidgetKit takes them. */
export const widgetBundleSwift = (app: ResolvedApp, name: string): string => {
  const widgets = app.widgets.filter((widget) => extensionOf(widget) === name);
  const type = ({ id }: ResolvedWidget) => `Widget_${shortcutIdentifier(id)}`;
  return [
    "// Written by @blotch/angular-lynx-native from angular.json's `widgets` and",
    '// `liveActivities`: a generated project gets a new copy on every build, so',
    '// change angular.json rather than this file. In an ejected project it is',
    '// yours, and those options no longer apply.',
    'import SwiftUI',
    'import WidgetKit',
    '',
    '@main',
    `struct ${name}Bundle: WidgetBundle {`,
    '  var body: some Widget {',
    ...widgets.map((widget) => `    ${type(widget)}()`),
    ...(name === 'WidgetKitExtension' ? liveActivityBundleLines(app) : []),
    '  }',
    '}',
    ...widgets.flatMap((widget) => [
      '',
      `struct ${type(widget)}: Widget {`,
      '  var body: some WidgetConfiguration {',
      '    appWidget(',
      `      id: "${widget.id}",`,
      `      name: "${swiftString(widget.name)}",`,
      `      description: "${swiftString(widget.description ?? '')}",`,
      `      families: [${widget.sizes.map((size) => FAMILIES[size]).join(', ')}])`,
      '  }',
      '}',
    ]),
    '',
  ].join('\n');
};

/** What the app's Info.plist and the extensions' say of the widgets. */
export const widgetGroupPlistEntries = (app: ResolvedApp): string[] => [
  '<key>AngularLynxWidgetGroup</key>',
  `<string>${escapeXml(widgetGroup(app))}</string>`,
];

/** The widgets' IDs, which the app's module knows them by. */
export const widgetIdsPlistEntries = (app: ResolvedApp): string[] => [
  '<key>AngularLynxWidgets</key>',
  '<array>',
  ...app.widgets.map(({ id }) => `\t<string>${id}</string>`),
  '</array>',
];

/** Writes the extensions' own files, once the app's icon is in its place. */
export const writeWidgetExtensions = (
  dir: string,
  app: ResolvedApp,
  projectRoot: string,
): void => {
  const extensions = widgetExtensions(app, projectRoot);
  if (extensions.length === 0) return;
  const folder = path.join(dir, IOS_WIDGETKIT_DIR);
  const plist = path.join(folder, 'Info.plist');
  writeFileSync(
    plist,
    replaceMarker(
      readFileSync(plist, 'utf8'),
      'widgets',
      app.widgets.length > 0 ? widgetGroupPlistEntries(app).join('\n') : '',
    ),
  );
  // For a widget the app hasn't filled yet, and the plain look of a live
  // activity. An extension can't draw the app's own from its asset catalog.
  copyFileSync(
    path.join(dir, 'App/Assets.xcassets/AppIcon.appiconset/AppIcon.png'),
    path.join(folder, 'AppIcon.png'),
  );
  for (const { name, entitlements } of extensions) {
    writeFileSync(
      path.join(folder, bundleSource(name)),
      widgetBundleSwift(app, name),
    );
    if (entitlements) {
      writeFileSync(
        path.join(dir, entitlements),
        widgetEntitlementsPlist(app, name),
      );
    }
  }
};

/** Takes the widgets' code out of an app without any. */
export const leaveOutWidgets = (dir: string): void =>
  removeTemplateFiles(dir, IOS_WIDGET_SOURCES);

/** Takes out what draws either, for an app with neither. */
export const leaveOutWidgetKit = (dir: string): void =>
  rmSync(path.join(dir, IOS_WIDGETKIT_DIR), { recursive: true });
