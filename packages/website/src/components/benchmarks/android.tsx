import {
  ANDROID_APPS,
  ANDROID_LAUNCHES,
  ANDROID_MOUNTS,
  ANDROID_SCROLLS,
  type AndroidLaunch,
  type AndroidMount,
} from './android-data';
import { APPS, percentile, runKey } from './data';
import { MetricChart } from './metric-chart';
import styles from './index.module.scss';

const LABELS = ANDROID_APPS.map((app) => APPS[app].label);

const KINDS = { view: 'views', text: 'texts', image: 'images' } as const;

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
  const most = Math.max(...points.map((point) => point.value), step);
  return (
    <figure className={styles['figure']}>
      <figcaption className={styles['title']}>{title}</figcaption>
      <p className={styles['summary']}>{summary}</p>
      <MetricChart
        points={points}
        labels={LABELS}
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

/**
 * Every measure's median for every app: a row per measure, a column per app.
 */
export const AndroidTable = () => {
  const ms = (value: number) =>
    `${Math.round(value).toLocaleString('en-US')} ms`;
  const mb = (value: number) => `${Math.round(value)} MB`;
  const rows: {
    readonly name: string;
    readonly of: (app: string) => number | undefined;
    readonly format: (value: number) => string;
  }[] = [
    ...(
      [
        ['First frame', 'firstFrameMs', ms],
        ['Fully drawn', 'fullyDrawnMs', ms],
        ['Memory', 'memoryMb', mb],
      ] as const
    ).map(([name, metric, format]) => ({
      name,
      of: (app: string) =>
        median(
          ANDROID_LAUNCHES.filter((launch) => launch.app === app).map(
            (launch) => launch[metric],
          ),
        ),
      format,
    })),
    ...[1500, 5000].flatMap((count) =>
      (['view', 'text', 'image'] as const).flatMap((kind) =>
        (
          [
            ['from the launch', 'fullyDrawnMs'],
            ['from the screen starting', 'mountMs'],
          ] as const
        ).map(([from, metric]) => ({
          name: `${count.toLocaleString('en-US')} ${KINDS[kind]}, ${from}`,
          of: (app: string) =>
            median(
              mountLaunches(kind, count)
                .filter((launch) => launch.app === app)
                .map((launch) => launch[metric]),
            ),
          format: ms,
        })),
      ),
    ),
    ...(
      [
        ['Scrolling, frames per second', 'fps', (v: number) => v.toFixed(1)],
        [
          'Scrolling, hitch ratio',
          'hitchRatio',
          (v: number) => `${v.toFixed(1)} ms/s`,
        ],
        ['Memory after scrolling', 'memoryMb', mb],
      ] as const
    ).map(([name, metric, format]) => ({
      name,
      of: (app: string) =>
        median(
          ANDROID_SCROLLS.filter((run) => run.app === app).map(
            (run) => run[metric],
          ),
        ),
      format,
    })),
  ];
  return (
    <table>
      <thead>
        <tr>
          <th>Median</th>
          {LABELS.map((label) => (
            <th key={label}>{label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name}>
            <td>{row.name}</td>
            {ANDROID_APPS.map((app) => {
              const value = row.of(app);
              return (
                <td key={app}>
                  {value === undefined ? '–' : row.format(value)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
};
