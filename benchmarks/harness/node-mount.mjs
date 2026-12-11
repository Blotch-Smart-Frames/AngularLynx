#!/usr/bin/env node
// Times the AngularLynx app's mount screen with no device, and says where its
// JavaScript goes (issues #909 and #1348).
//
// It runs the app's built main-thread script (dist/.lynx/main/main-thread.js)
// with `__*` element functions that are cheap fakes (mount-fakes.mjs): plain
// objects in a tree, with no layout and no drawing. What's left is the
// JavaScript the main thread runs to build the screen: Angular's, the
// runtime's and the app's. Each mount is timed from the screen's
// `markEvent('MountStart')` to its `reportFullyDrawn()`, the marks the
// device harnesses read (ios_mount.py, android_mount.py).
//
// It runs the script in one of two engines, each for its own job:
//
// - QuickJS (--quickjs), to time a change. PrimJS, the interpreter Lynx runs
//   the main thread on, is a fork of QuickJS and pays what it pays: each
//   property read looks its name up in a hash table, a name the object
//   doesn't have walks to its prototype, and a Set's forEach() calls back
//   into JavaScript from C for each entry. Each mount runs in a qjs process
//   of its own (quickjs-mount.mjs), as QuickJS has no fresh context to give
//   it. Its time is wall time, as QuickJS has no clock of a thread's CPU
//   time; two runs of one build agreed within about 1% here.
// - Node, under `node --jitless`, for the profile by function (--profile),
//   which QuickJS can't give. With V8's JIT, the runtime's small functions
//   inline away and the shares look nothing like a phone's. Without it, V8
//   still has inline caches and hidden classes, which make the costs above
//   nearly free, so a change to them reads as noise or less: #1347's read
//   from 1% to 4% faster from one run to the next, where QuickJS read 4%
//   each time and the iOS Simulator 5.7%. Its time is the main thread's CPU
//   time, so the other work a Mac does meanwhile counts for little.
//
// Neither's milliseconds are a phone's: compare them only with others from
// the same engine, on the same machine.
//
// Build the screen first, not minified, so the profile names the functions
// (BENCH_NO_MINIFY, see ../apps/angular-lynx/lynx.config.mts):
//
//   cd benchmarks/apps/angular-lynx
//   DEBUG=rspeedy BENCH_NO_MINIFY=1 BENCH_SCREEN='mount?kind=view&count=15000' \
//     npx ng build --environment lynx
//
// (DEBUG=rspeedy keeps dist/.lynx/main/main-thread.js, which a production
// build deletes once it's in the bundle.)
//   node --jitless ../../harness/node-mount.mjs --runs 10 --profile
//
// To measure a change, copy the script aside, build again with the change,
// and give both: the runs alternate between them, so both see the machine
// alike, and it prints how far the second's median and fastest run are from
// the first's.
//
//   cp dist/.lynx/main/main-thread.js /tmp/before.js
//   (change the runtime, rebuild it and use-local-packages.mjs, rebuild)
//   node ../../harness/node-mount.mjs --quickjs --runs 20 \
//     --script /tmp/before.js --script dist/.lynx/main/main-thread.js
//
// Options:
//   --script <path>   a main-thread script (default: the app's dist); give
//                     two to compare them
//   --runs <n>        mounts of each script to time, each in a fresh
//                     context (default 5)
//   --quickjs [qjs]   time the mounts in QuickJS rather than in Node: in the
//                     qjs given (2025-04-26 or later), or else in bellard's
//                     QuickJS at the commit quickjs-build.mjs names, which the
//                     first run fetches and builds into harness/.quickjs
//                     (git-ignored; it needs git, make and a C compiler)
//   --profile [file]  then profile one more mount of the last script, in
//                     Node (run it under --jitless, with or without
//                     --quickjs), print each package's share of it and the
//                     runtime's heaviest functions (with the calls below
//                     them, the fake element functions left out), and save
//                     the .cpuprofile if a file is given. The profiler slows
//                     what it samples: its milliseconds are larger than the
//                     timed runs'
//   --top <n>         how many of the runtime's functions to list (default 25)
import { execFile } from 'node:child_process';
import { Session } from 'node:inspector';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { mountGlobals } from './mount-fakes.mjs';
import { summarize } from './profile-summary.mjs';
import { builtQuickJS, shown } from './quickjs-build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCRIPT = path.join(
  HERE,
  '../apps/angular-lynx/dist/.lynx/main/main-thread.js',
);

// The fake Lynx both engines mount against, which the profile leaves out of
// the runtime's functions.
const MOUNT_FAKES = fileURLToPath(
  new URL('./mount-fakes.mjs', import.meta.url),
);
// What each qjs process runs: one mount, and a line with its result.
const QUICKJS_DRIVER = path.join(HERE, 'quickjs-mount.mjs');
const QUICKJS_RESULT = 'quickjs-mount ';

