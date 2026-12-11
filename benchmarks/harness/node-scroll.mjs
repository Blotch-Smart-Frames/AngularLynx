#!/usr/bin/env node
// Times the AngularLynx app's Pokédex as it scrolls, with no device, and says
// where a row's JavaScript goes (issue #856).
//
// It runs the app's built main-thread script (dist/.lynx/main/main-thread.js)
// against scroll-fakes.mjs: node-mount.mjs's fake element functions, a native
// list that asks for one row as each comes on screen and lets go of the one
// that left it, a background thread that answers every request from the
// fixture data in a task of its own, and a finger on a row every few rows,
// as the scroll test's swipes land on one. What's left is the JavaScript the
// engine thread runs for each row: binding it (*lynxListFor's bind, ahead of
// native's ask or in its componentAtIndex), the rows' detail responses,
// Angular's ticks and the touches. It leaves out what a phone's native side
// does: the flushes, layout and drawing.
//
// The Simulator can't measure a change of a few percent to that: it records
// no CPU counters, and its instructions per swipe spread by over 15% from
// swipe to swipe. Here two runs of one build agree within about 1% in
// QuickJS. As with node-mount.mjs, time a change in QuickJS (--quickjs),
// which pays PrimJS's costs, and profile it by function in Node under
// --jitless (--profile).
//
// Neither's milliseconds are a phone's: compare them only with others from
// the same engine, on the same machine.
//
// Build the app first, opening on the Pokédex (no BENCH_SCREEN), not
// minified, so the profile names the functions:
//
//   cd benchmarks/apps/angular-lynx
//   DEBUG=rspeedy BENCH_NO_MINIFY=1 npx ng build --environment lynx
//   node ../../harness/node-scroll.mjs --quickjs --runs 5
//   node --jitless ../../harness/node-scroll.mjs --runs 1 --profile
//
// To measure a change, give the script before it and the one after: the
// runs alternate between them, and it prints how far the second's median and
// fastest run are from the first's.
//
// It prints the time per row, and its parts per row:
//
// - list: componentAtIndex and enqueueComponent, as native calls them (with
//   a row bound ahead, componentAtIndex only appends and flushes it)
// - timers: the script's own timers and frames: binding the next row ahead
//   of native's ask, and Angular's ticks
// - responses: the background thread's answers to requests, with the
//   microtasks they run (a request's response through HttpClient, but not
//   the tick it schedules, which is in timers)
// - touches: the touch events, with their microtasks
// - harness: the harness's own work between them
//
// Options:
//   --script <path>    a main-thread script (default: the app's dist); give
//                      two to compare them
//   --runs <n>         scrolls of each script to time, each in a fresh
//                      context (default 5)
//   --rows <n>         rows to scroll past (default 280, of the fixtures'
//                      300 Pokémon)
//   --window <n>       rows native holds at once (default 10: the 8 an
//                      iPhone 18 Pro shows and the ones half on screen)
//   --touch-every <n>  a touch on a row every n rows (default 16, about one a
//                      swipe on the Simulator; 0 for none)
//   --quickjs [qjs]    time the scrolls in QuickJS rather than in Node: in
//                      the qjs given (2025-04-26 or later), or else in
//                      bellard's QuickJS at the commit quickjs-build.mjs
//                      names, which the first run fetches and builds into
//                      harness/.quickjs (git-ignored; it needs git, make and
//                      a C compiler)
//   --profile [file]   then profile one more scroll of the last script, in
//                      Node (run it under --jitless), print each package's
//                      share of it and the runtime's heaviest functions, and
//                      save the .cpuprofile if a file is given
//   --top <n>          how many of the runtime's functions to list (default 25)
import { execFile } from 'node:child_process';
import { Session } from 'node:inspector';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { summarize } from './profile-summary.mjs';
import { builtQuickJS, shown } from './quickjs-build.mjs';
import { scrollPokedex } from './scroll-fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCRIPT = path.join(
  HERE,
  '../apps/angular-lynx/dist/.lynx/main/main-thread.js',
);
const FIXTURES = path.join(HERE, '../fixtures/data/pokemon.json');
// The harness's files, which the profile leaves out of the runtime's
// functions.
const HARNESS_FILES = [
  fileURLToPath(import.meta.url),
  fileURLToPath(new URL('./scroll-fakes.mjs', import.meta.url)),
  fileURLToPath(new URL('./mount-fakes.mjs', import.meta.url)),
];
// What each qjs process runs: one scroll, and a line with its result.
const QUICKJS_DRIVER = path.join(HERE, 'quickjs-scroll.mjs');
const QUICKJS_RESULT = 'quickjs-scroll ';

