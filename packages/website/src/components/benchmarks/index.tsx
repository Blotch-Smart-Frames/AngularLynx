import {
  APPS,
  APP_ORDER,
  BUSY_SESSIONS,
  type BusyVariant,
  deviceName,
  LAUNCHES,
  MOUNTS,
  percentile,
  ROWS_SESSIONS,
  ROWS_STEPS,
  type RowsPhase,
  type RowsSession,
  type RowsStep,
  SCROLL_SESSIONS,
  SESSIONS,
  SIZES,
  type Tap,
  type TapBench,
  type TapSession,
  TAP_SESSIONS,
  runKey,
  uniqueRuns,
} from './data';
import { countRuns } from './compare';
import { launchPoints, type Metric, MetricChart } from './metric-chart';
import styles from './index.module.scss';

export {
  AndroidBusyTapTable,
  AndroidCharts,
  AndroidMountTable,
  AndroidScrollTable,
  AndroidTapTable,
} from './android';
export { Accordion, Comparison, SessionTable } from './comparison';

/**
 * "17 Nov 2026", or a range when the runs span days.
 */
const dateRange = (timestamps: readonly string[]): string => {
  const days = [...new Set(timestamps.map((t) => t.slice(0, 10)))].sort();
  const format = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return days.length > 1
    ? `${format(days[0])} to ${format(days.at(-1)!)}`
    : format(days[0]);
};

/**
 * "ReactLynx", or "Angular Native, Ionic Angular and Flutter".
 */
const names = (apps: readonly string[]) => {
  const labels = apps.map((app) => APPS[app]?.label ?? app);
  return labels.length <= 1
    ? labels.join('')
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
};

/**
 * The sessions as panels: one per sitting of the harness. A session of every
 * app (`harness/ios_session.py`) writes one CSV per other app, each with the
 * same AngularLynx runs, so its CSVs make one panel with every app in it and
 * AngularLynx's runs once, rather than a panel per app repeating them.
 */
const panelsOf = <Run extends Parameters<typeof runKey>[0]>(
  sessions: readonly {
    readonly id: string;
    readonly rival: string;
    readonly runs: readonly Run[];
  }[],
): { id: string; rivals: string[]; runs: Run[] }[] => {
  const panels = new Map<
    string,
    { id: string; rivals: string[]; runs: Run[] }
  >();
  for (const session of sessions) {
    const ours = session.runs
      .filter((run) => run.app === 'angular-lynx')
      .map(runKey)
      .sort()
      .join();
    // A session without AngularLynx's runs is its own panel.
    const key = ours || session.id;
    const panel = panels.get(key);
    if (panel) {
      panel.rivals.push(session.rival);
      panel.runs = uniqueRuns([...panel.runs, ...session.runs]);
    } else {
      panels.set(key, {
        id: session.id,
        rivals: [session.rival],
        runs: [...session.runs],
      });
    }
  }
  return [...panels.values()];
};

/**
 * Where and when the runs were made, said under every chart.
 */
const Caption = () => {
  const devices = [
    ...new Set(LAUNCHES.map((launch) => deviceName(launch.device))),
  ];
  const builds = [...new Set(LAUNCHES.map((launch) => launch.osBuild))];
  // Each launch once: a session of every app puts AngularLynx's launches in
  // every other app's CSV.
  const runs = APP_ORDER.map(
    (app) => `${APPS[app].label} ${countRuns(LAUNCHES, app)}`,
  );
  return (
    <p className={styles['caption']}>
      {devices.join(', ')}, iOS {builds.join(', ')},{' '}
      {dateRange(LAUNCHES.map((l) => l.timestamp))}. Launches per app:{' '}
      {runs.join(', ')}. Each panel is one session, the apps launched in turn.
      "Again" is a launch right after the app's own last one, when iOS still has
      its files in memory; "after the other" follows the other app's launch.
      Release builds, recorded with Instruments' App Launch template, or timed
      by the app itself in a session of every app.{' '}
      <a href="/guide/benchmarks#method">How we measured</a>
    </p>
  );
};

