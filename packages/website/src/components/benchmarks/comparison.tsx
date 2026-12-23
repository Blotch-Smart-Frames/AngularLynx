import { useLocation } from '@rspress/core/runtime';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  chartOf,
  type Comparison as ComparisonData,
  type ComparisonRow,
  compare,
  type Conditions,
  conditionsOf,
  isApart,
  ALSO_COUNTED,
  type Measure,
  MOUNT_COUNT,
  ratioOf,
  SAME,
} from './compare';
import { APPS } from './data';
import styles from './comparison.module.scss';

const label = (app: string) => APPS[app]?.label ?? app;

/** What each measure is, as the summary says it. */
const MEASURES: Record<
  Measure,
  {
    readonly unit: string;
    /** What the bar shows, under the chart. */
    readonly caption: string;
    /**
     * What the app spends, for a measure of what it uses rather than how
     * long it takes: "less CPU than", "more memory than".
     */
    readonly noun?: string;
  }
> = {
  launch: {
    unit: 'ms',
    caption:
      'Time from tapping the icon to the first page of the list on screen. Median of each app launched again, right after its last launch. Shorter is better.',
  },
  memory: {
    unit: 'MB',
    caption:
      "The app's physical footprint, what iOS counts against its memory limit, about seven seconds after launch, with the first page and its images loaded. Median of every launch. Less is better.",
    noun: 'memory',
  },
  view: {
    unit: 'ms',
    caption: `Time from launch to a screen of ${MOUNT_COUNT.toLocaleString('en-US')} plain views drawn. Median of each app launched again. Shorter is better.`,
  },
  text: {
    unit: 'ms',
    caption: `Time from launch to a screen of ${MOUNT_COUNT.toLocaleString('en-US')} texts drawn. Median of each app launched again. Shorter is better.`,
  },
  image: {
    unit: 'ms',
    caption: `Time from launch to a screen of ${MOUNT_COUNT.toLocaleString('en-US')} images drawn. Median of each app launched again. Shorter is better.`,
  },
  scroll: {
    unit: 'ms',
    caption:
      'CPU time the app spends on one fast swipe through new rows, on every thread. Median of every launch. Less is better.',
    noun: 'CPU',
  },
};

/**
 * The other app against AngularLynx in plain words: within 5% is "about the
 * same", under twice a percentage, and from twice a multiple. Its subject is
 * the other app, and it names AngularLynx, so it reads right on its own.
 */
const verdict = (row: ComparisonRow, measure: Measure): string => {
  const ratio = ratioOf(row);
  const { noun } = MEASURES[measure];
  if (Math.abs(ratio - 1) < SAME)
    return noun
      ? `About the same ${noun} as AngularLynx`
      : 'About the same as AngularLynx';
  if (ratio >= 2)
    return noun
      ? `${ratio.toFixed(1)}× AngularLynx's ${noun}`
      : `${ratio.toFixed(1)}× as long as AngularLynx`;
  const percent = `${Math.round(Math.abs(ratio - 1) * 100)}%`;
  if (noun)
    return `${percent} ${ratio > 1 ? 'more' : 'less'} ${noun} than AngularLynx`;
  return `${percent} ${ratio > 1 ? 'slower' : 'faster'} than AngularLynx`;
};

const format = (value: number, unit: string) =>
  `${Math.round(value).toLocaleString('en-US')} ${unit}`;

/**
 * "16 Dec 2026 · battery 100%, not charging". Heat is said per app (see
 * {@link Sessions}): in a session of every app, each app's turn can differ.
 */
