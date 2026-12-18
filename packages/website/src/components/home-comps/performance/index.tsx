import type React from 'react';
import {
  chartOf,
  type ComparisonRow,
  compare,
  dateRange,
  isApart,
  ALSO_COUNTED,
  MOUNT_COUNT,
  ratioOf,
  SAME,
} from '../../benchmarks/compare';
import {
  APP_ORDER,
  APPS,
  deviceName,
  SESSIONS,
  SIZES,
} from '../../benchmarks/data';
import styles from './index.module.scss';

/**
 * The other ways to build the app that the home page sets AngularLynx
 * against: React Native, the other ways to write it in Angular, and Flutter.
 * ReactLynx isn't here: it runs on the same engine, so it measures our
 * renderer rather than the choice a visitor is making. Nor is React Native
 * 0.81, an older release of one already here. The Benchmarks page has them
 * with everything else.
 */
const RIVALS = [
  'react-native-0.88',
  'angular-native',
  'nativescript-angular',
  'ionic-angular',
  'flutter',
];

type Bar = {
  readonly app: string;
  readonly value: number;
};

type Chart = {
  readonly id: string;
  /** What's measured, in two or three words. */
  readonly title: string;
  /** How far ahead AngularLynx comes at most, said large. */
  readonly headline?: string;
  /** What the bars show, in a line. */
  readonly desc: string;
  readonly unit: 'ms' | 'MB';
  /** AngularLynx's bar, first. */
  readonly ours: number;
  /** The other apps, the one furthest ahead of AngularLynx first. */
  readonly bars: readonly Bar[];
  /** The sessions' runs, for the footnote; none for the download sizes. */
  readonly rows: readonly ComparisonRow[];
};

/**
 * "2×" or "3.4×": a whole multiple without its ".0".
 */
const times = (ratio: number) => `${Number(ratio.toFixed(1))}×`;

/**
 * "Up to 3.4× faster" or "Up to 49% less memory", from the app AngularLynx is
 * furthest ahead of, against AngularLynx from that app's own session. Under
 * twice as fast it says a percentage of the other app's time, as "17%
 * faster" always has here.
 */
const headlineOf = (
  rows: readonly ComparisonRow[],
  noun?: string,
): string | undefined => {
  const most = Math.max(...rows.map(ratioOf));
  if (!(most > 1 + SAME)) return undefined;
  const percent = `${Math.round((1 - 1 / most) * 100)}%`;
  if (noun) return `Up to ${percent} less ${noun}`;
  return most >= 2 ? `Up to ${times(most)} faster` : `Up to ${percent} faster`;
};

/**
 * A measured chart: the home page's apps only, AngularLynx from the session
 * that measured most of them, and only the apps whose bar compares with it
 * as drawn. An app from a session whose AngularLynx took another time (React
 * Native 0.88's launch, timed with Instruments, which slows every app) is
 * left to the Benchmarks page, which can say why.
 */
const measured = (
  measure: 'launch' | 'image' | 'memory',
  title: string,
  desc: string,
): Chart | undefined => {
  const all = compare(measure).rows.filter((row) => RIVALS.includes(row.rival));
  const chart = chartOf(all);
  if (!chart) return undefined;
  const rows = chart.rows.filter((row) => !isApart(chart, row));
  const memory = measure === 'memory';
  return {
    id: measure,
    title,
    headline: headlineOf(rows, memory ? 'memory' : undefined),
    desc,
    unit: memory ? 'MB' : 'ms',
    ours: chart.ours,
    bars: rows.map((row) => ({ app: row.rival, value: row.theirs })),
    rows,
  };
};

/**
 * The download: one size per app, with no sessions to keep apart.
 */
const download = (): Chart | undefined => {
  const size = (app: string) => SIZES.find((s) => s.app === app)?.downloadMb;
  const ours = size('angular-lynx');
  if (ours === undefined) return undefined;
  const bars = RIVALS.flatMap((app) => {
    const value = size(app);
    return value === undefined ? [] : [{ app, value }];
  }).sort((a, b) => a.value - b.value);
  const largest = Math.max(...bars.map((bar) => bar.value));
  return {
    id: 'download',
    title: 'Download size',
    headline:
      largest > ours * 1.05
        ? `Up to ${Math.round((1 - ours / largest) * 100)}% smaller`
        : undefined,
    desc: 'The release build, zipped into an .ipa for download.',
    unit: 'MB',
    ours,
    bars,
    rows: [],
  };
};

