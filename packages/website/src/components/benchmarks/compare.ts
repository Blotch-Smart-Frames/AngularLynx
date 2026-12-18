/**
 * The page's summary: each other app's newest result beside AngularLynx's
 * from the same session, one median each, with the phone's conditions.
 * Everything here is worked out from the CSVs, so a new session replaces an
 * app's row by itself.
 */

import {
  APPS,
  deviceName,
  type Launch,
  MEMORY_SESSIONS,
  MOUNTS,
  percentile,
  runKey,
  SCROLL_SESSIONS,
  type ScrollRun,
  SESSIONS,
} from './data';

/**
 * Sessions from this day on ran AngularLynx as it is now. The November ones
 * ran its master of their day, from before it got about three times as fast
 * at building screens, so the summary marks them.
 */
export const CURRENT_SINCE = '2026-12-15';

/**
 * What the summary compares: launching, memory after launch, a screen of
 * 5,000 elements, or scrolling.
 */
export type Measure =
  | 'launch'
  | 'memory'
  | 'view'
  | 'text'
  | 'image'
  | 'scroll';

/**
 * Within this fraction of each other, two numbers count as the same: a
 * verdict says "about the same", and two sessions' AngularLynx agree.
 */
export const SAME = 0.05;

/** How many elements the summary's big screens have: the larger of the two sizes. */
export const MOUNT_COUNT = 5000;

/** What the phone was like through a session, in a few words each. */
export type Conditions = {
  /** "16 Dec 2026", or a range. */
  readonly date: string;
  readonly device: string;
  readonly osBuild: string;
  /** "100%" or "89–98%", empty when the CSV has no battery. */
  readonly battery: string;
  readonly charging: 'yes' | 'no' | 'partly' | 'unknown';
  /** iOS called the phone warmer than nominal for some of the runs. */
  readonly warm: boolean;
};

/** One other app beside AngularLynx, from the same session. */
export type ComparisonRow = {
  readonly rival: string;
  /** The session's date, `YYYY-MM-DD`. */
  readonly date: string;
  /** AngularLynx's median. */
  readonly ours: number;
  /** The other app's median. */
  readonly theirs: number;
  /** How many runs each median is of: AngularLynx's, then the other app's. */
  readonly runs: readonly [number, number];
  /**
   * AngularLynx's runs, as one string. Rows with the same key came from one
   * session that measured every app, so they share one AngularLynx.
   */
  readonly oursKey: string;
  /** Through the session, both apps' runs. */
  readonly conditions: Conditions;
  /** Through AngularLynx's runs alone. */
  readonly oursConditions: Conditions;
  /**
   * Through the other app's runs alone. When rows share one AngularLynx,
   * each app's own turns can still differ in battery, charging or heat.
   */
  readonly theirsConditions: Conditions;
  /** The session ran AngularLynx as it is now (see {@link CURRENT_SINCE}). */
  readonly current: boolean;
  /** The phone through every run of the session, both apps', to describe sessions that share AngularLynx's runs. */
  readonly states: readonly PhoneState[];
};

export type Comparison = {
  readonly rows: readonly ComparisonRow[];
  /**
   * Every row's AngularLynx is the same runs: one session measured every
   * app, so the summary shows AngularLynx once.
   */
  readonly shared: boolean;
};

/** The few things each kind of run says about the phone. */
export type PhoneState = {
  readonly device: string;
  readonly osBuild: string;
  readonly timestamp: string;
  readonly batteryPercent?: number;
  readonly charging?: boolean;
  readonly thermalState: string;
};

const formatDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** "17 Nov 2026", or a range when the runs span days: "27–28 Nov 2026". */
export const dateRange = (timestamps: readonly string[]): string => {
  const days = [...new Set(timestamps.map((t) => t.slice(0, 10)))].sort();
  if (days.length === 0) return '';
  const first = days[0];
  const last = days.at(-1)!;
  if (first === last) return formatDay(first);
  return first.slice(0, 7) === last.slice(0, 7)
    ? `${Number(first.slice(8))}–${formatDay(last)}`
    : `${formatDay(first)} to ${formatDay(last)}`;
};

