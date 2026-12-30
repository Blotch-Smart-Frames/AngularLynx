/**
 * The benchmark results, read from the CSVs the harness commits
 * (`benchmarks/results/ios`), with nothing computed ahead of time: each chart
 * shows every run, and the medians and p90s come from the same rows.
 */

import appsJson from '../../../../../benchmarks/results/ios/apps.json';
import sizeCsv from '../../../../../benchmarks/results/ios/size.csv';

/** Every CSV of launches, as text (rspress.config.ts loads `.csv` as source). */
const launchFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/launch-.*\.csv$/ },
);

export type AppInfo = {
  /** Its name on the charts. */
  readonly label: string;
  /** The framework and the versions that matter, for the captions. */
  readonly versions: string;
  /** How it's made, in a few words. */
  readonly notes: string;
};

export const APPS = appsJson as Record<string, AppInfo>;

/** One launch, one CSV row. */
export type Launch = {
  readonly app: string;
  readonly session: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  readonly run: number;
  readonly firstFrameMs?: number;
  readonly fullyDrawnMs?: number;
  readonly memoryMb?: number;
  readonly peakMemoryMb?: number;
  readonly thermalState: string;
  readonly batteryPercent?: number;
  /** Whether the phone was charging. Undefined in a CSV without the column. */
  readonly charging?: boolean;
  /**
   * The app launched before it, from the CSV's `previous_app` column, which
   * counts a run the harness dropped over `--max-load` and launched again
   * (not in the CSV). Undefined in an older CSV without the column.
   */
  readonly previousApp?: string;
  /**
   * What ran before it. `again`: this app was the last one launched, so
   * iOS still has its files in memory (a warm launch), the faster case by
   * about 80 ms. `afterOther`: the session's other app ran in between and
   * pushed some of them out. `first`: the session's first launch, which
   * neither describes, left off the charts.
   */
  readonly condition: 'again' | 'afterOther' | 'first';
};

/**
 * Splits one CSV line into its cells. The harness writes Python's csv module's
 * output, which quotes a cell holding a comma: the phone's model identifier,
 * such as "iPhone15,2", has one.
 */
const splitCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
};

export const parseCsv = <Column extends string>(
  text: string,
): Record<Column, string>[] => {
  // No cell holds a newline, so each line is a row.
  const [header, ...lines] = text.trim().split(/\r?\n/);
  const columns = splitCsvLine(header);
  return lines.map((line) => {
    const cells = splitCsvLine(line);
    return Object.fromEntries(
      columns.map((column, i) => [column, cells[i] ?? '']),
    ) as Record<Column, string>;
  });
};

export const number = (value: string): number | undefined =>
  value === '' ? undefined : Number(value);

/**
 * The CSV's `charging` column, `true` or `false`; missing in the oldest CSVs.
 */
export const boolean = (value: string | undefined): boolean | undefined =>
  value === 'true' ? true : value === 'false' ? false : undefined;

/**
 * Sets each launch's condition from the app launched before it: its
 * `previous_app`, as `summarize.py` does, or in an older CSV the row before.
 * Rows are written as each trace is read, which isn't always the order they
 * ran in, so they're put back in order by when each launch started.
 */
const withConditions = (launches: Launch[]): Launch[] => {
  const ordered = [...launches].sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );
  return ordered.map((launch, i) => {
    const before =
      launch.previousApp !== undefined
        ? launch.previousApp || undefined
        : ordered[i - 1]?.app;
    return {
      ...launch,
      condition:
        before === undefined
          ? 'first'
          : before === launch.app
            ? 'again'
            : 'afterOther',
    };
  });
};

/**
 * One CSV's rows, as launches of the given session.
 */