const parseArgs = (argv) => {
  const options = {
    scripts: [],
    runs: 5,
    profile: null,
    top: 25,
    quickjs: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--script') options.scripts.push(path.resolve(argv[++i]));
    else if (arg === '--runs') options.runs = Number(argv[++i]);
    else if (arg === '--top') options.top = Number(argv[++i]);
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
 * The main thread's CPU time, in milliseconds: the mount's cost without the
 * time the thread waits while the machine runs other work, which wall time
 * would count.
 */
const cpuNow = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/**
 * One mount in Node, in a fresh context: resolves with its time and native
 * calls.
 */
const mountInNode = (source, filename, { onStart, onEnd } = {}) =>
  new Promise((resolve, reject) => {
    const context = mountGlobals(source, {
      now: cpuNow,
      logError: (...args) => console.error('[main thread]', ...args),
      onStart,
      onEnd,
      done: resolve,
      fail: reject,
    });
    Object.assign(context, {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      queueMicrotask,
      performance,
      Promise,
    });
    vm.createContext(context);
    context.globalThis = context;
    try {
      vm.runInContext(source, context, { filename });
      context.renderPage({});
    } catch (error) {
      reject(error);
    }
  });

/**
 * One mount in QuickJS, in a qjs process of its own: resolves with its time
 * and native calls, as mountInNode() does.
 *
 * It runs with --no-unhandled-rejection (QuickJS 2025-04-26 and later):
 * qjs otherwise ends at the first promise nothing handles, and the screen's
 * calls to the background thread reject unhandled, as they do in Node (see
 * the handler below). That ignores every other one too, so a mount that
 * fails on one never reports it's drawn: run it in Node to see the error.
 */
const mountInQuickJS = (qjs, file) =>
  new Promise((resolve, reject) => {
    execFile(
      qjs,
      ['--no-unhandled-rejection', '--module', QUICKJS_DRIVER, file],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        // What the script logged, and any error qjs printed.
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
              `${shown(qjs)} ${how} before ${shown(file)} was fully drawn. ` +
                'Run it without --quickjs to see a rejection QuickJS ignores.',
            ),
          );
          return;
        }
        const { ms, calls } = JSON.parse(line.slice(QUICKJS_RESULT.length));
        resolve({ ms, calls: new Map(calls) });
      },
    );
  });

// The screen's calls to the background thread (the shell's module through
// NativeModules, a fetch) have no thread to go to here, and reject: they're
// not part of what the mount builds.
process.on('unhandledRejection', (error) => {
  if (!/background thread/.test(String(error?.message))) throw error;
});

const options = parseArgs(process.argv.slice(2));
const qjs = options.quickjs === null ? null : options.quickjs || builtQuickJS();
const mount = qjs
  ? (script) => mountInQuickJS(qjs, script.file)
  : (script) => mountInNode(script.source, script.file);
const scripts = options.scripts.map((file) => ({
  file,
  source: readFileSync(file, 'utf8'),
  times: [],
  calls: null,
}));

// Runs each script in turn, run after run, so that two builds compared see
// the same machine: on a Mac doing other work, the time a mount takes drifts
// by more than a small change saves.
for (let run = 0; run < options.runs; run++) {
  for (const script of scripts) {
    const result = await mount(script);
    script.times.push(result.ms);
    script.calls = result.calls;
  }
}

const stats = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)] };
};
// Which engine timed them, as their milliseconds compare only with others
// from the same one.
console.log(
  qjs
    ? `Timed in QuickJS (${shown(qjs)}), in wall time:`
    : `Timed in Node${process.execArgv.includes('--jitless') ? ' --jitless' : ''}, in the main thread's CPU time:`,
);
for (const script of scripts) {
  const { min, median } = stats(script.times);
  console.log(
    `${shown(script.file)}: median ${median.toFixed(1)} ms, ` +
      `min ${min.toFixed(1)} ms over ${script.times.length} runs`,
  );
}
if (scripts.length === 2) {
  const [a, b] = scripts.map((script) => stats(script.times));
  const change = (x, y) => `${(((y - x) / x) * 100).toFixed(1)}%`;
  console.log(
    `second vs first: median ${change(a.median, b.median)}, min ${change(a.min, b.min)}`,
  );
}
console.log('\nNative calls in the mount:');
for (const script of scripts) {
  if (scripts.length > 1) console.log(shown(script.file));
  for (const [name, n] of [...script.calls].sort((x, y) => y[1] - x[1])) {
    console.log(`${String(n).padStart(8)}  ${name}`);
  }
}

// A profile from a run of its own, after the timed ones: the profiler slows
// the code it samples.
if (options.profile !== null) {
  const script = scripts.at(-1);
  let session = null;
  await mountInNode(script.source, script.file, {
    onStart: () => {
      session = new Session();
      session.connect();
      session.post('Profiler.enable');
      session.post('Profiler.setSamplingInterval', { interval: 100 });
      session.post('Profiler.start');
    },
  });
  const profile = await new Promise((resolve, reject) =>
    session.post('Profiler.stop', (error, value) =>
      error ? reject(error) : resolve(value.profile),
    ),
  );
  session.disconnect();
  if (options.profile) writeFileSync(options.profile, JSON.stringify(profile));
  summarize(profile, script.file, script.source, options.top, [
    fileURLToPath(import.meta.url),
    MOUNT_FAKES,
  ]);
}
