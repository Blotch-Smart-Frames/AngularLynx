// Checks each app's Lynx scripts against the limits in
// .github/script-sizes.json, and fails when one is over its error limit.
// Given a second build to compare with, it also shows what changed (see
// script-sizes.yml, which builds master and the PR side by side).
//
// Usage: node .github/scripts/script-sizes.mts [--base <dir>]
//          [--base-name <name>] [--report <file>]
//
//   (no flag)          measure the apps in the current checkout and check them
//   --base <dir>       also show the change from this checkout, or a folder
//                      holding just each app's dist/ at the same paths
//   --head <dir>       measure this one instead of the current checkout
//   --base-name <name> what the report calls the base (Base if left out)
//   --report <file>    also write the result as Markdown, for the PR comment
//
// Nothing checked how big an app's scripts were until the canvas 2D context
// (#695) grew every app's main.lynx.bundle by 166 KB, apps that draw no canvas
// included, and nobody noticed for about ten PRs (#835). Size isn't only
// download size: PrimJS keeps a loaded script's bytecode in the heap (#707),
// so each byte of the main-thread script also costs memory at launch.
//
// Each app must have been built with `DEBUG=rspeedy ng build --environment
// lynx`: the scripts the bundle carries stay in dist/.lynx/main/ only when
// DEBUG names rspeedy (LynxEncodePlugin deletes them otherwise).
//
// The limits work as angular.json's budgets and Vitest's coverage thresholds
// do: fixed numbers a PR raises when it means to grow a script, where review
// sees it. Growth of a few KB per PR adds up until one PR crosses a limit,
// which a check of each PR's own change never catches. Angular's budgets
// can't do this job themselves: their types measure the files a build
// ships, and the main-thread script ships inside the bundle.
//
// This replaced a file of measured sizes that each PR was compared with.
// That file went stale: a PR measured the sizes on its own branch, master
// moved on under it, and every PR after showed master's growth as its own.
// A limit isn't a measurement, so it can't drift that way, and the change
// column comes from master built by the same run.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const CONFIG_PATH = '.github/script-sizes.json';

/** The files measured, by the name the report gives them, under dist/. */
const SCRIPTS = {
  'main-thread': '.lynx/main/main-thread.js',
  background: '.lynx/main/background-thread.js',
  bundle: 'main.lynx.bundle',
} as const;
type Script = keyof typeof SCRIPTS;

/** As in angular.json's budgets: a size such as `630kB`. */
type Limits = { maximumWarning: string; maximumError: string };

type Config = {
  /** By the name the report gives each app. script-sizes.yml builds every one. */
  apps: Record<string, { dir: string; limits: Record<Script, Limits> }>;
};

/**
 * The room a limit leaves above the size it's set for, whichever of the two
 * is larger. The bytes keep a small script, such as a 50 KB background
 * script, from passing its limit on a few hundred bytes; the percent scales
 * with the main-thread script. The report suggests limits by this, both when
 * a script needs more room and when one has shrunk enough for its limits to
 * come down.
 */
const HEADROOM = {
  maximumWarning: { bytes: 5_000, percent: 1.5 },
  maximumError: { bytes: 10_000, percent: 3 },
};
/** Suggested limits are rounded up to this, so they read as round numbers. */
const LIMIT_STEP = 5_000;

type Size = {
  raw: number;
  gzip: number;
};

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    head: { type: 'string', default: '.' },
    'base-name': { type: 'string', default: 'Base' },
    report: { type: 'string' },
  },
});
const { base, head, 'base-name': baseName, report: reportPath } = values;

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Config;

/** Angular's units: decimal, so 1 kB is 1000 bytes. */
const UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6 };

const parseSize = (size: string): number => {
  const match = size.trim().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb)$/i);
  if (!match) {
    // A typo shouldn't quietly turn a limit off, as an unparsable budget
    // does in Angular.
    throw new Error(
      `${CONFIG_PATH} has a limit of "${size}". Write it as angular.json's budgets do, such as 630kB.`,
    );
  }
  return Math.round(Number(match[1]) * UNITS[match[2]!.toLowerCase()]!);
};

const suggestLimits = (size: number): Limits => {
  const limit = ({ bytes, percent }: { bytes: number; percent: number }) =>
    `${Math.ceil((size + Math.max(bytes, (size * percent) / 100)) / LIMIT_STEP) * (LIMIT_STEP / 1000)}kB`;
  return {
    maximumWarning: limit(HEADROOM.maximumWarning),
    maximumError: limit(HEADROOM.maximumError),
  };
};

