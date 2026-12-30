import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { removeTemplateFiles } from '../features.ts';
import { type ListedFile, listFiles } from '../files.ts';
import {
  NativeConfigError,
  type ResolvedApp,
  type ResolvedLiveActivity,
} from '../options.ts';
import { swiftTypes } from '../plugins.ts';
import { IOS_ROUTE_TAP_SOURCE } from './route-taps.ts';

/** The list of the app's kinds the generator writes. */
const KINDS_SOURCE = 'AngularLynxLiveActivities.swift';

/** What the app and the extension that draws are both built from. */
const SHARED_SOURCES = [
  'LiveActivityKind.swift',
  'LiveActivityState.swift',
] as const;

/** How a kind without Swift of its own looks. */
const DRAWING_SOURCE = 'LiveActivityDrawing.swift';

/** The code behind `LynxLiveActivities`, which only `liveActivities` keeps. */
export const IOS_LIVE_ACTIVITY_SOURCES: readonly string[] = [
  'App/LiveActivitiesModule.swift',
  'App/LiveActivityLog.swift',
  ...SHARED_SOURCES.map((file) => `App/${file}`),
  `WidgetKitExtension/${DRAWING_SOURCE}`,
];

/** Where the app's own Swift goes, in App/ and in the extension's folder. */
const FOLDER = 'LiveActivities';

const valuesFile = ({ name }: ResolvedLiveActivity) => `${name}Values.swift`;

/**
 * A kind's own Swift.
 */
type LiveActivitySwift = {
  readonly activity: ResolvedLiveActivity;
  readonly files: readonly ListedFile[];
  /** Its `<Name>Values.swift`, which the app is built from too. */
  readonly values?: ListedFile;
};

/**
 * The Swift of the kinds that have their own, with what it needs to have in
 * it: the compiler's errors would be about files the generator writes.
 *
 * @throws NativeConfigError naming the folder, and what's missing in it.
 */
export const liveActivitySwift = (
  app: ResolvedApp,
  projectRoot: string,
): readonly LiveActivitySwift[] =>
  app.liveActivities.flatMap((activity) => {
    const { kind, name, swift } = activity;
    if (swift === undefined) return [];
    const folder = path.resolve(projectRoot, swift);
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new NativeConfigError(
        `liveActivities "${kind}" has its Swift in ${swift}, which is not a folder. Give one, relative to the project root.`,
      );
    }
    const files = listFiles(folder).filter(
      // Finder's own, such as .DS_Store.
      ({ relative }) =>
        !relative.split('/').some((part) => part.startsWith('.')),
    );
    const declares = (type: string) =>
      files.find(
        ({ relative, absolute }) =>
          relative.endsWith('.swift') &&
          swiftTypes(readFileSync(absolute, 'utf8')).some(
            (each) => each.name === type,
          ),
      );
    if (!declares(`${name}Activity`)) {
      throw new NativeConfigError(
        `${swift} has no ${name}Activity, which draws the live activity "${kind}". Declare \`struct ${name}Activity: Widget\` in one of its Swift files, for iOS 16.2 and later.`,
      );
    }
    const values = files.find(
      ({ relative }) => path.posix.basename(relative) === valuesFile(activity),
    );
    const declared = declares(`${name}Values`);
    if (declared !== values) {
      throw new NativeConfigError(
        declared
          ? `${swift}/${declared.relative} declares ${name}Values. Give it a file of its own, ${valuesFile(activity)}, which the app is built from as well as its extension.`
          : `${swift}/${values!.relative} doesn't declare ${name}Values. It's the one file the app is built from as well as its extension, for \`struct ${name}Values: Codable, Hashable\`.`,
      );
    }
    return [{ activity, files, ...(values && { values }) }];
  });

/**
 * The files of the app's own Swift, for the hash of what a project is made
 * from. An edit to one updates only them; one that's added or removed is in
 * the Xcode project too.
 */
export const liveActivityFiles = (
  app: ResolvedApp,
  projectRoot: string,
): readonly ListedFile[] =>
  liveActivitySwift(app, projectRoot).flatMap(({ files }) => files);

/**
 * Where a file of a kind's own Swift is, in the extension's folder.
 */
const drawingPath = (
  { activity }: LiveActivitySwift,
  { relative }: ListedFile,
) => `${FOLDER}/${activity.kind}/${relative}`;

/**
 * What the extension with the live activities is built from beside its
 * folder, in App/.
 */