/**
 * An option's operand as a whole number of at least `min`: a missing or
 * mistyped one would otherwise run the scroll with NaN, and report NaN or
 * Infinity per row, or nothing for no runs. Digits only, since Number()
 * reads a blank operand as 0, and a safe integer, since it reads a long
 * enough one as Infinity.
 */
const count = (option, operand, min) => {
  const value = Number(operand);
  if (
    !/^\d+$/.test(operand ?? '') ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    throw new Error(`${option} takes a whole number of at least ${min}`);
  }
  return value;
};

const parseArgs = (argv) => {
  const options = {
    scripts: [],
    runs: 5,
    rows: 280,
    window: 10,
    touchEvery: 16,
    profile: null,
    top: 25,
    quickjs: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--script') options.scripts.push(path.resolve(argv[++i]));
    else if (arg === '--runs') options.runs = count(arg, argv[++i], 1);
    else if (arg === '--rows') options.rows = count(arg, argv[++i], 1);
    else if (arg === '--window') options.window = count(arg, argv[++i], 1);
    else if (arg === '--touch-every') {
      options.touchEvery = count(arg, argv[++i], 0);
    } else if (arg === '--top') options.top = count(arg, argv[++i], 1);
    else if (arg === '--profile') {
      options.profile = next && !next.startsWith('--') ? argv[++i] : '';
    } else if (arg === '--quickjs') {
      options.quickjs =
        next && !next.startsWith('--') ? path.resolve(argv[++i]) : '';
    } else throw new Error(`Unknown option ${arg}`);
  }
  if (options.scripts.length === 0) options.scripts.push(DEFAULT_SCRIPT);
  return options;
};

/**
 * The main thread's CPU time, in milliseconds: the scroll's cost without the
 * time the thread waits while the machine runs other work.
 */
const cpuNow = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/**
 * One scroll in Node, in a fresh context. With `profile`, Node's profiler
 * samples the scroll alone, and the result has the profile.
 */
const scrollInNode = (source, filename, fixtures, options, profile = false) => {
  let session = null;
  return scrollPokedex(
    source,
    {
      run: (globals) => {
        Object.assign(globals, { performance, Promise });
        vm.createContext(globals);
        globals.globalThis = globals;
        vm.runInContext(source, globals, { filename });
        return globals;
      },
      raw: { setTimeout, clearTimeout },
      now: cpuNow,
      fixtures,
      logError: (...args) => console.error('[main thread]', ...args),
      profile: profile
        ? {
            start: () => {
              session = new Session();
              session.connect();
              session.post('Profiler.enable');
              session.post('Profiler.setSamplingInterval', { interval: 50 });
              session.post('Profiler.start');
            },
            stop: () =>
              new Promise((resolve, reject) =>
                session.post('Profiler.stop', (error, value) => {
                  session.disconnect();
                  if (error) reject(error);
                  else resolve(value.profile);
                }),
              ),
          }
        : undefined,
    },
    options,
  );
};

/**
 * One scroll in QuickJS, in a qjs process of its own, as scrollInNode()
 * resolves. It runs with --no-unhandled-rejection, as node-mount.mjs's
 * mounts do: qjs otherwise ends at the first promise nothing handles. That
 * ignores every rejection, so a scroll that fails on one never finishes: run
 * it without --quickjs to see the error.
 */