const readLaunches = (text: string, session: string): Launch[] =>
  withConditions(
    parseCsv<
      | 'app'
      | 'timestamp'
      | 'device'
      | 'os_build'
      | 'run'
      | 'first_frame_ms'
      | 'fully_drawn_ms'
      | 'memory_mb'
      | 'peak_memory_mb'
      | 'thermal_state'
      | 'battery_percent'
      | 'charging'
      | 'previous_app'
    >(text).map((row) => ({
      app: row.app,
      session,
      timestamp: row.timestamp,
      device: row.device,
      osBuild: row.os_build,
      run: Number(row.run),
      firstFrameMs: number(row.first_frame_ms),
      fullyDrawnMs: number(row.fully_drawn_ms),
      memoryMb: number(row.memory_mb),
      peakMemoryMb: number(row.peak_memory_mb),
      thermalState: row.thermal_state,
      batteryPercent: number(row.battery_percent),
      charging: boolean(row.charging),
      // A row has a key only for its CSV's columns: an older CSV has no
      // previous_app at all, where an empty one marks a session's first
      // launch.
      previousApp: 'previous_app' in row ? row.previous_app : undefined,
      condition: 'first' as const,
    })),
  );

export const LAUNCHES: readonly Launch[] = launchFiles
  .keys()
  .flatMap((file) =>
    readLaunches(
      launchFiles(file) as string,
      file.replace(/^\.\/launch-|\.csv$/g, ''),
    ),
  );

/** Every CSV of the mount benchmark (`harness/ios_mount.py`). */
const mountFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/mount-.*\.csv$/ },
);

/** One mount session: a screen of `count` elements, AngularLynx and one other app. */
export type MountSession = {
  /** The CSV's date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly kind: 'view' | 'text' | 'image';
  readonly count: number;
  readonly rival: string;
  readonly launches: readonly Launch[];
};

export const MOUNTS: readonly MountSession[] = mountFiles
  .keys()
  .flatMap((file) => {
    // mount-<date>-<kind>-<count>-<rival>.csv; the rival's name can hold dashes.
    const match =
      /^\.\/mount-(\d{4}-\d{2}-\d{2})-(view|text|image)-(\d+)-(.+)\.csv$/.exec(
        file,
      );
    if (!match) return [];
    const [, date, kind, count, rival] = match;
    return [
      {
        date,
        kind: kind as MountSession['kind'],
        count: Number(count),
        rival,
        launches: readLaunches(mountFiles(file) as string, file),
      },
    ];
  })
  .sort(
    (a, b) =>
      a.count - b.count ||
      ['view', 'text', 'image'].indexOf(a.kind) -
        ['view', 'text', 'image'].indexOf(b.kind),
  );

/**
 * A run's identity across CSVs. A session that measures every app at once
 * (`harness/ios_session.py`) writes AngularLynx's runs into each rival's CSV,
 * so one launch can be in several files: counted by this, it counts once.
 */
export const runKey = (run: {
  readonly app: string;
  readonly device: string;
  readonly timestamp: string;
  readonly run: number;
}): string => `${run.app} ${run.device} ${run.timestamp} ${run.run}`;

/** The runs, each counted once however many CSVs it's in (see {@link runKey}). */
export const uniqueRuns = <Run extends Parameters<typeof runKey>[0]>(
  runs: readonly Run[],
): Run[] => [...new Map(runs.map((run) => [runKey(run), run])).values()];

/** Linear interpolation between the closest ranks, as the harness's summarize.py. */
export const percentile = (values: readonly number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * p;
  const low = Math.floor(rank);
  const high = Math.min(low + 1, sorted.length - 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
};

/** Apple's model identifiers for the phones the runs use. */
const DEVICE_NAMES: Record<string, string> = {
  'iPhone15,2': 'iPhone 14 Pro',
};

export const deviceName = (id: string): string => DEVICE_NAMES[id] ?? id;

/** The size of each app's release build for a phone (`harness/ios_size.sh`). */
export type AppSize = {
  readonly app: string;
  /** The .app's files, as the phone stores them. */
  readonly installedMb: number;
  /** The .app zipped into an .ipa, roughly what a download sends. */
  readonly downloadMb: number;
};

export const SIZES: readonly AppSize[] = parseCsv<
  'app' | 'installed_bytes' | 'download_bytes'
>(sizeCsv).map((row) => ({
  app: row.app,
  installedMb: Number(row.installed_bytes) / 1_000_000,
  downloadMb: Number(row.download_bytes) / 1_000_000,
}));

/** The apps in the results, AngularLynx first, then in the order apps.json lists them. */
export const APP_ORDER: readonly string[] = Object.keys(APPS).filter((app) =>
  LAUNCHES.some((launch) => launch.app === app),
);

/**
 * One sitting of the harness: AngularLynx and one other app, launched in
 * turn (`launch-<date>-<app>.csv`). Runs from different sessions don't mix:
 * the phone and the network differ from one sitting to the next (AngularLynx's
 * median moved by 60 ms between two sessions with the Mac equally idle), so
 * each app is compared with AngularLynx from its own session.
 */
export type Session = {
  /** `<date>-<rival>`, from the CSV's name. */
  readonly id: string;
  /** The other app. */
  readonly rival: string;
  readonly launches: readonly Launch[];
};

/**
 * Launches grouped into their sessions, in the apps' order.
 */
const sessionsOf = (launches: readonly Launch[]): Session[] =>
  [...new Set(launches.map((launch) => launch.session))]
    .map((id) => {
      const runs = launches.filter((launch) => launch.session === id);
      const rival =
        runs.find((launch) => launch.app !== 'angular-lynx')?.app ?? '';
      return { id, rival, launches: runs };
    })
    // In the apps' order, and an app's newest session first: its ids start
    // with their date.
    .sort(
      (a, b) =>
        APP_ORDER.indexOf(a.rival) - APP_ORDER.indexOf(b.rival) ||
        b.id.localeCompare(a.id),
    );

export const SESSIONS: readonly Session[] = sessionsOf(LAUNCHES);

/**
 * Every CSV of memory read with WebKit's processes counted
 * (`harness/ios_webkit_memory.py`), in the launch CSVs' columns.
 */
const memoryFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/memory-.*\.csv$/ },
);