export const liveActivityAppSources = (
  app: ResolvedApp,
  projectRoot: string,
): readonly string[] => [
  IOS_ROUTE_TAP_SOURCE,
  KINDS_SOURCE,
  ...SHARED_SOURCES,
  ...liveActivitySwift(app, projectRoot).flatMap(({ activity, values }) =>
    values ? [`${FOLDER}/${valuesFile(activity)}`] : [],
  ),
];

/**
 * What of the extensions' folder only draws live activities, so the extension
 * without them leaves it out.
 */
export const liveActivityDrawingFiles = (
  app: ResolvedApp,
  projectRoot: string,
): readonly string[] =>
  app.liveActivities.length === 0
    ? []
    : [
        DRAWING_SOURCE,
        ...liveActivitySwift(app, projectRoot).flatMap((swift) =>
          swift.files
            .filter((file) => file !== swift.values)
            .map((file) => drawingPath(swift, file)),
        ),
      ];

/**
 * App/AngularLynxLiveActivities.swift: a type for each kind, which ActivityKit
 * knows it by, and the list of them.
 */
export const liveActivityKindsSwift = (
  app: ResolvedApp,
  projectRoot: string,
): string => {
  const own = new Map(
    liveActivitySwift(app, projectRoot).map(({ activity, values }) => [
      activity.kind,
      values,
    ]),
  );
  return [
    "// Written by @blotch/angular-lynx-native from angular.json's",
    '// `liveActivities`: a generated project gets a new copy on every build, so',
    '// change angular.json rather than this file. In an ejected project it is',
    '// yours, and `liveActivities` no longer applies.',
    'import ActivityKit',
    '',
    '@available(iOS 16.2, *)',
    'var liveActivityKinds: [any LiveActivityKind.Type] {',
    `  [${app.liveActivities.map(({ name }) => `${name}Attributes.self`).join(', ')}]`,
    '}',
    ...app.liveActivities.flatMap(({ kind, name }) => {
      const values = own.get(kind) ? `${name}Values` : 'NoLiveActivityValues';
      return [
        '',
        '@available(iOS 16.2, *)',
        `struct ${name}Attributes: LiveActivityKind {`,
        `  typealias Values = ${values}`,
        `  typealias ContentState = LiveActivityState<${values}>`,
        '',
        `  static let kind = "${kind}"`,
        '  let route: String?',
        '}',
      ];
    }),
    '',
  ].join('\n');
};

/**
 * The lines of the extension's bundle that list the live activities.
 */
export const liveActivityBundleLines = (app: ResolvedApp): readonly string[] =>
  app.liveActivities.length === 0
    ? []
    : [
        '    if #available(iOS 16.2, *) {',
        ...app.liveActivities.map(({ name, swift }) =>
          swift === undefined
            ? `      PlainLiveActivity<${name}Attributes>()`
            : `      ${name}Activity()`,
        ),
        '    }',
      ];

/**
 * What the app's Info.plist says of them.
 */
export const liveActivityPlistEntries = (app: ResolvedApp): string[] =>
  app.liveActivities.length === 0
    ? []
    : ['<key>NSSupportsLiveActivities</key>', '<true/>'];

/**
 * Writes the list of the kinds, and copies the app's own Swift.
 */
export const writeLiveActivities = (
  dir: string,
  app: ResolvedApp,
  projectRoot: string,
): void => {
  if (app.liveActivities.length === 0) return;
  writeFileSync(
    path.join(dir, 'App', KINDS_SOURCE),
    liveActivityKindsSwift(app, projectRoot),
  );
  // In place of the last build's, so what the app deleted goes too.
  const shared = path.join(dir, 'App', FOLDER);
  const drawing = path.join(dir, 'WidgetKitExtension');
  for (const folder of [shared, path.join(drawing, FOLDER)]) {
    rmSync(folder, { recursive: true, force: true });
  }
  for (const swift of liveActivitySwift(app, projectRoot)) {
    for (const file of swift.files) {
      const copy =
        file === swift.values
          ? path.join(shared, valuesFile(swift.activity))
          : path.join(drawing, drawingPath(swift, file));
      mkdirSync(path.dirname(copy), { recursive: true });
      copyFileSync(file.absolute, copy);
    }
  }
};

/**
 * Takes the live activities' code out of an app without any.
 */
export const leaveOutLiveActivities = (dir: string): void =>
  removeTemplateFiles(dir, IOS_LIVE_ACTIVITY_SOURCES);
