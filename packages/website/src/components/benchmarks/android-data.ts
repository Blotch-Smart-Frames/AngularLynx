/**
 * The Android results, read from the CSVs the harness commits
 * (`benchmarks/results/android-pixel-9`), as data.ts reads the iPhone's. They
 * stay apart from those: another phone, and Android measures some things its
 * own way (memory is PSS, and a frame is timed as the app had it ready).
 */

import { APPS, number, parseCsv, readScrollRuns, uniqueRuns } from './data';

/**
 * Every CSV of launches, big screens and scrolling, as text. The taps' are in
 * android-taps.ts: the home page draws these, and shouldn't have to download
 * those with them.
 */
const files = import.meta.webpackContext(
  '../../../../../benchmarks/results/android-pixel-9',
  { recursive: false, regExp: /^\.\/(launch|mount|scroll)-.*\.csv$/ },
);

const read = (measure: 'launch' | 'mount' | 'scroll') =>
  files
    .keys()
    .filter((file) => file.startsWith(`./${measure}-`))
    .map((file) => ({ file, text: files(file) as string }));

/** One launch, on the Pokédex or on a screen of many elements. */
export type AndroidLaunch = {
  readonly app: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  readonly run: number;
  readonly firstFrameMs?: number;
  readonly fullyDrawnMs?: number;
  /** PSS, with a WebView's renderer process added to its app's. */
  readonly memoryMb?: number;
};

const readLaunches = (text: string): AndroidLaunch[] =>
  parseCsv<
    | 'app'
    | 'timestamp'
    | 'device'
    | 'os_build'
    | 'run'
    | 'first_frame_ms'
    | 'fully_drawn_ms'
    | 'memory_mb'
  >(text).map((row) => ({
    app: row.app,
    timestamp: row.timestamp,
    device: row.device,
    osBuild: row.os_build,
    run: Number(row.run),
    firstFrameMs: number(row.first_frame_ms),
    fullyDrawnMs: number(row.fully_drawn_ms),
    memoryMb: number(row.memory_mb),
  }));

export const ANDROID_LAUNCHES: readonly AndroidLaunch[] = uniqueRuns(
  read('launch').flatMap(({ text }) => readLaunches(text)),
);

/** The launches on one screen of many elements. */
export type AndroidMount = {
  readonly kind: 'view' | 'text' | 'image';
  readonly count: number;
  readonly launches: readonly AndroidLaunch[];
};

export const ANDROID_MOUNTS: readonly AndroidMount[] = read('mount').flatMap(
  ({ file, text }) => {
    // mount-<date>-<kind>-<count>-<rivals>.csv
    const match = /^\.\/mount-\d{4}-\d{2}-\d{2}-(view|text|image)-(\d+)-/.exec(
      file,
    );
    if (!match) return [];
    return [
      {
        kind: match[1] as AndroidMount['kind'],
        count: Number(match[2]),
        launches: readLaunches(text),
      },
    ];
  },
);

export const ANDROID_SCROLLS = read('scroll').flatMap(({ file, text }) =>
  readScrollRuns(text, file),
);

/** The apps measured on the phone, in the order apps.json lists them. */
export const ANDROID_APPS: readonly string[] = Object.keys(APPS).filter((app) =>
  [
    ...ANDROID_LAUNCHES,
    ...ANDROID_MOUNTS.flatMap((mount) => mount.launches),
  ].some((launch) => launch.app === app),
);

/**
 * An app this many times slower than every other one, in its fastest run,
 * isn't drawn to scale: on an axis long enough for it, the others' would all
 * look the same (Angular Native's 5,000 images take over 15 s, the others'
 * two at most).
 */
const OFF_CHART = 4;

/** The apps whose runs are too far from every other app's to share an axis. */
export const offChart = (
  points: readonly { readonly app: string; readonly value: number }[],
): readonly string[] =>
  ANDROID_APPS.filter((app) => {
    const own = points.filter((point) => point.app === app);
    const others = points.filter((point) => point.app !== app);
    return (
      own.length > 0 &&
      others.length > 0 &&
      Math.min(...own.map((point) => point.value)) >
        OFF_CHART * Math.max(...others.map((point) => point.value))
    );
  });
