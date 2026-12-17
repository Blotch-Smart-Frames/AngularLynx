import { useLocation } from '@rspress/core/runtime';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  type Comparison as ComparisonData,
  type ComparisonRow,
  compare,
  type Conditions,
  type Measure,
  MOUNT_COUNT,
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
  }
> = {
  launch: {
    unit: 'ms',
    caption:
      'Time from tapping the icon to the first page of the list on screen. Median of each app launched again, right after its last launch. Shorter is better.',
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
  },
};

/**
 * The other app against AngularLynx in plain words: within 5% is "about the
 * same", under twice a percentage, and from twice a multiple. Its subject is
 * the other app, and it names AngularLynx, so it reads right on its own.
 */
const verdict = (row: ComparisonRow, measure: Measure): string => {
  const ratio = row.theirs / row.ours;
  const scroll = measure === 'scroll';
  if (Math.abs(ratio - 1) < 0.05)
    return scroll
      ? 'About the same CPU as AngularLynx'
      : 'About the same as AngularLynx';
  if (ratio >= 2)
    return scroll
      ? `${ratio.toFixed(1)}× AngularLynx's CPU`
      : `${ratio.toFixed(1)}× as long as AngularLynx`;
  const percent = `${Math.round(Math.abs(ratio - 1) * 100)}%`;
  if (scroll)
    return `${percent} ${ratio > 1 ? 'more' : 'less'} CPU than AngularLynx`;
  return `${percent} ${ratio > 1 ? 'slower' : 'faster'} than AngularLynx`;
};

const format = (value: number, unit: string) =>
  `${Math.round(value).toLocaleString('en-US')} ${unit}`;

/**
 * "16 Dec 2026 · battery 100%, not plugged in · phone warm".
 */
const conditionsText = (conditions: Conditions): string =>
  [
    conditions.date,
    [
      conditions.battery && `battery ${conditions.battery}`,
      {
        yes: 'plugged in',
        no: 'not plugged in',
        partly: 'plugged in for part of it',
        unknown: '',
      }[conditions.charging],
    ]
      .filter(Boolean)
      .join(', '),
    conditions.warm ? 'phone warm' : '',
  ]
    .filter(Boolean)
    .join(' · ');

const Bar = ({
  app,
  value,
  max,
  unit,
}: {
  readonly app: string;
  readonly value: number;
  readonly max: number;
  readonly unit: string;
}) => (
  <div className={styles['bar-row']}>
    <span className={styles['bar-label']}>{label(app)}</span>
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
      </span>
      <span className={styles['value']}>{format(value, unit)}</span>
    </span>
  </div>
);

/**
 * Whether the other app comes out ahead of AngularLynx, behind it, or level.
 */
const standing = (row: ComparisonRow): 'ahead' | 'behind' | 'level' => {
  const ratio = row.theirs / row.ours;
  return Math.abs(ratio - 1) < 0.05 ? 'level' : ratio < 1 ? 'ahead' : 'behind';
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
  const better = measure === 'scroll' ? 'less CPU than' : 'sooner than';
  const worse = measure === 'scroll' ? 'more CPU than' : 'later than';
  const good = [
    behind.length > 0 && `${better} ${list(behind)}`,
    level.length > 0 &&
      `${measure === 'scroll' ? 'about as much CPU as' : 'level with'} ${list(level)}`,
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
      AngularLynx {measure === 'scroll' ? 'uses' : 'is'} {sentence}.
    </p>
  );
};

/**
 * One other app: its bar beside AngularLynx's from the same session.
 */
const Row = ({
  row,
  measure,
  max,
  shared,
}: {
  readonly row: ComparisonRow;
  readonly measure: Measure;
  readonly max: number;
  readonly shared: boolean;
}) => {
  const { unit } = MEASURES[measure];
  return (
    <li className={styles['row']}>
      <div className={styles['row-head']}>
        <span className={styles['name']}>{label(row.rival)}</span>
        <span className={styles['verdict']}>{verdict(row, measure)}</span>
      </div>
      {!shared && (
        <Bar app="angular-lynx" value={row.ours} max={max} unit={unit} />
      )}
      <Bar app={row.rival} value={row.theirs} max={max} unit={unit} />
      <p className={styles['meta']}>
        {conditionsText(shared ? row.theirsConditions : row.conditions)}
      </p>
    </li>
  );
};

/**
 * One measure across every app, each beside AngularLynx from its own
 * session: two short bars and a verdict per app, the phone's conditions
 * under them. When one session measured every app, AngularLynx is drawn
 * once at the top. Sessions that ran an older AngularLynx come last, under
 * their own heading.
 */
const ComparisonChart = ({ measure }: { readonly measure: Measure }) => {
  const data = compare(measure);
  if (data.rows.length === 0) return null;
  const { unit, caption } = MEASURES[measure];
  const max = Math.max(...data.rows.flatMap((row) => [row.ours, row.theirs]));
  const current = data.rows.filter((row) => row.current);
  const older = data.rows.filter((row) => !row.current);
  const [first] = data.rows;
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
          shared={data.shared}
        />
      ))}
    </ol>
  );
  return (
    <figure className={styles['comparison']}>
      <Headline data={data} measure={measure} />
      {data.shared && (
        <div className={`${styles['row']} ${styles['reference']}`}>
          <Bar app="angular-lynx" value={first.ours} max={max} unit={unit} />
          <p className={styles['meta']}>
            {conditionsText(first.oursConditions)}
          </p>
        </div>
      )}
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
      <figcaption className={styles['caption']}>
        {caption} {devices.join('; ')}.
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
  readonly measure: 'launch' | 'mount' | 'scroll';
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
          <th>Plugged in</th>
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