/**
 * Sessions whose `memory_mb` adds, to the app's own process, the WebKit
 * processes it's responsible for: a WKWebView runs and draws its page in
 * those, which iOS starts for the app, so a web view app's own process is
 * only part of what it takes (Ionic Angular's alone took 15 MB). On the
 * memory chart, an app's session here takes the place of its launch session.
 * AngularLynx starts no WebKit process, so its readings are its app's.
 */
export const MEMORY_SESSIONS: readonly Session[] = sessionsOf(
  memoryFiles
    .keys()
    .flatMap((file) =>
      readLaunches(
        memoryFiles(file) as string,
        file.replace(/^\.\/memory-|\.csv$/g, ''),
      ),
    ),
);

/** Every CSV of the scroll benchmark (`harness/ios_scroll.py`). */
const scrollFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/scroll-.*\.csv$/ },
);

/**
 * One launch of the scroll benchmark: the app launched, then swiped up
 * through its list eleven times, the last ten measured, each from the finger
 * landing to the list coming to rest (XCTest leaves its first run of a
 * measure block out). The CSV has a row per swipe; a run adds them up,
 * so one slow swipe counts by how long it lasted, as XCTest's own summary
 * does.
 */
export type ScrollRun = {
  readonly app: string;
  readonly session: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  readonly run: number;
  readonly swipes: number;
  /**
   * Milliseconds of hitches (frames that reached the screen late) per second
   * of scrolling, Apple's measure of smoothness: under 5 is good, over 10
   * is bad.
   */
  readonly hitchRatio?: number;
  /**
   * Frames the screen showed per second while the list moved, over every
   * swipe, as Apple's scroll metric counts them: a frame shown twice counts
   * twice (React Native 0.88's, benchmarks/results/ios/frame-check).
   */
  readonly fps?: number;
  /** The app's CPU time per swipe, every thread. */
  readonly cpuMsPerSwipe?: number;
  /** The app's footprint after the last swipe. */
  readonly memoryMb?: number;
  readonly thermalState: string;
  readonly batteryPercent?: number;
  readonly charging?: boolean;
};

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

