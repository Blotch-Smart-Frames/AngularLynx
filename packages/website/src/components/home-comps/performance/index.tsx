import { type FC, type KeyboardEvent, useId, useState } from 'react';
import {
  ANDROID_LAUNCHES,
  ANDROID_MOUNTS,
  ANDROID_SCROLLS,
  offChart,
} from '../../benchmarks/android-data';
import {
  chartOf,
  compare,
  isApart,
  MOUNT_COUNT,
  ratioOf,
  SAME,
} from '../../benchmarks/compare';
import { APP_ORDER, APPS, percentile, SIZES } from '../../benchmarks/data';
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
  readonly unit: 'ms' | 'late ms' | 'MB';
  /** AngularLynx's bar, first. */
  readonly ours: number;
  /** The other apps, the one furthest ahead of AngularLynx first. */
  readonly bars: readonly Bar[];
};

/**
 * "2×" or "3.4×": a whole multiple without its ".0".
 */
const times = (ratio: number) => `${Number(ratio.toFixed(1))}×`;

/**
 * "Up to 3.4× faster" or "Up to 49% less memory", from the app AngularLynx is
 * furthest ahead of. Each ratio is an app's result over AngularLynx's, from
 * that app's own session. Under twice as fast it says a percentage of the
 * other app's time, as "17% faster" always has here.
 */
const headlineOf = (
  ratios: readonly number[],
  noun?: string,
): string | undefined => {
  const most = Math.max(...ratios);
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
    headline: headlineOf(rows.map(ratioOf), memory ? 'memory' : undefined),
    desc,
    unit: memory ? 'MB' : 'ms',
    ours: chart.ours,
    bars: rows.map((row) => ({ app: row.rival, value: row.theirs })),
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
  };
};