/**
 * One panel per session, its other apps beside AngularLynx from the same
 * session, all on one axis so the panels compare too.
 */
const SessionCharts = ({
  metric,
  unit,
  axisLabel,
}: {
  readonly metric: Metric;
  readonly unit: string;
  readonly axisLabel: string;
}) => {
  const values = LAUNCHES.flatMap((launch) =>
    launch[metric] === undefined ? [] : [launch[metric]],
  );
  // Round the axis up to a whole step: 50 ms, or 10 MB.
  const step = unit === 'ms' ? 50 : 10;
  const xMax = Math.ceil(Math.max(...values, step) / step) * step;
  return (
    <div className={styles['sessions']}>
      {panelsOf(
        SESSIONS.map((session) => ({ ...session, runs: session.launches })),
      ).map((panel) => (
        <div key={panel.id}>
          <p className={styles['session']}>With {names(panel.rivals)}</p>
          <MetricChart
            {...launchPoints(panel.runs, metric, [
              'angular-lynx',
              ...panel.rivals,
            ])}
            unit={unit}
            axisLabel={axisLabel}
            xMax={xMax}
          />
        </div>
      ))}
    </div>
  );
};

/** The launch charts: fully drawn, first frame and memory. */
export const LaunchCharts = () => (
  <div className={styles['charts']}>
    <figure className={styles['figure']}>
      <figcaption className={styles['title']}>Time to fully drawn</figcaption>
      <p className={styles['summary']}>
        From the tap to the first page of the list on screen, its data loaded
        from a server on the local network. Lower is better.
      </p>
      <SessionCharts
        metric="fullyDrawnMs"
        unit="ms"
        axisLabel="Milliseconds from launch"
      />
    </figure>
    <figure className={styles['figure']}>
      <figcaption className={styles['title']}>Time to first frame</figcaption>
      <p className={styles['summary']}>
        From the tap to the app's first frame, which is its launch screen. Lower
        is better.
      </p>
      <SessionCharts
        metric="firstFrameMs"
        unit="ms"
        axisLabel="Milliseconds from launch"
      />
    </figure>
    <figure className={styles['figure']}>
      <figcaption className={styles['title']}>Memory</figcaption>
      <p className={styles['summary']}>
        The app's footprint, what iOS counts against its memory limit, about
        seven seconds after launch, with the first page and its images loaded.
        Lower is better.
      </p>
      <SessionCharts metric="memoryMb" unit="MB" axisLabel="Megabytes" />
    </figure>
    <Caption />
  </div>
);

/** Each app's release build, as a table: two numbers per app need no chart. */
export const SizeTable = () => (
  <table>
    <thead>
      <tr>
        <th>App</th>
        <th>Installed</th>
        <th>Download (zipped)</th>
      </tr>
    </thead>
    <tbody>
      {SIZES.map((size) => (
        <tr key={size.app}>
          <td>{APPS[size.app]?.label ?? size.app}</td>
          <td>{size.installedMb.toFixed(1)} MB</td>
          <td>{size.downloadMb.toFixed(1)} MB</td>
        </tr>
      ))}
    </tbody>
  </table>
);

/** The versions each app ran, for the methodology page. */
export const VersionTable = () => (
  <table>
    <thead>
      <tr>
        <th>App</th>
        <th>What it is</th>
        <th>Versions</th>
      </tr>
    </thead>
    <tbody>
      {Object.entries(APPS).map(([app, info]) => (
        <tr key={app}>
          <td>{info.label}</td>
          <td>{info.notes}</td>
          <td>{info.versions}</td>
        </tr>
      ))}
    </tbody>
  </table>
);

const KIND_NAMES = { view: 'views', text: 'texts', image: 'images' } as const;

