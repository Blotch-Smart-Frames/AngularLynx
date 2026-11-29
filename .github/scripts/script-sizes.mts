// Compares two builds of each app's Lynx scripts, and fails when the second
// has grown one past its budget (see script-sizes.yml, which builds master
// and the PR side by side and passes both here).
//
// Usage: node .github/scripts/script-sizes.mts --base <dir> [--head <dir>]
//          [--base-name <name>] [--allow-growth] [--report <file>]
//
//   --base <dir>       the checkout the sizes are compared with, or a folder
//                      holding just each app's dist/ at the same paths
//   --head <dir>       the one with the change (the current directory if left out)
//   --base-name <name> what the report calls the base (Base if left out)
//   --allow-growth     report a script over budget, but don't fail: the PR
//                      has the grows-scripts label
//   --report <file>    also write the comparison as Markdown, for the PR comment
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
// The base is master as it is when the PR runs, built by the same run, not a
// file of sizes checked in to the repository. That file went stale: a PR
// raised the baseline from its own branch, master moved on under it, and
// every PR after showed master's growth as its own (a one-file skill change
// "grew" the main-thread script by 1.3 KB). Measured against master, a row
// changes only when the PR changes it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

/**
 * How far a PR may grow a script before the check fails, raw: whichever of
 * the two is larger. The bytes keep a small script, such as a 50 KB
 * background script, from failing on a few hundred bytes; the percent scales
 * with the main-thread script.
 */
const BUDGET = { bytes: 10_000, percent: 2 };

/** The label a PR that means to grow a script past its budget carries. */
const GROWTH_LABEL = 'grows-scripts';

/**
 * The apps measured, by the name the report gives them, and the directory
 * each builds in. script-sizes.yml builds every one.
 */
const APPS = {
  'benchmark app': 'benchmarks/apps/angular-lynx',
  'hello-world': 'examples/hello-world',
};

/** The files measured, by the name the report gives them, under dist/. */
const SCRIPTS = {
  'main-thread': '.lynx/main/main-thread.js',
  background: '.lynx/main/background-thread.js',
  bundle: 'main.lynx.bundle',
} as const;
type Script = keyof typeof SCRIPTS;

type Size = {
  raw: number;
  gzip: number;
};

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    head: { type: 'string', default: '.' },
    'base-name': { type: 'string', default: 'Base' },
    'allow-growth': { type: 'boolean', default: false },
    report: { type: 'string' },
  },
});
if (!values.base) {
  throw new Error('--base needs the build to compare with');
}
const { base, head, 'base-name': baseName, report: reportPath } = values;
const allowGrowth = values['allow-growth'];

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

const allowance = (before: number) =>
  Math.max(BUDGET.bytes, Math.round((before * BUDGET.percent) / 100));

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} KB`;
const signedKb = (bytes: number) =>
  bytes === 0 ? '0' : `${bytes > 0 ? '+' : '−'}${kb(Math.abs(bytes))}`;
const percent = (change: number, before: number) =>
  `${change > 0 ? '+' : change < 0 ? '−' : ''}${((Math.abs(change) / before) * 100).toFixed(1)}%`;

const over: string[] = [];
const rows: string[] = [];
for (const [app, dir] of Object.entries(APPS)) {
  const before = sizesIn(base, dir);
  const now = sizesIn(head, dir);
  for (const script of Object.keys(SCRIPTS) as Script[]) {
    const change = now[script].raw - before[script].raw;
    const limit = allowance(before[script].raw);
    let status = '';
    if (change > limit) {
      status = `${allowGrowth ? '⚠️' : '❌'} over by ${kb(change - limit)}`;
      over.push(`${app} ${script}`);
    }
    rows.push(
      `| ${app} | ${script} | ${kb(before[script].raw)} | ${kb(now[script].raw)} | ${signedKb(change)} (${percent(change, before[script].raw)}) | ${kb(before[script].gzip)} → ${kb(now[script].gzip)} | ${status} |`,
    );
  }
}

let verdict = '✅ Every script is within its budget.';
if (over.length > 0) {
  verdict = allowGrowth
    ? `⚠️ **Over budget, allowed by the \`${GROWTH_LABEL}\` label:** ${over.join(', ')}.`
    : `❌ **Over budget:** ${over.join(', ')}. If the growth is meant, add the \`${GROWTH_LABEL}\` label to this PR and re-run this check's failed job, which reads the labels again without building again.`;
}

const report = [
  // script-sizes.yml finds its own comment by this line, to edit it.
  '<!-- script-sizes -->',
  '## Lynx script sizes',
  '',
  verdict,
  '',
  `| App | Script | ${baseName} | This PR | Change | Gzip | |`,
  '| --- | --- | ---: | ---: | ---: | ---: | --- |',
  ...rows,
  '',
  `A script fails once this PR grows it more than ${kb(BUDGET.bytes)} or ${BUDGET.percent}% (whichever is larger). Gzip is shown, not checked.`,
  '',
].join('\n');

console.log(report);
if (reportPath) writeFileSync(reportPath, report);
if (over.length > 0 && !allowGrowth) process.exit(1);