export const readScrollRuns = (text: string, session: string): ScrollRun[] => {
  const rows = parseCsv<
    | 'app'
    | 'timestamp'
    | 'device'
    | 'os_build'
    | 'run'
    | 'swipe'
    | 'scroll_ms'
    | 'fps'
    | 'hitch_ms'
    | 'cpu_ms'
    | 'memory_mb'
    | 'thermal_state'
    | 'battery_percent'
    | 'charging'
  >(text);
  const runs = new Map<string, typeof rows>();
  for (const row of rows) {
    // Run numbers start again at 1 each time ios_scroll.py appends to a CSV;
    // a launch's swipes all share its timestamp.
    const key = `${row.app} ${row.run} ${row.timestamp}`;
    runs.set(key, [...(runs.get(key) ?? []), row]);
  }
  return [...runs.values()].flatMap((swipes) => {
    const measured = swipes.filter((swipe) => swipe.scroll_ms !== '');
    if (measured.length === 0) return [];
    const [first] = measured;
    /**
     * The swipes that have a value in `column`: each metric is over those, so
     * a swipe the result bundle gave no value for is left out of that metric,
     * not counted as 0.
     */
    const having = (column: 'fps' | 'hitch_ms' | 'cpu_ms') =>
      // An Android CSV has no CPU column at all.
      measured.filter((s) => (s[column] ?? '') !== '');
    const perSecond = (
      column: 'fps' | 'hitch_ms',
      weight: (s: (typeof measured)[number]) => number,
    ): number | undefined => {
      const swipes = having(column);
      const seconds = sum(swipes.map((s) => Number(s.scroll_ms))) / 1000;
      return swipes.length > 0 ? sum(swipes.map(weight)) / seconds : undefined;
    };
    const cpu = having('cpu_ms');
    const last = measured.reduce((a, b) =>
      Number(b.swipe) > Number(a.swipe) ? b : a,
    );
    return [
      {
        app: first.app,
        session,
        timestamp: first.timestamp,
        device: first.device,
        osBuild: first.os_build,
        run: Number(first.run),
        swipes: measured.length,
        hitchRatio: perSecond('hitch_ms', (s) => Number(s.hitch_ms)),
        // Each swipe's rate, weighted by how long it moved: the frames the
        // screen showed over the seconds scrolled.
        fps: perSecond(
          'fps',
          (s) => (Number(s.fps) * Number(s.scroll_ms)) / 1000,
        ),
        cpuMsPerSwipe:
          cpu.length > 0
            ? sum(cpu.map((s) => Number(s.cpu_ms))) / cpu.length
            : undefined,
        memoryMb: number(last.memory_mb),
        thermalState: first.thermal_state,
        batteryPercent: number(first.battery_percent ?? ''),
        charging: boolean(first.charging),
      },
    ];
  });
};

/** One scroll session: AngularLynx and one other app, launched in turn. */
export type ScrollSession = {
  readonly id: string;
  readonly rival: string;
  readonly runs: readonly ScrollRun[];
};

/**
 * Fails the website's build when the scroll CSVs were measured two ways. One
 * without a `swiped` column (ios_scroll.py) is from before the UI test swiped
 * the screen rather than the app (#1644), and its CPU time and memory count
 * XCTest's own reads of the app, far more in some apps than in others. The
 * charts and verdicts set every session side by side, so one app measured
 * again would look faster than the rest for that alone: replace every scroll
 * CSV together. It goes by the rows, so a CSV with only its header (a session
 * whose every run failed) has no method to clash with the others'.
 */