export const conditionsOf = (runs: readonly PhoneState[]): Conditions => {
  const unique = <T>(values: readonly T[]) => [...new Set(values)];
  const battery = runs.flatMap((run) =>
    run.batteryPercent === undefined ? [] : [run.batteryPercent],
  );
  const low = Math.min(...battery);
  const high = Math.max(...battery);
  const charging = unique(runs.map((run) => run.charging));
  return {
    date: dateRange(runs.map((run) => run.timestamp)),
    device: unique(runs.map((run) => deviceName(run.device))).join(', '),
    osBuild: unique(runs.map((run) => run.osBuild)).join(', '),
    battery:
      battery.length === 0 ? '' : low === high ? `${low}%` : `${low}–${high}%`,
    charging: charging.includes(undefined)
      ? 'unknown'
      : charging.length > 1
        ? 'partly'
        : charging[0]
          ? 'yes'
          : 'no',
    // The harness writes each reading it took, such as "Fair/Nominal" when
    // the state changed during the run.
    warm: runs.some((run) => /Fair|Serious|Critical/.test(run.thermalState)),
  };
};

/** The other apps in the order apps.json lists them, AngularLynx left out. */
const RIVAL_ORDER = Object.keys(APPS).filter((app) => app !== 'angular-lynx');

/**
 * One row per other app, from its newest session that measured both apps,
 * current sessions first. `sessions` lists each app's sessions newest first.
 */
const rowsOf = <Run extends PhoneState & { readonly app: string }>(
  sessions: readonly {
    readonly rival: string;
    readonly date: string;
    readonly runs: readonly Run[];
  }[],
  value: (run: Run) => number | undefined,
): Comparison => {
  const rowOf = (
    rival: string,
    session: (typeof sessions)[number],
  ): ComparisonRow | undefined => {
    const values = (app: string) =>
      session.runs.flatMap((run) => {
        const v = run.app === app ? value(run) : undefined;
        return v === undefined ? [] : [v];
      });
    const ours = values('angular-lynx');
    const theirs = values(rival);
    if (ours.length === 0 || theirs.length === 0) return undefined;
    return {
      rival,
      date: session.date,
      ours: percentile(ours, 0.5),
      theirs: percentile(theirs, 0.5),
      runs: [ours.length, theirs.length],
      oursKey: session.runs
        .filter((run) => run.app === 'angular-lynx' && value(run) !== undefined)
        .map((run) => run.timestamp)
        .sort()
        .join(),
      conditions: conditionsOf(session.runs),
      oursConditions: conditionsOf(
        session.runs.filter((run) => run.app === 'angular-lynx'),
      ),
      theirsConditions: conditionsOf(
        session.runs.filter((run) => run.app === rival),
      ),
      current: session.date >= CURRENT_SINCE,
      states: session.runs,
    };
  };
  const rows = RIVAL_ORDER.flatMap((rival) => {
    // A session whose runs all failed still writes its CSV (the harness
    // records a failed run as a row without a time), so the newest file can
    // have nothing to compare. Fall back to the newest one that does, rather
    // than drop the app from the summary; every session stays in the
    // detailed charts below it.
    for (const session of sessions) {
      if (session.rival !== rival) continue;
      const row = rowOf(rival, session);
      if (row) return [row];
    }
    return [];
  }).sort((a, b) => Number(b.current) - Number(a.current));
  return {
    rows,
    shared:
      rows.length > 1 && rows.every((row) => row.oursKey === rows[0].oursKey),
  };
};

/**
 * Launched again, right after the app's own last launch: the case the page
 * leads with, and the only one a session of every app measures.
 */
const fullyDrawnAgain = (launch: Launch) =>
  launch.condition === 'again' ? launch.fullyDrawnMs : undefined;

const byNewest = <Session extends { readonly date: string }>(
  sessions: readonly Session[],
) => [...sessions].sort((a, b) => b.date.localeCompare(a.date));

/**
 * What a measure counts for some apps beyond their own process, each a
 * clause for the page's sentence. A WKWebView runs and draws its page in
 * WebKit's own processes, so Ionic Angular's memory adds those to its app's
 * (see `MEMORY_SESSIONS`). An app listed for memory is charted only from a
 * memory session: its launch sessions' reading is its app's process alone.
 */
export const ALSO_COUNTED: Partial<
  Record<Measure, Readonly<Record<string, string>>>
> = {
  memory: {
    'ionic-angular':
      'the WebKit processes that run and draw its page are counted with its app',
  },
};

