import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { removeMarkedLines, removeTemplateFiles } from '../features.ts';
import { androidLiveActivities, type ResolvedApp } from '../options.ts';

const SHELL_SOURCES = 'app/src/main/java/dev/angularlynx/shell';

/** The app's kinds the generator writes, none in the template. */
const KINDS_KOTLIN = `${SHELL_SOURCES}/AngularLynxLiveActivities.kt`;

/** The code behind `LynxLiveActivities`, which only `liveActivities` keeps. */
export const ANDROID_LIVE_ACTIVITY_SOURCES: readonly string[] = [
  `${SHELL_SOURCES}/LiveActivitiesModule.kt`,
  `${SHELL_SOURCES}/LiveActivityBoard.kt`,
  `${SHELL_SOURCES}/LiveActivityNotifications.kt`,
  KINDS_KOTLIN,
];

/** Registers the module between its `// angular-lynx:live-activities` markers. */
export const ANDROID_LIVE_ACTIVITY_MARKED = `${SHELL_SOURCES}/MainActivity.kt`;

/** Takes the live activities' code out of an app without any. */
export const leaveOutLiveActivities = (dir: string): void => {
  removeTemplateFiles(dir, ANDROID_LIVE_ACTIVITY_SOURCES);
  removeMarkedLines(
    path.join(dir, ANDROID_LIVE_ACTIVITY_MARKED),
    'live-activities',
  );
};

/** What lets Android 16 show a notification as a Live Update. */
export const LIVE_ACTIVITY_PERMISSIONS = [
  'android.permission.POST_PROMOTED_NOTIFICATIONS',
] as const;

/** The manifest's receiver, which hears that the person dismissed one. */
export const liveActivityEntries = (app: ResolvedApp): string =>
  app.liveActivities.length === 0
    ? ''
    : [
        '<receiver',
        '    android:name=".LiveActivityReceiver"',
        '    android:exported="false" />',
      ].join('\n');

/** The kinds, each with the channel its notifications go to. */
export const liveActivitiesKotlin = (app: ResolvedApp): string =>
  [
    "// Written by @blotch/angular-lynx-native from angular.json's `liveActivities`:",
    '// a generated project gets a new copy on every build, so change angular.json',
    '// rather than this file. In an ejected project it is yours, and',
    '// `liveActivities` no longer applies.',
    'package dev.angularlynx.shell',
    '',
    "/** The app's kinds of live activity. */",
    'internal object AngularLynxLiveActivities {',
    '    /** The ID of the notification channel of each. */',
    '    val channels: Map<String, String> = mapOf(',
    ...androidLiveActivities(app).map(
      ({ kind, channel }) => `        "${kind}" to "${channel}",`,
    ),
    '    )',
    '}',
    '',
  ].join('\n');

/** Writes the app's kinds. */
export const writeLiveActivities = (dir: string, app: ResolvedApp): void => {
  // Without any, the template's empty list goes with the rest (leaveOut).
  if (app.liveActivities.length === 0) return;
  writeFileSync(path.join(dir, KINDS_KOTLIN), liveActivitiesKotlin(app));
};