const requireOneScrollMethod = (files: readonly string[]): void => {
  const holding = (swipedScreen: boolean) =>
    files.filter((file) =>
      parseCsv<'swiped'>(scrollFiles(file) as string).some(
        (row) => Boolean(row.swiped) === swipedScreen,
      ),
    );
  const screen = holding(true);
  const app = holding(false);
  if (screen.length > 0 && app.length > 0) {
    throw new Error(
      `benchmarks/results/ios: ${screen.join(', ')} swiped the screen, but ${app.join(', ')} swiped the app, so their CPU and memory don't compare. Measure those apps again too, or keep the new CSVs in their session's folder.`,
    );
  }
};
requireOneScrollMethod(scrollFiles.keys());

export const SCROLL_SESSIONS: readonly ScrollSession[] = scrollFiles
  .keys()
  .map((file) => {
    const id = file.replace(/^\.\/scroll-|\.csv$/g, '');
    const runs = readScrollRuns(scrollFiles(file) as string, id);
    const rival = runs.find((run) => run.app !== 'angular-lynx')?.app ?? '';
    return { id, rival, runs };
  })
  .sort(
    (a, b) =>
      Object.keys(APPS).indexOf(a.rival) - Object.keys(APPS).indexOf(b.rival) ||
      b.id.localeCompare(a.id),
  );

/**
 * Every CSV of scrolling with the app's thread busy
 * (`harness/ios_session.py`'s `blank` measure).
 */
const busyFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/blank-.*\.csv$/ },
);

/**
 * The Pokédex a run scrolled: `idle`, `busy` from fully drawn on, or busy from
 * the `busy-launch` itself (benchmarks/SPEC.md, "Busy Pokédex").
 */
export type BusyVariant = 'idle' | 'busy' | 'busy-launch';

/** One launch and its swipes, with what the probe saw of the list. */
export type BusyRun = {
  readonly app: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  readonly run: number;
  readonly swipes: number;
  /** Milliseconds any of the list was blank, per swipe. */
  readonly blankMs?: number;
  /** The most of the list's height blank at once in any swipe, in percent. */
  readonly blankMaxPct?: number;
  /** Milliseconds of hitches per second of scrolling, Apple's ratio. */
  readonly hitchRatio?: number;
  /** From the process starting to the first frame with a row in it. */
  readonly firstRowMs?: number;
};

/** One session's runs of a variant: AngularLynx and one other app. */
export type BusySession = {
  readonly id: string;
  readonly variant: BusyVariant;
  readonly rival: string;
  readonly runs: readonly BusyRun[];
};

const readBusyRuns = (text: string): BusyRun[] => {
  const rows = parseCsv<
    | 'app'
    | 'timestamp'
    | 'device'
    | 'os_build'
    | 'run'
    | 'scroll_ms'
    | 'hitch_ms'
    | 'blank_ms'
    | 'blank_max_pct'
    | 'first_row_ms'
  >(text);
  const runs = new Map<string, typeof rows>();
  for (const row of rows) {
    // As in readScrollRuns: a launch's swipes share its timestamp.
    const key = `${row.app} ${row.run} ${row.timestamp}`;
    runs.set(key, [...(runs.get(key) ?? []), row]);
  }
  return [...runs.values()].map((swipes) => {
    const [first] = swipes;
    // Empty where the probe can't see an app's rows (Flutter's), which isn't
    // a list that was never blank.
    const blank = swipes.flatMap((swipe) => number(swipe.blank_ms) ?? []);
    // The launch's hitches over its scrolling, as in readScrollRuns.
    const timed = swipes.filter((swipe) => swipe.scroll_ms && swipe.hitch_ms);
    const seconds = sum(timed.map((s) => Number(s.scroll_ms))) / 1000;
    const most = swipes.flatMap((swipe) => number(swipe.blank_max_pct) ?? []);
    return {
      app: first.app,
      timestamp: first.timestamp,
      device: first.device,
      osBuild: first.os_build,
      run: Number(first.run),
      swipes: swipes.length,
      blankMs: blank.length > 0 ? sum(blank) / blank.length : undefined,
      blankMaxPct: most.length > 0 ? Math.max(...most) : undefined,
      hitchRatio:
        timed.length > 0
          ? sum(timed.map((s) => Number(s.hitch_ms))) / seconds
          : undefined,
      firstRowMs: number(first.first_row_ms),
    };
  });
};