const CHARTS: readonly Chart[] = [
  measured(
    'launch',
    'Starting up',
    'From the tap to its first page of data on screen.',
  ),
  measured(
    'image',
    'Building a big screen',
    `From launch to a screen of ${MOUNT_COUNT.toLocaleString('en-US')} images drawn.`,
  ),
  measured(
    'memory',
    'Memory',
    'What the app takes once its first page is on screen.',
  ),
  download(),
].filter((chart): chart is Chart => chart !== undefined);

const label = (app: string) => APPS[app]?.label ?? app;

const format = (value: number, unit: Chart['unit']) =>
  unit === 'MB' ? `${value.toFixed(1)} MB` : `${Math.round(value)} ms`;

const Row = ({
  app,
  value,
  max,
  unit,
}: Bar & { readonly max: number; readonly unit: Chart['unit'] }) => (
  <div className={styles['row']}>
    <div className={styles['row-label']}>
      <span>{label(app)}</span>
      <span className={styles['figure']}>{format(value, unit)}</span>
    </div>
    <div className={styles['track']}>
      <div
        className={
          app === 'angular-lynx' ? styles['bar-ours'] : styles['bar-theirs']
        }
        style={{ width: `${(value / max) * 100}%` }}
      />
    </div>
  </div>
);

/**
 * One measure: its headline, then AngularLynx's bar and every other app's.
 */
const ChartFigure = ({ chart }: { readonly chart: Chart }) => {
  const max = Math.max(chart.ours, ...chart.bars.map((bar) => bar.value));
  return (
    <figure className={styles['chart']} aria-labelledby={`perf-${chart.id}`}>
      <figcaption id={`perf-${chart.id}`} className={styles['verdict']}>
        <span className={styles['kicker']}>{chart.title}</span>
        {chart.headline && <strong>{chart.headline}</strong>}
        <span className={styles['chart-desc']}>{chart.desc}</span>
      </figcaption>
      <Row app="angular-lynx" value={chart.ours} max={max} unit={chart.unit} />
      {chart.bars.map((bar) => (
        <Row key={bar.app} {...bar} max={max} unit={chart.unit} />
      ))}
    </figure>
  );
};

/**
 * Where, when and how often, in one line: a figure on the home page still
 * names its phone, OS, date and run count.
 */
const Footnote = () => {
  const rows = CHARTS.flatMap((chart) => chart.rows);
  if (rows.length === 0) return null;
  const states = rows.flatMap((row) => row.states);
  // "27.2.1 (24B156)" without the build: the Benchmarks page has it.
  const builds = [
    ...new Set(states.map((state) => state.osBuild.replace(/ \(.*\)$/, ''))),
  ];
  const runs = rows.flatMap((row) => row.runs);
  const [fewest, most] = [Math.min(...runs), Math.max(...runs)];
  return (
    <p className={styles['footnote']}>
      Medians of {fewest === most ? fewest : `${fewest} to ${most}`} launches
      per app, release builds, iOS {builds.join(', ')},{' '}
      {dateRange(states.map((state) => state.timestamp))}.
      {/* Only for an app the memory chart has: one without a memory
          session isn't on it. */}
      {Object.entries(ALSO_COUNTED.memory ?? {}).flatMap(([app, what]) =>
        RIVALS.includes(app) &&
        compare('memory').rows.some((row) => row.rival === app)
          ? [` For ${label(app)}'s memory, ${what}.`]
          : [],
      )}
    </p>
  );
};

/** "eight", for the link to every app's numbers. */
const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

/**
 * The home page's measured numbers, made to be read at a glance: the same
 * app's launch, a big screen and its download, in AngularLynx and in the
 * other ways to build it. Every metric, every run and the method are on the
 * Benchmarks page.
 */
export const Performance: React.FC = () => {
  if (CHARTS.length === 0) return null;
  // "iPhone 14 Pro" kept on one line.
  const device = deviceName(SESSIONS[0].launches[0].device).replaceAll(
    ' ',
    '\u00a0',
  );
  const apps = APP_ORDER.length;
  return (
    <section className={styles['frame']} aria-labelledby="performance-title">
      <h2 id="performance-title" className={styles['title']}>
        Measured on a real iPhone
      </h2>
      <p className={styles['desc']}>
        The same app in each framework, built for release and run on an {device}
        .
      </p>
      <div className={styles['charts']}>
        {CHARTS.map((chart) => (
          <ChartFigure key={chart.id} chart={chart} />
        ))}
      </div>
      <a href="/guide/benchmarks" className={styles['link']}>
        All {NUMBER_WORDS[apps] ?? apps} apps, every metric, and how we measured{' '}
        <i className="fa-light fa-arrow-right" aria-hidden="true" />
      </a>
      <Footnote />
    </section>
  );
};
