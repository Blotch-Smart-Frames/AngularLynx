import {
  ANDROID_APPS,
  ANDROID_LAUNCHES,
  ANDROID_MOUNTS,
  ANDROID_SCROLLS,
  type AndroidLaunch,
  type AndroidMount,
  androidTaps,
} from './android-data';
import { APPS, percentile, runKey, type Tap, type TapBench } from './data';
import { MetricChart } from './metric-chart';
import styles from './index.module.scss';

const KINDS = { view: 'views', text: 'texts', image: 'images' } as const;

/**
 * An app this many times slower than every other one, in its fastest run,
 * isn't drawn: on an axis long enough for it, the others' rows would all look
 * the same (Angular Native's 5,000 images take over 15 s, the others' two at
 * most). Its median is written above the chart instead.
 */
const OFF_CHART = 4;

const offChart = (points: readonly { app: string; value: number }[]) =>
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

/**
 * One metric, a row per app. A launch right after the app's own last one and
 * one after another app's share a row, unlike the iPhone's: on Android it
 * makes no difference which ran before.
 */
const AndroidChart = <Run extends Parameters<typeof runKey>[0]>({
  title,
  summary,
  runs,
  value,
  unit,
  axisLabel,
  step,
}: {
  readonly title: string;
  readonly summary: string;
  readonly runs: readonly Run[];
  readonly value: (run: Run) => number | undefined;
  readonly unit: string;
  readonly axisLabel: string;
  /** The axis is rounded up to a whole one of these. */
  readonly step: number;
}) => {
  const points = runs.flatMap((run) => {
    const measured = value(run);
    return measured === undefined
      ? []
      : [
          {
            app: run.app,
            label: APPS[run.app]?.label ?? run.app,
            value: measured,
            key: runKey(run),
          },
        ];
  });
  const off = offChart(points);
  const drawn = points.filter((point) => !off.includes(point.app));
  const most = Math.max(...drawn.map((point) => point.value), step);
  return (
    <figure className={styles['figure']}>
      <figcaption className={styles['title']}>{title}</figcaption>
      <p className={styles['summary']}>
        {summary}
        {off.map((app) => {
          const typical = percentile(
            points
              .filter((point) => point.app === app)
              .map((point) => point.value),
            0.5,
          );
          return ` ${APPS[app].label} is off the chart: its median is ${Math.round(typical).toLocaleString('en-US')} ${unit}.`;
        })}
      </p>
      <MetricChart
        points={drawn}
        labels={ANDROID_APPS.filter((app) => !off.includes(app)).map(
          (app) => APPS[app].label,
        )}
        unit={unit}
        axisLabel={axisLabel}
        xMax={Math.ceil(most / step) * step}
      />
    </figure>
  );
};

/**
 * The launches on the screen of `count` elements of this kind.
 */
const mountLaunches = (
  kind: AndroidMount['kind'],
  count: number,
): readonly AndroidLaunch[] =>
  ANDROID_MOUNTS.filter(
    (mount) => mount.kind === kind && mount.count === count,
  ).flatMap((mount) => mount.launches);

/**
 * Launch, memory and a big screen on the Android phone, every run a dot.
 */
export const AndroidCharts = () => (
  <div className={styles['charts']}>
    <AndroidChart
      title="Time to fully drawn"
      summary="From the launch to the first page of the list on screen, its data loaded from a server over the USB cable. Lower is better."
      runs={ANDROID_LAUNCHES}
      value={(launch) => launch.fullyDrawnMs}
      unit="ms"
      axisLabel="Milliseconds from launch"
      step={100}
    />
    <AndroidChart
      title="Memory"
      summary="PSS six seconds after launch, with the first page and its images loaded. Lower is better."
      runs={ANDROID_LAUNCHES}
      value={(launch) => launch.memoryMb}
      unit="MB"
      axisLabel="Megabytes"
      step={50}
    />
    {(['view', 'text', 'image'] as const).map((kind) => (
      <AndroidChart
        key={kind}
        title={`A screen of 5,000 ${KINDS[kind]}`}
        summary="From the launch to all of them on screen. Lower is better."
        runs={mountLaunches(kind, 5000)}
        value={(launch) => launch.fullyDrawnMs}
        unit="ms"
        axisLabel="Milliseconds from launch"
        step={500}
      />
    ))}
  </div>
);

const median = (values: readonly (number | undefined)[]) => {
  const measured = values.filter((value) => value !== undefined);
  return measured.length > 0 ? percentile(measured, 0.5) : undefined;
};