export const BUSY_SESSIONS: readonly BusySession[] = busyFiles
  .keys()
  .flatMap((file) => {
    // blank-<variant>-<date>-<rival>.csv; the rival's name can hold dashes.
    const match =
      /^\.\/blank-(idle|busy-launch|busy)-(\d{4}-\d{2}-\d{2}-(.+))\.csv$/.exec(
        file,
      );
    if (!match) return [];
    const [, variant, id, rival] = match;
    const runs = readBusyRuns(busyFiles(file) as string);
    // The harness writes a CSV's header before its first run, so a session
    // that measured nothing leaves one, which has no panel to draw.
    if (runs.length === 0) return [];
    return [{ id, variant: variant as BusyVariant, rival, runs }];
  })
  .sort(
    (a, b) =>
      Object.keys(APPS).indexOf(a.rival) - Object.keys(APPS).indexOf(b.rival) ||
      b.id.localeCompare(a.id),
  );

const tapFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/(tap|update|busy|first-tap)-.*\.csv$/ },
);

export type TapBench = 'tap' | 'update' | 'busy' | 'first-tap';

/**
 * One tap (or, for the first tap, one launch), one CSV row. Every time is in
 * milliseconds.
 */
export type Tap = {
  readonly app: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  /** The update screen's button: 0 one row, 1 every 10th, 2 every row. */
  readonly button?: number;
  /** From the touch reaching the app to the frame that shows the change. */
  readonly frameMs?: number;
  /** The busy screen: frames its box stood still in the half second after the touch. */
  readonly stalledFrames?: number;
  /** The busy screen: the same, in the half second before the touch. */
  readonly idleStalledFrames?: number;
  /** The busy screen: the longest the box stood still after the touch. */
  readonly longestStallMs?: number;
  /** The first tap: from the process starting to the first change a tap made. */
  readonly firstChangeMs?: number;
  /** The first tap: from the process starting to fully drawn. */
  readonly fullyDrawnMs?: number;
  /** The first tap: taps the app didn't answer before it. */
  readonly tapsBefore?: number;
};

/** One tap session: a benchmark, AngularLynx and one other app, tapped in turn. */
export type TapSession = {
  readonly bench: TapBench;
  readonly date: string;
  readonly rival: string;
  readonly taps: readonly Tap[];
};

/** One tap CSV's rows, the iPhone's or the Android phone's: the columns are the same. */
export const readTaps = (text: string): Tap[] =>
  parseCsv<
    | 'app'
    | 'timestamp'
    | 'device'
    | 'os_build'
    | 'button'
    | 'frame_ms'
    | 'stalled_frames'
    | 'idle_stalled_frames'
    | 'longest_stall_ms'
    | 'first_change_ms'
    | 'fully_drawn_ms'
    | 'taps_before'
    | 'error'
  >(text)
    // A run the harness couldn't measure is in the CSV with its error,
    // and has no taps to show.
    .filter((row) => !row.error)
    .map((row) => ({
      app: row.app,
      timestamp: row.timestamp,
      device: row.device,
      osBuild: row.os_build,
      button: number(row.button ?? ''),
      frameMs: number(row.frame_ms ?? ''),
      stalledFrames: number(row.stalled_frames ?? ''),
      idleStalledFrames: number(row.idle_stalled_frames ?? ''),
      longestStallMs: number(row.longest_stall_ms ?? ''),
      firstChangeMs: number(row.first_change_ms ?? ''),
      fullyDrawnMs: number(row.fully_drawn_ms ?? ''),
      tapsBefore: number(row.taps_before ?? ''),
    }));