/**
 * The mount benchmark: a screen of N views, texts or images, from the
 * process starting to the app reporting it drawn. Each row is one session, so
 * AngularLynx and the other app sit side by side.
 */
export const MountTable = () => {
  if (MOUNTS.length === 0) return null;
  const median = (
    session: (typeof MOUNTS)[number],
    app: string,
    condition: 'again' | 'afterOther',
  ) => {
    const values = session.launches
      .filter(
        (launch) =>
          launch.app === app &&
          launch.condition === condition &&
          launch.fullyDrawnMs !== undefined,
      )
      .map((launch) => launch.fullyDrawnMs!);
    return values.length > 0
      ? `${Math.round(percentile(values, 0.5)).toLocaleString('en-US')} ms`
      : '–';
  };
  return (
    <table>
      <thead>
        <tr>
          <th rowSpan={2}>Screen</th>
          <th rowSpan={2}>Other app</th>
          <th colSpan={2}>Launched again</th>
          <th colSpan={2}>After the other app</th>
        </tr>
        <tr>
          <th>AngularLynx</th>
          <th>Other app</th>
          <th>AngularLynx</th>
          <th>Other app</th>
        </tr>
      </thead>
      <tbody>
        {MOUNTS.map((session) => (
          <tr key={`${session.kind}-${session.count}-${session.rival}`}>
            <td>
              {session.count.toLocaleString('en-US')} {KIND_NAMES[session.kind]}
            </td>
            <td>{APPS[session.rival]?.label ?? session.rival}</td>
            <td>{median(session, 'angular-lynx', 'again')}</td>
            <td>{median(session, session.rival, 'again')}</td>
            <td>{median(session, 'angular-lynx', 'afterOther')}</td>
            <td>{median(session, session.rival, 'afterOther')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

type ScrollMetric = 'hitchRatio' | 'fps' | 'cpuMsPerSwipe' | 'memoryMb';

/**
 * One panel per scroll session, its other apps beside AngularLynx, a dot per
 * launch (its ten swipes added up), all panels on one axis.
 */
const ScrollSessionCharts = ({
  metric,
  unit,
  axisLabel,
  step,
}: {
  readonly metric: ScrollMetric;
  readonly unit: string;
  readonly axisLabel: string;
  /** The axis is rounded up to a whole one of these. */
  readonly step: number;
}) => {
  const values = SCROLL_SESSIONS.flatMap((session) =>
    session.runs.flatMap((run) =>
      run[metric] === undefined ? [] : [run[metric]],
    ),
  );
  const xMax = Math.ceil(Math.max(...values, step) / step) * step;
  return (
    <div className={styles['sessions']}>
      {panelsOf(SCROLL_SESSIONS).map((panel) => {
        const order = ['angular-lynx', ...panel.rivals];
        return (
          <div key={panel.id}>
            <p className={styles['session']}>With {names(panel.rivals)}</p>
            <MetricChart
              points={panel.runs.flatMap((run) => {
                const value = run[metric];
                return value === undefined
                  ? []
                  : [
                      {
                        app: run.app,
                        label: APPS[run.app]?.label ?? run.app,
                        value,
                        key: runKey(run),
                      },
                    ];
              })}
              labels={order.map((app) => APPS[app]?.label ?? app)}
              unit={unit}
              axisLabel={axisLabel}
              xMax={xMax}
            />
          </div>
        );
      })}
    </div>
  );
};

/**
 * Where and when the scroll runs were made, and how many.
 */
const ScrollCaption = () => {
  const runs = SCROLL_SESSIONS.flatMap((session) => session.runs);
  const devices = [...new Set(runs.map((run) => deviceName(run.device)))];
  const builds = [...new Set(runs.map((run) => run.osBuild))];
  const swipes = [...new Set(runs.map((run) => run.swipes))];
  // Every app in apps.json, not APP_ORDER, which lists only the apps with
  // launches: an app could have scroll runs alone.
  const perApp = Object.keys(APPS).flatMap((app) => {
    const count = countRuns(runs, app);
    return count > 0 ? [`${APPS[app].label} ${count}`] : [];
  });
  return (
    <p className={styles['caption']}>
      {devices.join(', ')}, iOS {builds.join(', ')},{' '}
      {dateRange(runs.map((run) => run.timestamp))}. Launches per app:{' '}
      {perApp.join(', ')}. Each launch swipes up the Pokédex fast, once
      unmeasured and then {swipes.join(' or ')} times measured by XCTest, from
      the finger landing to the list coming to rest. Each dot is one launch's
      swipes added up. Release builds.{' '}
      <a href="/guide/benchmarks#method">How we measured</a>
    </p>
  );
};

/**
 * One panel per session of a busy variant, a dot per launch.
 */
const BusySessionCharts = ({
  variant,
  metric,
  unit,
  axisLabel,
  step,
}: {
  readonly variant: BusyVariant;
  readonly metric: 'blankMs' | 'blankMaxPct' | 'hitchRatio' | 'firstRowMs';
  readonly unit: string;
  readonly axisLabel: string;
  /** The axis is rounded up to a whole one of these. */
  readonly step: number;
}) => {
  // Without the apps that don't have this metric (Flutter's rows can't be
  // seen, so it has no blank time), or a panel would name an app it doesn't
  // show.
  const sessions = BUSY_SESSIONS.filter(
    (session) =>
      session.variant === variant &&
      session.runs.some(
        (run) => run.app === session.rival && run[metric] !== undefined,
      ),
  );
  const values = sessions.flatMap((session) =>
    session.runs.flatMap((run) => run[metric] ?? []),
  );
  const xMax = Math.ceil(Math.max(...values, step) / step) * step;
  return (
    <div className={styles['sessions']}>
      {panelsOf(sessions).map((panel) => (
        <div key={panel.id}>
          <p className={styles['session']}>With {names(panel.rivals)}</p>
          <MetricChart
            points={panel.runs.flatMap((run) => {
              const value = run[metric];
              return value === undefined
                ? []
                : [
                    {
                      app: run.app,
                      label: APPS[run.app]?.label ?? run.app,
                      value,
                      key: runKey(run),
                    },
                  ];
            })}
            labels={['angular-lynx', ...panel.rivals].map(
              (app) => APPS[app]?.label ?? app,
            )}
            unit={unit}
            axisLabel={axisLabel}
            xMax={xMax}
          />
        </div>
      ))}
    </div>
  );
};

/**
 * Scrolling with each app's own thread busy: how long the list is blank, and
 * how soon a launch that's busy from the start shows a row.
 */
export const BusyCharts = () => {
  if (BUSY_SESSIONS.length === 0) return null;
  const runs = BUSY_SESSIONS.flatMap((session) => session.runs);
  const devices = [...new Set(runs.map((run) => deviceName(run.device)))];
  const builds = [...new Set(runs.map((run) => run.osBuild))];
  return (
    <div className={styles['charts']}>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          Blank list while the app is busy
        </figcaption>
        <p className={styles['summary']}>
          Milliseconds of a swipe with part of the list blank, a row not drawn
          yet. Lower is better.
        </p>
        <BusySessionCharts
          variant="busy"
          metric="blankMs"
          unit="ms"
          axisLabel="Blank milliseconds per swipe"
          step={50}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          Most of the list blank at once
        </figcaption>
        <p className={styles['summary']}>
          The biggest share of the list's height without a row, in any of a
          launch's swipes. Lower is better.
        </p>
        <BusySessionCharts
          variant="busy"
          metric="blankMaxPct"
          unit="%"
          axisLabel="Percent of the list's height"
          step={5}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          Hitches while the app is busy
        </figcaption>
        <p className={styles['summary']}>
          Milliseconds of hitches per second of scrolling. Under 5 is good, over
          10 is bad.
        </p>
        <BusySessionCharts
          variant="busy"
          metric="hitchRatio"
          unit="ms/s"
          axisLabel="Milliseconds of hitches per second"
          step={50}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          First row when the app is busy from launch
        </figcaption>
        <p className={styles['summary']}>
          From the process starting to the first frame with a row in it. Lower
          is better.
        </p>
        <BusySessionCharts
          variant="busy-launch"
          metric="firstRowMs"
          unit="ms"
          axisLabel="Milliseconds from launch"
          step={200}
        />
      </figure>
      <p className={styles['caption']}>
        {devices.join(', ')}, iOS {builds.join(', ')},{' '}
        {dateRange(runs.map((run) => run.timestamp))}. Each dot is one launch;
        the blank time is the mean of its swipes. Release builds.{' '}
        <a href="/guide/benchmarks#method">How we measured</a>
      </p>
    </div>
  );
};

/** The scroll charts: hitches, frame rate, CPU and memory. */
export const ScrollCharts = () => {
  if (SCROLL_SESSIONS.length === 0) return null;
  return (
    <div className={styles['charts']}>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>Hitches</figcaption>
        <p className={styles['summary']}>
          Milliseconds of frames that reached the screen late, per second of
          scrolling. Apple counts under 5 as good and over 10 as bad. Lower is
          better.
        </p>
        <ScrollSessionCharts
          metric="hitchRatio"
          unit="ms/s"
          axisLabel="Hitch milliseconds per second"
          step={5}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>Frame rate</figcaption>
        <p className={styles['summary']}>
          Frames the screen showed per second while the list moved, as Apple's
          scroll metric counts them. The iPhone 14 Pro's screen runs at up to
          120. Higher is better, except for React Native 0.88: its screen shows
          frames twice, and its list draws about 85 new ones a second, as every
          app's but Flutter's does.
        </p>
        <ScrollSessionCharts
          metric="fps"
          unit="fps"
          axisLabel="Frames per second"
          step={20}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>CPU</figcaption>
        <p className={styles['summary']}>
          The app's CPU time for one swipe, on every thread, while it builds the
          rows coming into view. Lower is better.
        </p>
        <ScrollSessionCharts
          metric="cpuMsPerSwipe"
          unit="ms"
          axisLabel="CPU milliseconds per swipe"
          step={50}
        />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          Memory after scrolling
        </figcaption>
        <p className={styles['summary']}>
          The app's footprint after the last swipe, with about 100 rows and
          their images loaded. Lower is better.
        </p>
        <ScrollSessionCharts
          metric="memoryMb"
          unit="MB"
          axisLabel="Megabytes"
          step={10}
        />
      </figure>
      <ScrollCaption />
    </div>
  );
};

/**
 * "42 / 58 ms": a median and its p90, or a dash with no values.
 */
const medianAndP90 = (values: readonly number[], unit = ' ms'): string =>
  values.length === 0
    ? '–'
    : `${Math.round(percentile(values, 0.5))} / ${Math.round(percentile(values, 0.9))}${unit}`;

const BUTTON_NAMES = ['1 row', 'Every 10th row', 'Every row'];

/**
 * The sessions of one tap benchmark, in the apps' order.
 */
const sessionsOf = (bench: TapBench) =>
  TAP_SESSIONS.filter((session) => session.bench === bench).sort(
    (a, b) =>
      Object.keys(APPS).indexOf(a.rival) - Object.keys(APPS).indexOf(b.rival),
  );

const valuesOf = (
  taps: readonly Tap[],
  app: string,
  value: (tap: Tap) => number | undefined,
  keep: (tap: Tap) => boolean = () => true,
) =>
  taps.flatMap((tap) => {
    const v = tap.app === app && keep(tap) ? value(tap) : undefined;
    return v === undefined ? [] : [v];
  });

/**
 * A tap benchmark as a table: each row one session, AngularLynx and the other
 * app side by side, as median / p90 of every tap the app answered, with how
 * many it answered and missed. The update screen has a row per button.
 */
export const TapTable = ({
  bench,
}: {
  readonly bench: 'tap' | 'update' | 'busy';
}) => {
  const sessions = sessionsOf(bench);
  if (sessions.length === 0) return null;
  // The update screen's taps split by button; the others' all in one row.
  const rows = sessions.flatMap(
    (session): { session: TapSession; name: string; button?: number }[] =>
      bench === 'update'
        ? BUTTON_NAMES.map((name, button) => ({ session, name, button }))
        : [{ session, name: '' }],
  );
  return (
    <table>
      <thead>
        <tr>
          <th>Other app</th>
          {bench === 'update' && <th>Button</th>}
          <th>AngularLynx</th>
          <th>Other app</th>
          {bench === 'busy' && <th>Frames held up, AngularLynx</th>}
          {bench === 'busy' && <th>Frames held up, other app</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ session, name, button }) => {
          const keep = (tap: Tap) =>
            button === undefined || tap.button === button;
          /**
           * Of the taps the app answered, how many those were and how many
           * it never answered, so the sample size shows and a tap with no
           * change on screen doesn't just drop out.
           */
          const frame = (app: string) => {
            const answered = valuesOf(
              session.taps,
              app,
              (tap) => tap.frameMs,
              keep,
            );
            const missed =
              session.taps.filter((tap) => tap.app === app && keep(tap))
                .length - answered.length;
            const counts =
              missed > 0
                ? `${answered.length} answered, ${missed} missed`
                : `${answered.length} taps`;
            return `${medianAndP90(answered)} (${counts})`;
          };
          const stalled = (app: string) =>
            medianAndP90(
              valuesOf(session.taps, app, (tap) => tap.stalledFrames),
              '',
            );
          return (
            <tr key={`${session.rival}-${session.date}-${name}`}>
              <td>{APPS[session.rival]?.label ?? session.rival}</td>
              {bench === 'update' && <td>{name}</td>}
              <td>{frame('angular-lynx')}</td>
              <td>{frame(session.rival)}</td>
              {bench === 'busy' && <td>{stalled('angular-lynx')}</td>}
              {bench === 'busy' && <td>{stalled(session.rival)}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

/**
 * The first tap after launch: from the process starting to the first change a
 * tap made, and how many taps the app didn't answer before it.
 */
export const FirstTapTable = () => {
  const sessions = sessionsOf('first-tap');
  if (sessions.length === 0) return null;
  return (
    <table>
      <thead>
        <tr>
          <th>App</th>
          <th>First tap answered</th>
          <th>Fully drawn</th>
          <th>Taps before it</th>
        </tr>
      </thead>
      <tbody>
        {sessions.flatMap((session) =>
          ['angular-lynx', session.rival].map((app) => (
            <tr key={`${session.rival}-${session.date}-${app}`}>
              <td>
                {APPS[app]?.label ?? app}
                {app === 'angular-lynx'
                  ? ` (with ${APPS[session.rival]?.label ?? session.rival})`
                  : ''}
              </td>
              <td>
                {medianAndP90(
                  valuesOf(session.taps, app, (tap) => tap.firstChangeMs),
                )}
              </td>
              <td>
                {medianAndP90(
                  valuesOf(session.taps, app, (tap) => tap.fullyDrawnMs),
                )}
              </td>
              <td>
                {medianAndP90(
                  valuesOf(session.taps, app, (tap) => tap.tapsBefore),
                  '',
                )}
              </td>
            </tr>
          )),
        )}
      </tbody>
    </table>
  );
};

/** Where and when the tap sessions ran, under the tap tables. */
export const TapCaption = () => {
  const taps = TAP_SESSIONS.flatMap((session) => session.taps);
  if (taps.length === 0) return null;
  const devices = [...new Set(taps.map((tap) => deviceName(tap.device)))];
  const builds = [...new Set(taps.map((tap) => tap.osBuild))];
  return (
    <p className={styles['caption']}>
      {devices.join(', ')}, iOS {builds.join(', ')},{' '}
      {dateRange(taps.map((tap) => tap.timestamp))}. Median / p90 of every tap
      the app answered, in milliseconds unless it says frames, with how many
      taps that was; a tap that never changed the screen is counted as missed.
      Each row is one session, the two apps launched in turn. Release builds.{' '}
      <a href="/guide/benchmarks#responding-to-a-tap">How we measured</a>
    </p>
  );
};

/** The rows screen's steps that build or replace all 1,000 rows. */
const BIG_STEPS: readonly RowsPhase[] = ['mount', 'replace', 'append'];

const STEP_NAMES = Object.fromEntries(ROWS_STEPS) as Record<RowsPhase, string>;

/**
 * "12.3", or "211" from 100 up, as the charts write a median.
 */
const decimals = (value: number) =>
  `${value < 100 ? value.toFixed(1) : Math.round(value)}`;

/**
 * One value of every launch's step, for one app.
 */
const stepValues = (
  steps: readonly RowsStep[],
  app: string,
  phase: RowsPhase,
  value: (step: RowsStep) => number | undefined,
) =>
  steps.flatMap((step) => {
    const v =
      step.app === app && step.phase === phase ? value(step) : undefined;
    return v === undefined ? [] : [v];
  });

/**
 * One chart of some of the rows screen's steps: a row per step and app, a dot
 * per launch, the median marked. The steps that build 1,000 rows take ten
 * times as long as the rest, so they get a chart of their own, and the small
 * steps' differences don't shrink to nothing on the big ones' axis.
 */
const RowsStepChart = ({
  session,
  phases,
  step,
}: {
  readonly session: RowsSession;
  readonly phases: readonly RowsPhase[];
  /** The axis is rounded up to a whole one of these. */
  readonly step: number;
}) => {
  const order = ['angular-lynx', session.rival];
  const label = (phase: RowsPhase, app: string) =>
    `${STEP_NAMES[phase]}, ${APPS[app]?.label ?? app}`;
  const steps = session.steps.filter((s) => phases.includes(s.phase));
  const xMax =
    Math.ceil(Math.max(...steps.map((s) => s.phaseMs), step) / step) * step;
  return (
    <MetricChart
      points={steps.map((s) => ({
        app: s.app,
        label: label(s.phase, s.app),
        value: s.phaseMs,
        key: `${s.app} ${s.timestamp} ${s.run} ${s.phase}`,
      }))}
      labels={phases.flatMap((phase) => order.map((app) => label(phase, app)))}
      unit="ms"
      axisLabel="Milliseconds to the step's commit"
      xMax={xMax}
    />
  );
};

/**
 * Where and when the rows sessions ran, and how many launches.
 */
const RowsCaption = ({ session }: { readonly session: RowsSession }) => {
  const devices = [...new Set(session.steps.map((s) => deviceName(s.device)))];
  const builds = [...new Set(session.steps.map((s) => s.osBuild))];
  const thermal = [...new Set(session.steps.map((s) => s.thermalState))];
  const battery = session.steps.flatMap((s) =>
    s.batteryPercent === undefined ? [] : [s.batteryPercent],
  );
  const charging = session.steps.some((s) => s.charging);
  const perApp = ['angular-lynx', session.rival].map((app) => {
    // A launch is a run and its timestamp: run numbers start again at 1 each
    // time the harness appends to a CSV.
    const launches = new Set(
      session.steps
        .filter((s) => s.app === app)
        .map((s) => `${s.run} ${s.timestamp}`),
    );
    return `${APPS[app]?.label ?? app} ${launches.size}`;
  });
  return (
    <p className={styles['caption']}>
      {devices.join(', ')}, iOS {builds.join(', ')},{' '}
      {dateRange(session.steps.map((s) => s.timestamp))}. Launches per app:{' '}
      {perApp.join(', ')}, taking turns. Thermal state{' '}
      {thermal.join(', ').toLowerCase()}
      {battery.length > 0 &&
        `, battery ${Math.min(...battery)}${
          Math.min(...battery) === Math.max(...battery)
            ? ''
            : ` to ${Math.max(...battery)}`
        }%`}
      {charging ? ', charging' : ''}. Each dot is one launch's step, timed in
      the app from the step's start to its commit to native. Release builds.{' '}
      <a href="/guide/benchmarks#method-rows">How we measured</a>
    </p>
  );
};

/**
 * Angular Native's own 1,000-row benchmark: every step of every launch, the
 * steps that build 1,000 rows apart from the rest.
 */
export const RowsCharts = () => {
  const [session] = ROWS_SESSIONS;
  if (!session) return null;
  const small = ROWS_STEPS.map(([phase]) => phase).filter(
    (phase) => !BIG_STEPS.includes(phase),
  );
  return (
    <div className={styles['charts']}>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>Building 1,000 rows</figcaption>
        <p className={styles['summary']}>
          Mounting the first 1,000 rows, replacing them with 1,000 new ones, and
          appending 1,000 more. Lower is better.
        </p>
        <RowsStepChart session={session} phases={BIG_STEPS} step={50} />
      </figure>
      <figure className={styles['figure']}>
        <figcaption className={styles['title']}>
          Changing rows in a list of 1,000
        </figcaption>
        <p className={styles['summary']}>
          Updating every 10th row's label, selecting a row, changing one label,
          swapping two rows, removing one, and clearing the list's 1,999 rows at
          the end. Lower is better.
        </p>
        <RowsStepChart session={session} phases={small} step={10} />
      </figure>
      <RowsCaption session={session} />
    </div>
  );
};

/**
 * The rows benchmark as a table: each step's median and p90 per app, and the
 * medians of its time outside and inside the native calls, with how many
 * calls it made.
 */
export const RowsTable = () => {
  const [session] = ROWS_SESSIONS;
  if (!session) return null;
  const median = (values: readonly number[]) =>
    values.length > 0 ? decimals(percentile(values, 0.5)) : '–';
  return (
    <table>
      <thead>
        <tr>
          <th>App</th>
          <th>Median / p90</th>
          <th>Renderer</th>
          <th>Native</th>
          <th>Calls</th>
        </tr>
      </thead>
      <tbody>
        {/* Each step's name on a row of its own, over its apps' rows: a
            column of names would push the native columns off a phone's
            screen. */}
        {ROWS_STEPS.flatMap(([phase, name]) => [
          <tr key={phase}>
            <th colSpan={5} scope="colgroup">
              {name}
            </th>
          </tr>,
          ...['angular-lynx', session.rival].map((app) => {
            const values = (value: (step: RowsStep) => number | undefined) =>
              stepValues(session.steps, app, phase, value);
            const total = values((s) => s.phaseMs);
            const calls = values((s) => s.nativeCalls);
            return (
              <tr key={`${phase}-${app}`}>
                <td>{APPS[app]?.label ?? app}</td>
                <td>
                  {total.length > 0
                    ? `${decimals(percentile(total, 0.5))} / ${decimals(percentile(total, 0.9))}`
                    : '–'}
                </td>
                <td>{median(values((s) => s.rendererMs))}</td>
                <td>{median(values((s) => s.nativeMs))}</td>
                <td>
                  {calls.length > 0
                    ? Math.round(percentile(calls, 0.5)).toLocaleString('en-US')
                    : '–'}
                </td>
              </tr>
            );
          }),
        ])}
      </tbody>
    </table>
  );
};