const conditionsText = (conditions: Conditions): string =>
  [
    conditions.date,
    [
      conditions.battery && `battery ${conditions.battery}`,
      {
        // Not "plugged in": the CSVs record whether the phone was charging,
        // and one on its cable stops at a full battery or a charge limit.
        yes: 'charging',
        no: 'not charging',
        partly: 'charging for part of it',
        unknown: '',
      }[conditions.charging],
    ]
      .filter(Boolean)
      .join(', '),
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * Whether the other app comes out ahead of AngularLynx, behind it, or level.
 */
const standing = (row: ComparisonRow): 'ahead' | 'behind' | 'level' => {
  const ratio = ratioOf(row);
  return Math.abs(ratio - 1) < SAME ? 'level' : ratio < 1 ? 'ahead' : 'behind';
};

const list = (names: readonly string[]) =>
  names.length <= 1
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * The summary's first line, from the current sessions only: which apps
 * AngularLynx beats, which beat it, and which are level.
 */
const Headline = ({
  data,
  measure,
}: {
  readonly data: ComparisonData;
  readonly measure: Measure;
}) => {
  const current = data.rows.filter((row) => row.current);
  if (current.length === 0) return null;
  const of = (s: ReturnType<typeof standing>) =>
    current.filter((row) => standing(row) === s).map((row) => label(row.rival));
  const behind = of('behind');
  const ahead = of('ahead');
  const level = of('level');
  const { noun } = MEASURES[measure];
  const better = noun ? `less ${noun} than` : 'sooner than';
  const worse = noun ? `more ${noun} than` : 'later than';
  const good = [
    behind.length > 0 && `${better} ${list(behind)}`,
    level.length > 0 &&
      `${noun ? `about as much ${noun} as` : 'level with'} ${list(level)}`,
  ].filter((part): part is string => Boolean(part));
  const sentence = [
    good.join(', '),
    ahead.length > 0 &&
      `${good.length > 0 ? 'but ' : ''}${worse} ${list(ahead)}`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <p className={styles['headline']}>
      AngularLynx {noun ? 'uses' : 'is'} {sentence}.
    </p>
  );
};

/**
 * One app's bar on the chart's scale, its value at the end. `mark` is
 * AngularLynx's time in the app's own session, drawn on the bar when that
 * session isn't the one the chart's AngularLynx comes from.
 */
const Bar = ({
  app,
  value,
  max,
  unit,
  mark,
}: {
  readonly app: string;
  readonly value: number;
  readonly max: number;
  readonly unit: string;
  readonly mark?: number;
}) => (
  <span className={styles['track']}>
    <span className={styles['area']}>
      <span
        className={
          app === 'angular-lynx'
            ? `${styles['bar']} ${styles['ours']}`
            : styles['bar']
        }
        style={{ width: `${Math.max((value / max) * 100, 1)}%` }}
      />
      {mark !== undefined && (
        <span
          className={styles['mark']}
          style={{ left: `${(mark / max) * 100}%` }}
          aria-hidden="true"
        />
      )}
    </span>
    <span className={styles['value']}>{format(value, unit)}</span>
  </span>
);

/**
 * One app's row: its name and how it compares with AngularLynx, then its bar.
 * An app from another session says when, and what AngularLynx took there.
 */
const Row = ({
  row,
  measure,
  max,
  apart,
}: {
  readonly row: ComparisonRow;
  readonly measure: Measure;
  readonly max: number;
  readonly apart: boolean;
}) => {
  const { unit } = MEASURES[measure];
  return (
    <li className={styles['row']}>
      <div className={styles['row-head']}>
        <span className={styles['name']}>{label(row.rival)}</span>
        <span className={styles['verdict']}>{verdict(row, measure)}</span>
      </div>
      <Bar
        app={row.rival}
        value={row.theirs}
        max={max}
        unit={unit}
        mark={apart ? row.ours : undefined}
      />
      {apart && (
        <p className={styles['meta']}>
          Measured on {row.conditions.date}. AngularLynx took{' '}
          {format(row.ours, unit)} that day (red line).
        </p>
      )}
    </li>
  );
};

/**
 * Who ran in each session, and how the phone was: one line per session,
 * the chart's own AngularLynx first.
 */
const Sessions = ({
  rows,
  chartKey,
}: {
  readonly rows: readonly ComparisonRow[];
  readonly chartKey: string;
}) => {
  const keys = [
    chartKey,
    ...new Set(rows.map((row) => row.oursKey).filter((k) => k !== chartKey)),
  ];
  return (
    <ul className={styles['sessions']}>
      {keys.map((key) => {
        const session = rows.filter((row) => row.oursKey === key);
        const apps = ['angular-lynx', ...session.map((row) => row.rival)].map(
          label,
        );
        // A session of every app is one CSV per other app, each with
        // AngularLynx's runs: together they are the whole session.
        const conditions = conditionsOf(session.flatMap((row) => row.states));
        const warm = [
          ...(session[0].oursConditions.warm ? ['angular-lynx'] : []),
          ...session
            .filter((row) => row.theirsConditions.warm)
            .map((row) => row.rival),
        ].map(label);
        return (
          <li key={key}>
            <strong>{list(apps)}:</strong> {conditionsText(conditions)}
            {warm.length > 0 &&
              `. The phone was warm for ${warm.length === apps.length ? 'every app' : list(warm)}`}
            .
          </li>
        );
      })}
    </ul>
  );
};

/**
 * One measure across every app, as one chart: AngularLynx's bar once at the
 * top, then a bar per other app, the one furthest ahead of AngularLynx first.
 * Each verdict compares an app with AngularLynx from its own session; an app
 * measured in another session than the chart's AngularLynx has that session's
 * AngularLynx marked on its bar. Sessions that ran an older AngularLynx come
 * last, under their own heading.
 */
const ComparisonChart = ({ measure }: { readonly measure: Measure }) => {
  const data = compare(measure);
  const chart = chartOf(data.rows);
  if (!chart) return null;
  const { unit, caption } = MEASURES[measure];
  const max = Math.max(
    chart.ours,
    ...data.rows.flatMap((row) => [row.ours, row.theirs]),
  );
  const current = chart.rows.filter((row) => row.current);
  const older = chart.rows.filter((row) => !row.current);
  const marked = chart.rows.some((row) => isApart(chart, row));
  const devices = [
    ...new Set(
      data.rows.map(
        (row) => `${row.conditions.device}, iOS ${row.conditions.osBuild}`,
      ),
    ),
  ];
  const rows = (rows: readonly ComparisonRow[]) => (
    <ol className={styles['rows']}>
      {rows.map((row) => (
        <Row
          key={row.rival}
          row={row}
          measure={measure}
          max={max}
          apart={isApart(chart, row)}
        />
      ))}
    </ol>
  );
  const reference = data.rows.find((row) => row.oursKey === chart.key)!;
  return (
    <figure className={styles['comparison']}>
      <Headline data={data} measure={measure} />
      <div className={styles['chart']}>
        <div className={`${styles['row']} ${styles['reference']}`}>
          <div className={styles['row-head']}>
            <span className={styles['name']}>AngularLynx</span>
            <span className={styles['verdict']}>
              {reference.oursConditions.date}
            </span>
          </div>
          <Bar app="angular-lynx" value={chart.ours} max={max} unit={unit} />
        </div>
        {rows(current)}
        {older.length > 0 && (
          <>
            <p className={styles['older']}>
              Measured in November, against an older AngularLynx that built
              screens up to three times slower:
            </p>
            {rows(older)}
          </>
        )}
        {marked && (
          <p className={styles['legend']}>
            <span className={styles['legend-mark']} aria-hidden="true" />
            Some apps were measured on another day, when AngularLynx&rsquo;s
            time was different. Their red line is AngularLynx&rsquo;s time that
            day, and their verdict compares with it.
          </p>
        )}
      </div>
      <figcaption className={styles['caption']}>
        {caption} {devices.join('; ')}.
        {/* Only for an app on the chart: one without a memory session isn't. */}
        {Object.entries(ALSO_COUNTED[measure] ?? {})
          .filter(([app]) => data.rows.some((row) => row.rival === app))
          .map(([app, what]) => ` For ${label(app)}, ${what}.`)}
        <Sessions rows={data.rows} chartKey={chart.key} />
      </figcaption>
    </figure>
  );
};

const MOUNT_KINDS = [
  { measure: 'view', name: 'Views' },
  { measure: 'text', name: 'Texts' },
  { measure: 'image', name: 'Images' },
] as const;

/**
 * A measure's summary. `mount` shows one screen of 5,000 elements at a time,
 * with a switch for the kind, so the page shows one chart where there are
 * three.
 */
export const Comparison = ({
  measure,
}: {
  readonly measure: 'launch' | 'memory' | 'mount' | 'scroll';
}) => {
  const [kind, setKind] = useState<'view' | 'text' | 'image'>('view');
  if (measure !== 'mount') return <ComparisonChart measure={measure} />;
  return (
    <div>
      <div
        className={styles['switch']}
        role="group"
        aria-label="Kind of element"
      >
        {MOUNT_KINDS.map((option) => (
          <button
            key={option.measure}
            type="button"
            className={
              kind === option.measure
                ? `${styles['option']} ${styles['selected']}`
                : styles['option']
            }
            aria-pressed={kind === option.measure}
            onClick={() => setKind(option.measure)}
          >
            {MOUNT_COUNT.toLocaleString('en-US')} {option.name.toLowerCase()}
          </button>
        ))}
      </div>
      <ComparisonChart measure={kind} />
    </div>
  );
};

/**
 * A section of detail under its heading, closed until the reader opens it.
 * It opens by itself when the address names its heading (`#heading`), so a
 * link from another page, or the page's own outline, shows what it points at.
 */
export const Accordion = ({
  heading,
  title,
  children,
}: {
  /** The id of the heading the section belongs to. */
  readonly heading: string;
  /** What's inside, in a few words. */
  readonly title: string;
  readonly children: ReactNode;
}) => {
  const ref = useRef<HTMLDetailsElement>(null);
  // The router's hash, not the window's `hashchange`: Rspress's links (the
  // page outline's too) move to a heading with the history API, which fires
  // no `hashchange`. The router also follows back and forward.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === `#${heading}` && ref.current) ref.current.open = true;
  }, [hash, heading]);
  return (
    <details ref={ref} className={styles['accordion']}>
      <summary className={styles['summary']}>{title}</summary>
      <div className={styles['body']}>{children}</div>
    </details>
  );
};