export const TAP_SESSIONS: readonly TapSession[] = tapFiles
  .keys()
  .flatMap((file) => {
    // <bench>-<date>-<rival>.csv; the rival's name can hold dashes.
    const match =
      /^\.\/(tap|update|busy|first-tap)-(\d{4}-\d{2}-\d{2})-(.+)\.csv$/.exec(
        file,
      );
    if (!match) return [];
    const [, bench, date, rival] = match;
    const taps = readTaps(tapFiles(file) as string);
    return [{ bench: bench as TapBench, date, rival, taps }];
  });

/** Every CSV of Angular Native's 1,000-row benchmark (`ios_session.py`'s `rows`). */
const rowsFiles = import.meta.webpackContext(
  '../../../../../benchmarks/results/ios',
  { recursive: false, regExp: /^\.\/rows-.*\.csv$/ },
);

/**
 * The rows screen's steps, in the order it takes them, each with the name
 * the page gives it.
 */
export const ROWS_STEPS = [
  ['mount', 'Mount 1,000 rows'],
  ['replace', 'Replace 1,000'],
  ['update10th', 'Update every 10th'],
  ['select', 'Select a row'],
  ['label1', 'Change one label'],
  ['swap', 'Swap two rows'],
  ['remove', 'Remove a row'],
  ['append', 'Append 1,000'],
  ['clear', 'Clear'],
] as const;

export type RowsPhase = (typeof ROWS_STEPS)[number][0];

/** One step of one launch of the rows screen, one CSV row. Times in ms. */
export type RowsStep = {
  readonly app: string;
  readonly timestamp: string;
  readonly device: string;
  readonly osBuild: string;
  readonly run: number;
  readonly phase: RowsPhase;
  /** From the step's start to the commit that hands native its changes. */
  readonly phaseMs: number;
  /** The step's time outside the native calls the instrument wraps. */
  readonly rendererMs?: number;
  /** The step's time inside them. */
  readonly nativeMs?: number;
  /** How many native calls the step made. */
  readonly nativeCalls?: number;
  readonly thermalState: string;
  readonly batteryPercent?: number;
  readonly charging?: boolean;
};

/**
 * One rows session: AngularLynx and the app whose benchmark it is, launched
 * in turn, every step of every launch.
 */
export type RowsSession = {
  /** The CSV's date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly rival: string;
  readonly steps: readonly RowsStep[];
};

const ROWS_PHASES: readonly string[] = ROWS_STEPS.map(([phase]) => phase);

export const ROWS_SESSIONS: readonly RowsSession[] = rowsFiles
  .keys()
  .flatMap((file) => {
    // rows-<date>-<rival>.csv; the rival's name can hold dashes.
    const match = /^\.\/rows-(\d{4}-\d{2}-\d{2})-(.+)\.csv$/.exec(file);
    if (!match) return [];
    const [, date, rival] = match;
    const steps = parseCsv<
      | 'app'
      | 'timestamp'
      | 'device'
      | 'os_build'
      | 'run'
      | 'phase'
      | 'phase_ms'
      | 'renderer_ms'
      | 'native_ms'
      | 'native_calls'
      | 'thermal_state'
      | 'battery_percent'
      | 'charging'
    >(rowsFiles(file) as string)
      // A step the page doesn't name, from a later version of the screen,
      // has no row to go in.
      .filter((row) => ROWS_PHASES.includes(row.phase) && row.phase_ms !== '')
      .map((row) => ({
        app: row.app,
        timestamp: row.timestamp,
        device: row.device,
        osBuild: row.os_build,
        run: Number(row.run),
        phase: row.phase as RowsPhase,
        phaseMs: Number(row.phase_ms),
        rendererMs: number(row.renderer_ms ?? ''),
        nativeMs: number(row.native_ms ?? ''),
        nativeCalls: number(row.native_calls ?? ''),
        thermalState: row.thermal_state,
        batteryPercent: number(row.battery_percent ?? ''),
        charging: boolean(row.charging),
      }));
    return [{ date, rival, steps }];
  })
  // The newest session first.
  .sort((a, b) => b.date.localeCompare(a.date));