const measure = (file: string): Size => {
  if (!existsSync(file)) {
    throw new Error(
      `${file} doesn't exist. Build the app with \`DEBUG=rspeedy ng build --environment lynx\` first.`,
    );
  }
  const bytes = readFileSync(file);
  // Level 9, as a CDN compresses a static file once and keeps it.
  return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
};

const sizesIn = (root: string, dir: string) =>
  Object.fromEntries(
    Object.entries(SCRIPTS).map(([script, file]) => [
      script,
      measure(join(root, dir, 'dist', file)),
    ]),
  ) as Record<Script, Size>;

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} KB`;
const signedKb = (bytes: number) =>
  bytes === 0 ? '0' : `${bytes > 0 ? '+' : '−'}${kb(Math.abs(bytes))}`;
const percent = (change: number, before: number) =>
  `${change > 0 ? '+' : change < 0 ? '−' : ''}${((Math.abs(change) / before) * 100).toFixed(1)}%`;
const limitsText = ({ maximumWarning, maximumError }: Limits) =>
  `\`${maximumWarning}\` / \`${maximumError}\``;

const over: string[] = [];
const warned: string[] = [];
const lower: string[] = [];
const rows: string[] = [];
for (const [app, { dir, limits }] of Object.entries(config.apps)) {
  const before = base === undefined ? undefined : sizesIn(base, dir);
  const now = sizesIn(head, dir);
  for (const script of Object.keys(SCRIPTS) as Script[]) {
    const size = now[script];
    const warning = parseSize(limits[script].maximumWarning);
    const error = parseSize(limits[script].maximumError);
    const suggested = suggestLimits(size.raw);
    let status = '';
    if (size.raw > error) {
      status = `❌ ${kb(size.raw - error)} over; raise to ${limitsText(suggested)}`;
      over.push(`${app} ${script}`);
    } else if (size.raw > warning) {
      status = `⚠️ ${kb(size.raw - warning)} past the warning`;
      warned.push(`${app} ${script}`);
    } else if (parseSize(suggested.maximumError) < error) {
      // Not a failure, but worth doing: until the limits come down, a later
      // PR can take back what this one saved without failing.
      status = `⬇️ lower to ${limitsText(suggested)}`;
      lower.push(`${app} ${script}`);
    }
    const was = before?.[script];
    const sizeColumns =
      was === undefined
        ? [kb(size.raw), kb(size.gzip)]
        : [
            kb(was.raw),
            kb(size.raw),
            `${signedKb(size.raw - was.raw)} (${percent(size.raw - was.raw, was.raw)})`,
            `${kb(was.gzip)} → ${kb(size.gzip)}`,
          ];
    rows.push(
      `| ${[app, script, ...sizeColumns, `${kb(warning)} / ${kb(error)}`, status].join(' | ')} |`,
    );
  }
}

const verdicts: string[] = [];
if (over.length > 0) {
  verdicts.push(
    `❌ **Over the limit:** ${over.join(', ')}. If the growth is meant, raise the limits in \`${CONFIG_PATH}\` with this PR, to the values in the last column.`,
  );
}
if (warned.length > 0) {
  verdicts.push(
    `⚠️ **Past the warning limit:** ${warned.join(', ')}. This passes, but leaves little room before the error limit.`,
  );
}
if (over.length === 0 && warned.length === 0) {
  verdicts.push('✅ Every script is under its limits.');
}
if (lower.length > 0) {
  verdicts.push(
    `⬇️ **Smaller than its limits need:** ${lower.join(', ')}. Lower them in \`${CONFIG_PATH}\` to the values in the last column, so a later PR can't grow them back unnoticed.`,
  );
}

const report = [
  // script-sizes.yml finds its own comment by this line, to edit it.
  '<!-- script-sizes -->',
  '## Lynx script sizes',
  '',
  verdicts.join('\n\n'),
  '',
  base === undefined
    ? '| App | Script | Size | Gzip | Warning / error at | |'
    : `| App | Script | ${baseName} | This PR | Change | Gzip | Warning / error at | |`,
  base === undefined
    ? '| --- | --- | ---: | ---: | ---: | --- |'
    : '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ...rows,
  '',
  `A script fails once it's over its error limit in \`${CONFIG_PATH}\`, and is flagged past its warning limit, as angular.json's budgets work. A suggested limit leaves ${kb(HEADROOM.maximumWarning.bytes)} or ${HEADROOM.maximumWarning.percent}% (warning) and ${kb(HEADROOM.maximumError.bytes)} or ${HEADROOM.maximumError.percent}% (error) above the size, whichever is larger. Gzip is shown, not checked.`,
  '',
].join('\n');

console.log(report);
if (reportPath) writeFileSync(reportPath, report);
if (over.length > 0) process.exit(1);