const scrollInQuickJS = (qjs, file, options) =>
  new Promise((resolve, reject) => {
    execFile(
      qjs,
      [
        '--no-unhandled-rejection',
        '--module',
        QUICKJS_DRIVER,
        file,
        FIXTURES,
        String(options.rows),
        String(options.window),
        String(options.touchEvery),
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        process.stderr.write(stderr);
        const line = stdout
          .split('\n')
          .find((text) => text.startsWith(QUICKJS_RESULT));
        if (!line) {
          const how = error
            ? `exited with ${error.signal ?? `code ${error.code}`}`
            : 'ran out of work';
          reject(
            new Error(
              `${shown(qjs)} ${how} before ${shown(file)} had scrolled. ` +
                'Run it without --quickjs to see a rejection QuickJS ignores.',
            ),
          );
          return;
        }
        resolve(JSON.parse(line.slice(QUICKJS_RESULT.length)));
      },
    );
  });

// A call to the background thread the fakes don't answer the way the app
// expects rejects, as it would without a background thread: not part of
// what the scroll does.
process.on('unhandledRejection', (error) => {
  if (!/background thread/.test(String(error?.message))) throw error;
});

const options = parseArgs(process.argv.slice(2));
const fixtures = JSON.parse(readFileSync(FIXTURES, 'utf8'));
const qjs = options.quickjs === null ? null : options.quickjs || builtQuickJS();
const scroll = qjs
  ? (script) => scrollInQuickJS(qjs, script.file, options)
  : (script) => scrollInNode(script.source, script.file, fixtures, options);
const scripts = options.scripts.map((file) => ({
  file,
  source: readFileSync(file, 'utf8'),
  perRow: [],
  last: null,
}));

/**
 * Microseconds per row.
 */
const micros = (ms, rows) => (ms * 1000) / rows;
// Each script in turn, run after run, so that two builds compared see the
// same machine.
for (let run = 0; run < options.runs; run++) {
  for (const script of scripts) {
    const result = await scroll(script);
    script.perRow.push(micros(result.ms, result.rows));
    script.last = result;
  }
}

const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)] };
};
console.log(
  qjs
    ? `Timed in QuickJS (${shown(qjs)}), in wall time, per row scrolled:`
    : `Timed in Node${process.execArgv.includes('--jitless') ? ' --jitless' : ''}, in the main thread's CPU time, per row scrolled:`,
);
for (const script of scripts) {
  const { min, median } = stats(script.perRow);
  console.log(
    `${shown(script.file)}: median ${median.toFixed(0)} µs, ` +
      `min ${min.toFixed(0)} µs over ${script.perRow.length} runs`,
  );
}
if (scripts.length === 2) {
  const [a, b] = scripts.map((script) => stats(script.perRow));
  const change = (x, y) => `${(((y - x) / x) * 100).toFixed(1)}%`;
  console.log(
    `second vs first: median ${change(a.median, b.median)}, min ${change(a.min, b.min)}`,
  );
}
console.log('\nIn the last run, per row:');
for (const script of scripts) {
  const { rows, parts, requests, treeFlushes, itemFlushes } = script.last;
  if (scripts.length > 1) console.log(shown(script.file));
  for (const [part, ms] of Object.entries(parts).sort((x, y) => y[1] - x[1])) {
    console.log(`${micros(ms, rows).toFixed(0).padStart(6)} µs  ${part}`);
  }
  console.log(
    `${rows} rows, ${requests} requests, ` +
      `${treeFlushes} flushes of the tree and ${itemFlushes} of an item`,
  );
}

// A profile from a run of its own, after the timed ones: the profiler slows
// the code it samples.
if (options.profile !== null) {
  const script = scripts.at(-1);
  const { profile } = await scrollInNode(
    script.source,
    script.file,
    fixtures,
    options,
    true,
  );
  if (options.profile) writeFileSync(options.profile, JSON.stringify(profile));
  summarize(profile, script.file, script.source, options.top, HARNESS_FILES);
}