const IPHONE_CHARTS: readonly Chart[] = [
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

/** One run's result on the Android phone. */
type Point = { readonly app: string; readonly value: number };

/**
 * Each run's value, for the home page's apps only.
 */
const pointsOf = <Run extends { readonly app: string }>(
  runs: readonly Run[],
  valueOf: (run: Run) => number | undefined,
): readonly Point[] =>
  runs.flatMap((run) => {
    const value = valueOf(run);
    return value === undefined ||
      !(run.app === 'angular-lynx' || RIVALS.includes(run.app))
      ? []
      : [{ app: run.app, value }];
  });

/**
 * A chart of the Android phone's. One session measured every app there, so
 * its AngularLynx compares with them all as it is.
 */
const androidChart = (
  chart: Pick<Chart, 'id' | 'title' | 'desc' | 'unit'>,
  points: readonly Point[],
  headline: (
    ratios: readonly number[],
    ours: readonly number[],
  ) => string | undefined,
): Chart | undefined => {
  const values = (app: string) =>
    points.filter((point) => point.app === app).map((point) => point.value);
  const own = values('angular-lynx');
  if (own.length === 0) return undefined;
  const ours = percentile(own, 0.5);
  // An app many times slower than the rest is left to the Benchmarks page,
  // which can say what held it up: Angular Native's 5,000 images wait on a
  // service of Android's, so a bar for them here would say the wrong thing.
  const off = offChart(points);
  const bars = RIVALS.filter((app) => !off.includes(app))
    .flatMap((app) => {
      const theirs = values(app);
      return theirs.length === 0
        ? []
        : [{ app, value: percentile(theirs, 0.5) }];
    })
    .sort((a, b) => a.value - b.value);
  return {
    ...chart,
    headline: headline(
      bars.map((bar) => bar.value / ours),
      own,
    ),
    ours,
    bars,
  };
};

const ANDROID_IMAGES = ANDROID_MOUNTS.filter(
  (mount) => mount.kind === 'image' && mount.count === MOUNT_COUNT,
).flatMap((mount) => mount.launches);

/**
 * The same measures as the iPhone's, but for the last: the apps' downloads
 * weren't weighed on Android, and how smoothly each one scrolls was timed.
 */
const ANDROID_CHARTS: readonly Chart[] = [
  androidChart(
    {
      id: 'launch',
      title: 'Starting up',
      desc: 'From launch to its first page of data on screen.',
      unit: 'ms',
    },
    pointsOf(ANDROID_LAUNCHES, (launch) => launch.fullyDrawnMs),
    (ratios) => headlineOf(ratios),
  ),
  androidChart(
    {
      id: 'image',
      title: 'Building a big screen',
      desc: `From launch to a screen of ${MOUNT_COUNT.toLocaleString('en-US')} images drawn.`,
      unit: 'ms',
    },
    pointsOf(ANDROID_IMAGES, (launch) => launch.fullyDrawnMs),
    (ratios) => headlineOf(ratios),
  ),
  androidChart(
    {
      id: 'memory',
      title: 'Memory',
      desc: 'What the app takes once its first page is on screen.',
      unit: 'MB',
    },
    pointsOf(ANDROID_LAUNCHES, (launch) => launch.memoryMb),
    (ratios) => headlineOf(ratios, 'memory'),
  ),
  androidChart(
    {
      id: 'scroll',
      title: 'Scrolling',
      desc: 'How long frames ran late, in each second of scrolling.',
      unit: 'late ms',
    },
    pointsOf(ANDROID_SCROLLS, (run) => run.hitchRatio),
    // A ratio to nothing says nothing, so this one is about AngularLynx's
    // own runs, and only when none of them had a late frame.
    (_, ours) =>
      ours.every((value) => value === 0) ? 'No late frames' : undefined,
  ),
].filter((chart): chart is Chart => chart !== undefined);

const label = (app: string) => APPS[app]?.label ?? app;

const FORMATS: Readonly<Record<Chart['unit'], (value: number) => string>> = {
  MB: (value) => `${value.toFixed(1)} MB`,
  ms: (value) => `${Math.round(value).toLocaleString('en-US')} ms`,
  // A few milliseconds apart, so with the decimal that tells them apart.
  'late ms': (value) => `${value.toFixed(1)} ms`,
};

const Row = ({
  app,
  value,
  max,
  unit,
}: Bar & { readonly max: number; readonly unit: Chart['unit'] }) => (
  <div className={styles['row']}>
    <div className={styles['row-label']}>
      <span>{label(app)}</span>
      <span className={styles['figure']}>{FORMATS[unit](value)}</span>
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
  const titleId = useId();
  const max = Math.max(chart.ours, ...chart.bars.map((bar) => bar.value));
  return (
    <figure className={styles['chart']} aria-labelledby={titleId}>
      <figcaption id={titleId} className={styles['verdict']}>
        <span className={styles['kicker']}>{chart.title}</span>
        {chart.headline && <strong>{chart.headline}</strong>}
        <span className={styles['chart-desc']}>{chart.desc}</span>
      </figcaption>
      <Row app="angular-lynx" value={chart.ours} max={max} unit={chart.unit} />
      {/* Keyed by place rather than by app: on a switch to the other phone
          each bar stays where it is and runs to its new length. */}
      {chart.bars.map((bar, index) => (
        <Row key={index} {...bar} max={max} unit={chart.unit} />
      ))}
    </figure>
  );
};

type Platform = {
  readonly id: 'ios' | 'android';
  readonly name: string;
  readonly icon: string;
  readonly charts: readonly Chart[];
  /** The phone's part of the Benchmarks page. */
  readonly link: string;
};

const PLATFORMS: readonly Platform[] = [
  {
    id: 'ios',
    name: 'iOS',
    icon: 'fa-apple',
    charts: IPHONE_CHARTS,
    link: '/guide/benchmarks',
  },
  {
    id: 'android',
    name: 'Android',
    icon: 'fa-android',
    charts: ANDROID_CHARTS,
    link: '/guide/benchmarks#on-an-android-phone',
  },
];

/**
 * The switch between the two phones: one tab each, with the arrow keys
 * moving between them, as the showcase's apps do.
 */
const PlatformTabs = ({
  baseId,
  selected,
  onSelect,
}: {
  readonly baseId: string;
  readonly selected: Platform;
  readonly onSelect: (platform: Platform) => void;
}) => {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    // With two tabs, either arrow leads to the other one.
    const next = PLATFORMS.findIndex((platform) => platform !== selected);
    event.currentTarget
      .querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
    onSelect(PLATFORMS[next]!);
  };
  return (
    <div
      className={styles['platforms']}
      role="tablist"
      aria-label="Phone"
      onKeyDown={onKeyDown}
    >
      {PLATFORMS.map((platform) => (
        <button
          key={platform.id}
          type="button"
          role="tab"
          id={`${baseId}-${platform.id}`}
          aria-selected={platform === selected}
          aria-controls={`${baseId}-panel`}
          tabIndex={platform === selected ? 0 : -1}
          className={styles['platform']}
          onClick={() => onSelect(platform)}
        >
          <i className={`fa-brands ${platform.icon}`} aria-hidden="true" />
          {platform.name}
        </button>
      ))}
    </div>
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
 * app's launch, a big screen, its memory and one more, in AngularLynx and in
 * the other ways to build it, on one phone at a time. Every metric, every run
 * and the method are on the Benchmarks page.
 */
export const Performance: FC = () => {
  const baseId = useId();
  const [platform, setPlatform] = useState(PLATFORMS[0]!);
  const apps = APP_ORDER.length;
  return (
    <section className={styles['frame']} aria-labelledby="performance-title">
      <h2 id="performance-title" className={styles['title']}>
        Measured on real phones
      </h2>
      <p className={styles['desc']}>
        The same app in each framework, built for release and run on the same
        phone.
      </p>
      <PlatformTabs
        baseId={baseId}
        selected={platform}
        onSelect={setPlatform}
      />
      <div
        className={styles['panel']}
        role="tabpanel"
        // The charts have nothing to focus, so without this Tab would go from
        // the switch straight past them to the link.
        tabIndex={0}
        id={`${baseId}-panel`}
        aria-labelledby={`${baseId}-${platform.id}`}
      >
        <div className={styles['charts']}>
          {platform.charts.map((chart, index) => (
            <ChartFigure key={index} chart={chart} />
          ))}
        </div>
        <a href={platform.link} className={styles['link']}>
          All {NUMBER_WORDS[apps] ?? apps} apps, every metric, and how we{' '}
          {/* The arrow stays with the last word when the line wraps. */}
          <span className={styles['link-end']}>
            measured{' '}
            <i className="fa-light fa-arrow-right" aria-hidden="true" />
          </span>
        </a>
      </div>
    </section>
  );
};
