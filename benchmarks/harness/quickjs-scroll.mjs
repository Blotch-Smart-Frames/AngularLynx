// Runs in QuickJS, not Node: one scroll of the benchmark Pokédex's
// main-thread script, for `node-scroll.mjs --quickjs`, which starts a `qjs`
// process for each (QuickJS has no fresh context to give each, as Node's `vm`
// does) and reads the line this prints.
//
//   qjs --module quickjs-scroll.mjs <main-thread.js> <fixtures.json> <rows> <window> <touch-every>
//
// The script gets the globals node-scroll.mjs gives it (scroll-fakes.mjs).
// Its time is wall time, from `performance.now()`: QuickJS has no clock of a
// thread's CPU time, as Node does, and every timer runs with no delay, so the
// process doesn't wait between them.
import * as std from 'std';
import * as os from 'os';
import { scrollPokedex } from './scroll-fakes.mjs';

// The line node-scroll.mjs looks for in what the process prints.
const RESULT = 'quickjs-scroll ';

const [, file, fixtures, rows, window, touchEvery] = scriptArgs;
const read = (path) => {
  const text = std.loadFile(path);
  if (text === null) throw new Error(`Can't read ${path}`);
  return text;
};

try {
  const result = await scrollPokedex(
    read(file),
    {
      // loadScript() rather than evaluating the text, so an error's stack
      // names the file.
      run: (globals) => {
        Object.assign(globalThis, globals);
        std.loadScript(file);
        return globalThis;
      },
      raw: { setTimeout: os.setTimeout, clearTimeout: os.clearTimeout },
      now: () => performance.now(),
      fixtures: JSON.parse(read(fixtures)),
      logError: (...args) =>
        std.err.puts(`[main thread] ${args.map(String).join(' ')}\n`),
    },
    {
      rows: Number(rows),
      window: Number(window),
      touchEvery: Number(touchEvery),
    },
  );
  std.out.puts(`${RESULT}${JSON.stringify(result)}\n`);
  std.out.flush();
  // Done once it's scrolled: a timer the screen leaves running would keep
  // the process waiting on it.
  std.exit(0);
} catch (error) {
  // The message, then the stack: QuickJS's stack holds only the frames.
  std.err.puts(`${error}\n${error?.stack ?? ''}`);
  std.exit(1);
}
