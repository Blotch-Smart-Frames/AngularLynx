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
 * `struct MotionClock`, from its first line to the brace that closes it.
 */
const clockSource = () => {
  const start = module.indexOf('struct MotionClock {');
  expect(start).toBeGreaterThan(-1);
  return module.slice(start, module.indexOf('\n}\n', start) + 3);
};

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
