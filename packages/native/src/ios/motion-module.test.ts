import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const template = (file: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../templates/${file}`, import.meta.url)),
    'utf8',
  );
const module = template('ios/App/MotionModule.swift');
const androidModule = template(
  'android/app/src/main/java/dev/angularlynx/shell/MotionModule.kt',
);

/**
 * The body of `func <name>(` in the Swift module, up to its closing brace.
 */
const swiftFunction = (name: string) => {
  const start = module.indexOf(`func ${name}(`);
  expect(start).toBeGreaterThan(-1);
  return module.slice(start, module.indexOf('\n  }\n', start));
};

/**
 * A top-level `struct <name>` of the Swift module, from its first line to the
 * brace that closes it.
 */
const structSource = (name: string) => {
  const start = module.indexOf(`struct ${name} {`);
  expect(start).toBeGreaterThan(-1);
  return module.slice(start, module.indexOf('\n}\n', start) + 3);
};
const clockSource = () => structSource('MotionClock');

/**
 * swiftc runs only on a Mac: Linux's Swift has no Mach clocks. CI's unit
 * tests run on Linux, so there the source check stands in, and a Mac runs
 * the clock itself.
 */
const hasSwift = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe("the shells' MotionModule (issue #1021)", () => {
  it('skips a sample Core Motion queued before the app went to the background', () => {
    // The heading's delegate already did; the accelerometer's and device
    // motion's handlers could add a sample, or a shake, after the app left.
    for (const handler of ['accelerometer', 'deviceMotion']) {
      expect(swiftFunction(handler)).toMatch(
        /^[^{]*\{\s*(\/\/[^\n]*\s*)*guard !inBackground else \{ return \}/,
      );
    }
  });

  it('forgets the shake heard so far when the app leaves, as stop("shake") does', () => {
    // Fast samples from before the app left and one after it came back
    // would make a shake.
    const background = module.slice(
      module.indexOf('didEnterBackgroundNotification'),
      module.indexOf('willEnterForegroundNotification'),
    );
    expect(background).toContain('self?.shakes = ShakeDetector()');
    const pause = androidModule.slice(
      androidModule.indexOf('fun onActivityPaused('),
      androidModule.indexOf('fun onActivityCreated('),
    );
    expect(pause).toContain('shakes = ShakeDetector()');
  });

  // Issue #1021: each sensor had one gate, at the shortest interval watched,
  // so a slower watch got what was left after the faster one's spacing, and
  // a new watch could take a sample from before it started.
  it('gates each watch on its own, on both platforms', () => {
    for (const source of [module, androidModule]) {
      expect(source).toMatch(/"addWatch"|fun addWatch\(/);
      expect(source).toMatch(/"removeWatch"|fun removeWatch\(/);
      // The old shared gate, and the start and stop it ran on.
      expect(source).not.toMatch(/\bkeep\(|lastSample|requested\[/);
      expect(source).toContain('MotionGates');
    }
    // Each shake goes to the handlers listening when it was heard.
    expect(module).toContain('for id in gates.ids("shake", at: t)');
    expect(androidModule).toContain('for (id in gates.ids("shake", t))');
    // A gate is made with the time it started, on the samples' clock.
    expect(module).toContain(
      'since: self.clock.milliseconds(ProcessInfo.processInfo.systemUptime)',
    );
    // A watch that stops, or the app leaving, takes its held sample's timer
    // with it.
    expect(swiftFunction('removeWatch')).toContain(
      'self.awaiting.removeValue(forKey: id)?.cancel()',
    );
    expect(androidModule).toContain(
      'awaiting.remove(key)?.let(handler::removeCallbacks)',
    );
    // Adding an id again replaces its gate and retires the old one's timer.
    expect(swiftFunction('addWatch')).toContain(
      'self.awaiting.removeValue(forKey: id)?.cancel()',
    );
    expect(
      androidModule.match(/val key = watchId\(id\) \?: return/g),
    ).toHaveLength(2);
    expect(module.match(/cancelAwaiting\(\)/g)).toHaveLength(3);
    expect(androidModule.match(/cancelAwaiting\(\)/g)).toHaveLength(3);
    // A heading is stamped with when iOS determined it, not when the main
    // thread got round to the delegate.
    expect(swiftFunction('locationManager')).toContain(
      'Date().timeIntervalSince(newHeading.timestamp)',
    );
    // Unless the system's time changed between the two, which would give an
    // age no delivery takes.
    expect(swiftFunction('locationManager')).toContain(
      '(0..<Self.maxHeadingAge).contains(age) ? age : 0',
    );
    // An interval is kept to the longest a held sample's timer can wait, as
    // the runtime keeps it.
    expect(swiftFunction('addWatch')).toContain(
      'min(max(interval, 5), 2_147_483_647)',
    );
    expect(androidModule).toContain(
      'interval.coerceIn(5.0, Int.MAX_VALUE.toDouble())',
    );
    // An id that isn't a whole Int is refused rather than trapping.
    expect(swiftFunction('addWatch')).toContain(
      'guard let id = Int(exactly: id) else { return }',
    );
    expect(swiftFunction('removeWatch')).toContain(
      'guard let id = Int(exactly: id) else { return }',
    );
    expect(androidModule).toContain(
      'since = milliseconds(SystemClock.elapsedRealtimeNanos())',
    );
    expect(androidModule).toContain(
      'if (gate.sensor != sensor || gate.since > sample[0]) continue',
    );
  });

  it('keeps the same gate rule as the runtime on both platforms', () => {
    // The runtime's due(): a sample up to a quarter of the interval early, 4
    // ms at most, counts. A held sample goes once its interval has passed.
    expect(structSource('MotionGates')).toContain(
      'sample[0] - last < gate.interval - min(4, gate.interval / 4)',
    );
    expect(androidModule).toContain(
      'sample[0] - last < gate.interval - minOf(4.0, gate.interval / 4)',
    );
    expect(structSource('MotionGates')).toContain(
      'let wait = held.at + gate.interval - now',
    );
    expect(androidModule).toContain(
      'val wait = gate.heldAt + gate.interval - now',
    );
  });

  it('stamps every sample through the clock that counts the sleep', () => {
    // The module once added Core Motion's uptime to the epoch time of the
    // start read on the uptime too, which leaves out the time the phone
    // sleeps after the module starts. Each stamp goes through MotionClock.
    expect(module).not.toContain('epochAtBoot + uptime');
    expect(module.match(/let t = \S+\(/g)).toEqual([
      'let t = clock.milliseconds(',
      'let t = clock.milliseconds(',
      'let t = clock.milliseconds(',
    ]);
    expect(clockSource()).toContain('mach_continuous_time()');
  });

  describe.runIf(hasSwift)('compiled on this Mac', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'motion-clock-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    /**
     * Compiles MotionClock with `main`, runs it, and returns what it prints.
     */
    const run = (main: string) => {
      const source = path.join(dir, 'main.swift');
      writeFileSync(source, `import Foundation\n\n${clockSource()}\n${main}`);
      const binary = path.join(dir, 'main');
      execFileSync('xcrun', ['swiftc', source, '-o', binary], {
        stdio: 'pipe',
      });
      return execFileSync(binary, { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map(Number);
    };

    it('stamps a sample after the phone slept by the time it slept, as Date.now() moved on', () => {
      // A phone 100 s awake and 50 s asleep since it started. Its uptime and
      // its continuous time go on together while it's awake, and only the
      // continuous time while it sleeps.
      const [awake, asleep] = run(`
var uptime: TimeInterval = 100
var continuous: TimeInterval = 150
let clock = MotionClock(continuousTime: { continuous }, uptime: { uptime })
let before = clock.milliseconds(uptime)
uptime += 1; continuous += 1
print(clock.milliseconds(uptime) - before)
continuous += 300
uptime += 1; continuous += 1
print(clock.milliseconds(uptime) - before)
`);
      expect(awake).toBeCloseTo(1000, 6);
      // 2 s awake and 300 s asleep since the first sample: Date.now() moved
      // on 302 s, and the stamp does too. On the uptime alone it was 2 s.
      expect(asleep).toBeCloseTo(302_000, 6);
    }, 60_000);

    /**
     * Compiles MotionGates with `main`, runs it, and returns the JSON it
     * prints on each line.
     */
    const runGates = (main: string) => {
      const source = path.join(dir, 'gates.swift');
      writeFileSync(
        source,
        `import Foundation\n\n${structSource('MotionGates')}\n${main}`,
      );
      const binary = path.join(dir, 'gates');
      execFileSync('xcrun', ['swiftc', source, '-o', binary], {
        stdio: 'pipe',
      });
      return execFileSync(binary, { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown);
    };

    it('spaces a watch slower than another by its own interval, over every sample the sensor sends', () => {
      // Samples every 10 ms, as Android may send them, to watches of 25 and
      // 40 ms. One gate at 25 ms passed 0, 30, 60 and 90, and the 40 ms
      // watch got 0 and 60 of them. At 25 ms, as the sensor runs for the
      // faster watch, there's no sample at 40 or 80: the slower one gets the
      // first after its interval.
      const [fast, slow, quantized] = runGates(`
func run(every step: Double) -> [Int: [Double]] {
  var gates = MotionGates()
  gates.add(1, "acceleration", interval: 25)
  gates.add(2, "acceleration", interval: 40)
  var got: [Int: [Double]] = [1: [], 2: []]
  for t in stride(from: 0.0, through: 120, by: step) {
    for id in gates.offer("acceleration", [t, 0, 0, 9.8], now: t).due { got[id]!.append(t) }
  }
  return got
}
print(run(every: 10)[1]!)
print(run(every: 10)[2]!)
print(run(every: 25)[2]!)
`);
      expect(fast).toEqual([0, 30, 60, 90, 120]);
      expect(slow).toEqual([0, 40, 80, 120]);
      expect(quantized).toEqual([0, 50, 100]);
    }, 60_000);

    it("gives a new watch only samples offered after it started, and leaves other sensors' alone", () => {
      const [before, after, other] = runGates(`
var gates = MotionGates()
gates.add(1, "rotation", interval: 16)
let before = gates.offer("rotation", [0, 0, 0, 1], now: 0).due
gates.add(2, "rotation", interval: 16)
gates.add(3, "heading", interval: 16)
let after = gates.offer("rotation", [5, 0, 0, 1], now: 5).due
print(before)
print(after)
print([gates.interval("rotation")!, gates.watches("orientation") ? 1 : 0])
`);
      expect(before).toEqual([1]);
      // Too soon for the first; the new one's first sample.
      expect(after).toEqual([2]);
      expect(other).toEqual([16, 0]);
    }, 60_000);

    // A heading is stamped on the main thread, then queued for the module's
    // queue, and a Core Motion or Android sensor event can be queued behind
    // addWatch: a reading measured before the watch started can come after
    // its gate was made.
    it("takes no reading measured before a gate was made, nor a shake heard before a handler's", () => {
      const [early, late, shakes] = runGates(`
var gates = MotionGates()
gates.add(1, "heading", interval: 100, since: 1000)
gates.add(2, "shake", interval: 0, since: 1000)
gates.add(3, "shake", interval: 0, since: 1500)
let early = gates.offer("heading", [990, 45, -1, 5], now: 1010)
let late = gates.offer("heading", [1005, 50, -1, 5], now: 1010).due
print([early.due, early.held])
print(late)
print(gates.ids("shake", at: 1200))
`);
      // Neither sent nor held, so it can't come later either.
      expect(early).toEqual([[], []]);
      expect(late).toEqual([1]);
      expect(shakes).toEqual([2]);
    }, 60_000);

    it('sends a held reading once nothing newer comes within the interval', () => {
      // iOS reports a heading only as it turns: 0° then 45° 200 ms later,
      // then the phone stays still. The 45° reading used to be dropped.
      const lines = runGates(`
var gates = MotionGates()
gates.add(7, "heading", interval: 1000)
func show(_ s: MotionGates.Settled) -> String {
  switch s {
  case .none: return "\\"none\\""
  case .wait(let ms): return "{\\"wait\\":\\(ms)}"
  case .send(let sensor, let sample): return "{\\"\\(sensor)\\":\\(sample)}"
  }
}
print(gates.offer("heading", [0, 0, -1, 5], now: 0).due)
print(gates.offer("heading", [200, 45, -1, 5], now: 200).held)
print(show(gates.settle(7, now: 1000)))
// A newer reading replaces it, and the wait runs from that one.
_ = gates.offer("heading", [300, 50, -1, 5], now: 300)
print(show(gates.settle(7, now: 1200)))
print(show(gates.settle(7, now: 1299.5)))
print(show(gates.settle(7, now: 1300)))
// Its own time counts as the last: the next reading is due as it comes.
print(gates.offer("heading", [1300, 60, -1, 5], now: 1300).due)
// Dropped when the app leaves, and with its gate.
_ = gates.offer("heading", [1400, 70, -1, 5], now: 1400)
gates.dropHeld()
print(show(gates.settle(7, now: 3000)))
_ = gates.offer("heading", [1500, 80, -1, 5], now: 1500)
gates.remove(7)
print(show(gates.settle(7, now: 3000)))
`);
      expect(lines).toEqual([
        [7],
        [7],
        { wait: 200 },
        { wait: 100 },
        // Within a millisecond of its time, for a timer's rounding.
        { heading: [300, 50, -1, 5] },
        'none',
        [7],
        'none',
        'none',
      ]);
    }, 60_000);

    it('sends a due sample in place of the one held', () => {
      const lines = runGates(`
var gates = MotionGates()
gates.add(1, "acceleration", interval: 100)
_ = gates.offer("acceleration", [0, 1, 0, 0], now: 0)
print(gates.offer("acceleration", [50, 2, 0, 0], now: 50).held)
print(gates.offer("acceleration", [100, 3, 0, 0], now: 100).due)
switch gates.settle(1, now: 1000) {
case .none: print("\\"none\\"")
default: print("\\"held\\"")
}
`);
      expect(lines).toEqual([[1], [1], 'none']);
    }, 60_000);

    it("stamps a sample taken now with the time now, on the Mac's own clocks", () => {
      const [offset] = run(`
let clock = MotionClock()
let stamp = clock.milliseconds(ProcessInfo.processInfo.systemUptime)
print(stamp - Date().timeIntervalSince1970 * 1000)
`);
      expect(Math.abs(offset!)).toBeLessThan(100);
    }, 60_000);
  });
});