/**
 * Every session behind the summary and the charts: when it ran, and how the
 * phone was. Launches, screens and scrolling each list their own.
 */
export const SessionTable = () => {
  const sessions = (
    [
      ['Launch', 'launch'],
      [`${MOUNT_COUNT.toLocaleString('en-US')} views`, 'view'],
      [`${MOUNT_COUNT.toLocaleString('en-US')} texts`, 'text'],
      [`${MOUNT_COUNT.toLocaleString('en-US')} images`, 'image'],
      ['Scrolling', 'scroll'],
    ] as const
  ).flatMap(([what, measure]) =>
    compare(measure).rows.map((row) => ({ what, row })),
  );
  return (
    <table>
      <thead>
        <tr>
          <th>Measure</th>
          <th>Other app</th>
          <th>When</th>
          <th>Battery</th>
          <th>Charging</th>
          <th>Phone warm</th>
        </tr>
      </thead>
      <tbody>
        {sessions.map(({ what, row }) => (
          <tr key={`${what}-${row.rival}`}>
            <td>{what}</td>
            <td>{label(row.rival)}</td>
            <td>{row.conditions.date}</td>
            <td>{row.conditions.battery || '–'}</td>
            <td>
              {
                {
                  yes: 'Yes',
                  no: 'No',
                  partly: 'Part of it',
                  unknown: '–',
                }[row.conditions.charging]
              }
            </td>
            <td>{row.conditions.warm ? 'Yes' : 'No'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};