const ms = (value: number) => `${Math.round(value).toLocaleString('en-US')} ms`;

const mb = (value: number) => `${Math.round(value)} MB`;

/**
 * A row per app and a column per measure, so that eight apps fit the page.
 */
const MedianTable = ({
  apps = ANDROID_APPS,
  columns,
}: {
  readonly apps?: readonly string[];
  readonly columns: readonly {
    readonly name: string;
    /** The app's runs of this measure. */
    readonly values: (app: string) => readonly (number | undefined)[];
    readonly format: (value: number) => string;
  }[];
}) => (
  <table>
    <thead>
      <tr>
        <th>App</th>
        {columns.map((column) => (
          <th key={column.name}>{column.name}</th>
        ))}
      </tr>
    </thead>
    <tbody>
      {apps.map((app) => (
        <tr key={app}>
          <td>{APPS[app].label}</td>
          {columns.map((column) => {
            const value = median(column.values(app));
            return (
              <td key={column.name}>
                {value === undefined ? '–' : column.format(value)}
              </td>
            );
          })}
        </tr>
      ))}
    </tbody>
  </table>
);

/**
 * Scrolling the list. The first frame is in the results' README: a fourth
 * measure wouldn't fit the page.
 */
export const AndroidScrollTable = () => {
  const scrolls = (app: string) =>
    ANDROID_SCROLLS.filter((run) => run.app === app);
  return (
    <MedianTable
      columns={[
        {
          name: 'Frames per second',
          values: (app) => scrolls(app).map((run) => run.fps),
          format: (value) => value.toFixed(1),
        },
        {
          name: 'Hitch ratio',
          values: (app) => scrolls(app).map((run) => run.hitchRatio),
          format: (value) => `${value.toFixed(1)} ms/s`,
        },
        {
          name: 'Memory after scrolling',
          values: (app) => scrolls(app).map((run) => run.memoryMb),
          format: mb,
        },
      ]}
    />
  );
};

/**
 * Each screen of many elements, from it starting to render to it being
 * complete: the framework's own work, without the app's launch.
 */
export const AndroidMountTable = () => (
  <MedianTable
    columns={(['view', 'text', 'image'] as const).map((kind) => ({
      name: `5,000 ${KINDS[kind]}`,
      values: (app: string) =>
        mountLaunches(kind, 5000)
          .filter((launch) => launch.app === app)
          .map((launch) => launch.mountMs),
      format: ms,
    }))}
  />
);

const TAPS: Readonly<Record<TapBench, readonly Tap[]>> = {
  tap: androidTaps('tap'),
  update: androidTaps('update'),
  busy: androidTaps('busy'),
  'first-tap': androidTaps('first-tap'),
};

/** The apps the taps were measured in, in the order apps.json lists them. */
const TAP_APPS: readonly string[] = Object.keys(APPS).filter((app) =>
  Object.values(TAPS).some((taps) => taps.some((tap) => tap.app === app)),
);

const oneDecimal = (value: number) => `${value.toFixed(1)} ms`;

/** From the finger lifting to the frame that shows the change. */
export const AndroidTapTable = () => {
  const frames = (bench: TapBench, button?: number) => (app: string) =>
    TAPS[bench]
      .filter(
        (tap) =>
          tap.app === app && (button === undefined || tap.button === button),
      )
      .map((tap) => tap.frameMs);
  return (
    <MedianTable
      apps={TAP_APPS}
      columns={[
        { name: 'Tap', values: frames('tap'), format: oneDecimal },
        { name: '1 row', values: frames('update', 0), format: ms },
        { name: 'Every 10th row', values: frames('update', 1), format: ms },
        { name: 'Every row', values: frames('update', 2), format: ms },
      ]}
    />
  );
};

/** What a busy handler costs, and the first tap after launch. */
export const AndroidBusyTapTable = () => {
  const values =
    (bench: TapBench, value: (tap: Tap) => number | undefined) =>
    (app: string) =>
      TAPS[bench].filter((tap) => tap.app === app).map(value);
  return (
    <MedianTable
      apps={TAP_APPS}
      columns={[
        {
          name: 'Busy, tap to change',
          values: values('busy', (tap) => tap.frameMs),
          format: ms,
        },
        {
          name: 'Busy, frames held up',
          values: values('busy', (tap) => tap.stalledFrames),
          format: (value) => `${Math.round(value)}`,
        },
        {
          name: 'First tap answered',
          values: values('first-tap', (tap) => tap.firstChangeMs),
          format: ms,
        },
      ]}
    />
  );
};
