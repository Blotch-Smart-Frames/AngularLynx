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
//                     QuickJS at the commit QUICKJS_COMMIT names, which the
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
import { execFile, execFileSync } from 'node:child_process';
import { Session } from 'node:inspector';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { mountGlobals } from './mount-fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCRIPT = path.join(
  HERE,
  '../apps/angular-lynx/dist/.lynx/main/main-thread.js',
);

// The QuickJS that --quickjs builds when it isn't given a qjs: bellard's, at
// one commit, so that each machine times with the same interpreter. A newer
// QuickJS can change the times, but not between the two scripts of one
// comparison, which both run in the same one.
const QUICKJS_REPO = 'https://github.com/bellard/quickjs';
const QUICKJS_COMMIT = '1febd3c32a91a246a452428b33020a4a5ebc2c21';
// Git-ignored (harness/.gitignore).
const QUICKJS_DIR = path.join(HERE, '.quickjs');
// The fake Lynx both engines mount against, which the profile leaves out of
// the runtime's functions.
const MOUNT_FAKES = fileURLToPath(
  new URL('./mount-fakes.mjs', import.meta.url),
);
// What each qjs process runs: one mount, and a line with its result.
const QUICKJS_DRIVER = path.join(HERE, 'quickjs-mount.mjs');
const QUICKJS_RESULT = 'quickjs-mount ';

/**
 * A path as the output gives it: from the working directory when it's under
 * it, and in full when it isn't.
 */
const shown = (file) => {
  const relative = path.relative(process.cwd(), file);
  return relative.startsWith('..') ? file : relative;
};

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
 * The qjs that --quickjs runs when it isn't given one: QUICKJS_COMMIT of
 * bellard/quickjs, fetched and built into QUICKJS_DIR the first time, which
 * takes a few seconds (`make qjs`, with a C compiler and make).
 */
const builtQuickJS = () => {
  const qjs = path.join(QUICKJS_DIR, 'qjs');
  const git = (...args) =>
    execFileSync('git', ['-C', QUICKJS_DIR, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }).trim();
  if (existsSync(qjs) && git('rev-parse', 'HEAD') === QUICKJS_COMMIT) {
    return qjs;
  }
  console.error(
    `Building QuickJS ${QUICKJS_COMMIT.slice(0, 7)} into ${shown(QUICKJS_DIR)}`,
  );
  rmSync(QUICKJS_DIR, { recursive: true, force: true });
  mkdirSync(QUICKJS_DIR);
  git('init', '--quiet');
  git('fetch', '--quiet', '--depth', '1', QUICKJS_REPO, QUICKJS_COMMIT);
  git('checkout', '--quiet', 'FETCH_HEAD');
  execFileSync('make', ['qjs'], {
    cwd: QUICKJS_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return qjs;
};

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

/**
 * Which package a line of the bundle is in, from its module comments.
 */
const moduleOfLines = (source) => {
  const owners = [];
  let current = '(app)';
  const lines = source.split('\n');
  for (const line of lines) {
    const concatenated = line.match(/CONCATENATED MODULE: (\S+)/);
    if (concatenated) current = concatenated[1];
    else if (/^"[A-Za-z0-9_$]+"\(/.test(line)) current = '(module)';
    owners.push(current);
  }
  return owners;
};

const packageOf = (module) => {
  const match = module.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (match) return match[1];
  return module.startsWith('./src') ? '(app)' : module;
};

/**
 * Adds up a CPU profile: each package's self time, and each runtime
 * function's total time (calls below it included, the fake native calls
 * left out), as the issue's tables give them.
 */
const summarize = (profile, file, owners, top) => {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parents.set(child, node.id);
  }
  const intervals = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i];
    intervals.set(id, (intervals.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
  }
  const where = (node) => {
    const { url, lineNumber, functionName } = node.callFrame;
    if (!url.endsWith(path.basename(file)))
      return { pkg: '(harness)', name: functionName };
    const module = owners[lineNumber] ?? '(unknown)';
    return {
      pkg: packageOf(module),
      name: `${functionName || '(anonymous)'}:${lineNumber + 1}`,
    };
  };
  // The harness's own files: this one, and mount-fakes.mjs, where the fake
  // element functions and the wrapper that counts their calls are.
  const harness = [
    path.basename(fileURLToPath(import.meta.url)),
    path.basename(MOUNT_FAKES),
  ];
  const script = path.basename(file);
  /**
   * Whether a sample is in a fake element function, or the wrapper that
   * counts its calls: walking up from where it was taken, a frame of the
   * harness's comes before any of the script's. Frames of the harness's
   * further up, such as the one that calls renderPage(), are the script's
   * callers, and leave its samples counted.
   */
  const insideFake = (id) => {
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const { url } = nodes.get(at).callFrame;
      if (url.endsWith(script)) return false;
      if (harness.some((name) => url.endsWith(name))) return true;
    }
    return false;
  };
  const selfByPackage = new Map();
  const totalByFunction = new Map();
  let all = 0;
  for (const [id, micros] of intervals) {
    all += micros;
    const node = nodes.get(id);
    const own = where(node);
    selfByPackage.set(own.pkg, (selfByPackage.get(own.pkg) ?? 0) + micros);
    // A sample in one of the fake element functions (defined in this file)
    // counts for no function's total: the runtime function that called it
    // would otherwise be charged the fake's time, which a phone spends in
    // Lynx's native code instead.
    if (insideFake(id)) continue;
    // Each function on the stack once, for its total.
    const seen = new Set();
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const frame = where(nodes.get(at));
      const key = `${frame.pkg} ${frame.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      totalByFunction.set(key, (totalByFunction.get(key) ?? 0) + micros);
    }
  }
  const ms = (micros) => (micros / 1000).toFixed(1).padStart(8);
  console.log(`\nSelf time by package (of ${ms(all).trim()} ms sampled):`);
  for (const [pkg, micros] of [...selfByPackage].sort((a, b) => b[1] - a[1])) {
    console.log(
      `${ms(micros)} ms  ${((micros / all) * 100).toFixed(1).padStart(5)}%  ${pkg}`,
    );
  }
  console.log(`\nThe runtime's heaviest functions, calls below included:`);
  const runtime = [...totalByFunction]
    .filter(([key]) => key.startsWith('@blotch/angular-lynx '))
    .sort((a, b) => b[1] - a[1])
    .slice(0, top);
  for (const [key, micros] of runtime) {
    console.log(
      `${ms(micros)} ms  ${key.slice('@blotch/angular-lynx '.length)}`,
    );
  }
};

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
  summarize(profile, script.file, moduleOfLines(script.source), options.top);
}