/** Each other app's newest result for one measure, beside AngularLynx's. */
export const compare = (measure: Measure): Comparison => {
  switch (measure) {
    case 'launch':
      return rowsOf(
        byNewest(
          SESSIONS.map((session) => ({
            rival: session.rival,
            date: session.id.slice(0, 10),
            runs: session.launches,
          })),
        ),
        fullyDrawnAgain,
      );
    case 'memory':
      return rowsOf(
        byNewest(
          [
            ...MEMORY_SESSIONS,
            ...SESSIONS.filter(
              (session) =>
                // Its own process is a third of what a web view app takes
                // (Ionic Angular's alone is 15 MB), so without a memory
                // session it isn't charted rather than shown as a total.
                !(session.rival in (ALSO_COUNTED.memory ?? {})) &&
                !MEMORY_SESSIONS.some((other) => other.rival === session.rival),
            ),
          ].map((session) => ({
            rival: session.rival,
            date: session.id.slice(0, 10),
            runs: session.launches,
          })),
        ),
        // Every measured launch: memory barely moves with what ran before.
        (launch: Launch) =>
          launch.condition === 'first' ? undefined : launch.memoryMb,
      );
    case 'scroll':
      return rowsOf(
        byNewest(
          SCROLL_SESSIONS.map((session) => ({
            rival: session.rival,
            date: session.id.slice(0, 10),
            runs: session.runs,
          })),
        ),
        (run: ScrollRun) => run.cpuMsPerSwipe,
      );
    default:
      return rowsOf(
        byNewest(
          MOUNTS.filter(
            (mount) => mount.kind === measure && mount.count === MOUNT_COUNT,
          ).map((mount) => ({
            rival: mount.rival,
            date: mount.date,
            runs: mount.launches,
          })),
        ),
        fullyDrawnAgain,
      );
  }
};

/**
 * The other app's time over AngularLynx's from the same session: under 1 it
 * was sooner (or, scrolling, used less CPU), over 1 later.
 */
export const ratioOf = (row: ComparisonRow): number => row.theirs / row.ours;

/**
 * One measure as one chart: AngularLynx drawn once, and every other app
 * beside it, in the order they compare with AngularLynx.
 */
export type Chart = {
  /**
   * AngularLynx's runs that the chart draws: the session that measured the
   * most of its other apps, the newest of those tied (see
   * {@link ComparisonRow.oursKey}).
   */
  readonly key: string;
  /** AngularLynx's median in that session. */
  readonly ours: number;
  /**
   * Every other app, the one furthest ahead of AngularLynx first. A row
   * whose `oursKey` isn't the chart's was measured in another session, with
   * an AngularLynx of its own. When that AngularLynx took a different time
   * ({@link isApart}), the row's bar compares only with its `ours`.
   */
  readonly rows: readonly ComparisonRow[];
};

/**
 * Sessions differ by tens of milliseconds, and their method can too (the
 * December sessions before the 18th recorded each launch with Instruments,
 * which slows every app), so one AngularLynx bar can't stand for every
 * session. The chart draws the one shared by the most apps, and every other
 * app still compares with AngularLynx from its own session.
 */
export const chartOf = (rows: readonly ComparisonRow[]): Chart | undefined => {
  // Map.groupBy is ES2024, past the website's lib.
  const groups = new Map<string, ComparisonRow[]>();
  for (const row of rows)
    groups.set(row.oursKey, [...(groups.get(row.oursKey) ?? []), row]);
  const [largest] = [...groups.values()].sort(
    (a, b) => b.length - a.length || b[0].date.localeCompare(a[0].date),
  );
  if (!largest) return undefined;
  return {
    key: largest[0].oursKey,
    ours: largest[0].ours,
    rows: [...rows].sort((a, b) => ratioOf(a) - ratioOf(b)),
  };
};

/**
 * Whether a row's bar can't stand beside the chart's AngularLynx: it came
 * from another session, whose AngularLynx took a different time. Where the
 * two sessions' AngularLynx agree (as every screen of 5,000 elements and
 * every memory reading do), the bars compare as they are.
 */
export const isApart = (chart: Chart, row: ComparisonRow): boolean =>
  row.oursKey !== chart.key && Math.abs(row.ours / chart.ours - 1) >= SAME;

/** Every launch in the results, each counted once (see {@link runKey}). */
export const countRuns = (
  runs: readonly Parameters<typeof runKey>[0][],
  app: string,
): number =>
  new Set(runs.filter((run) => run.app === app).map((run) => runKey(run))).size;
