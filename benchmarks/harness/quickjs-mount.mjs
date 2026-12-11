// Runs in QuickJS, not Node: one mount of a main-thread script, for
// `node-mount.mjs --quickjs`, which starts a `qjs` process for each mount
// (QuickJS has no fresh context to give each, as Node's `vm` does) and reads
// the line this prints.
//
//   qjs --module quickjs-mount.mjs <main-thread.js>
//
// The script gets the globals node-mount.mjs gives it (mount-fakes.mjs), with
// QuickJS's own timers. Its time is wall time, from `performance.now()`:
// QuickJS has no clock of a thread's CPU time, as Node does. Two runs of one
// build still agree within about 1%, as the mount keeps a core busy from
// start to end.
import * as std from 'std';
import * as os from 'os';
import { mountGlobals } from './mount-fakes.mjs';

// The line node-mount.mjs looks for in what the process prints.
const RESULT = 'quickjs-mount ';

const file = scriptArgs[1];
const source = std.loadFile(file);
if (source === null) throw new Error(`Can't read ${file}`);

const globals = mountGlobals(source, {
  now: () => performance.now(),
  logError: (...args) =>
    std.err.puts(`[main thread] ${args.map(String).join(' ')}\n`),
  done: ({ ms, calls }) => {
    std.out.puts(`${RESULT}${JSON.stringify({ ms, calls: [...calls] })}\n`);
    std.out.flush();
    // Done once it's drawn: a timer the screen leaves running would keep the
    // process waiting on it.
    std.exit(0);
  },
  fail: (error) => {
    std.err.puts(`${error?.stack ?? error}\n`);
    std.exit(1);
  },
});

// QuickJS's timers take no arguments to pass on, and it has no
// setInterval() or queueMicrotask(): these make them from what it has.
const intervals = new Map();
let nextInterval = 1;
const setInterval = (callback, ms = 0, ...args) => {
  const id = nextInterval++;
  const tick = () => {
    intervals.set(id, os.setTimeout(tick, ms));
    callback(...args);
  };
  intervals.set(id, os.setTimeout(tick, ms));
  return id;
};
const clearInterval = (id) => {
  if (intervals.has(id)) os.clearTimeout(intervals.get(id));
  intervals.delete(id);
};

Object.assign(globalThis, globals, {
  setTimeout: (callback, ms = 0, ...args) =>
    os.setTimeout(() => callback(...args), ms),
  clearTimeout: (timer) => {
    if (timer != null) os.clearTimeout(timer);
  },
  setInterval,
  clearInterval,
  queueMicrotask: (callback) => {
    Promise.resolve().then(callback);
  },
});

// loadScript() rather than evaluating `source`, so an error's stack names
// the file.
std.loadScript(file);
globalThis.renderPage({});
