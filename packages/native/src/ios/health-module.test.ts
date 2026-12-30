import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';

const module = readFileSync(
  path.join(TEMPLATES_DIR, 'ios/App/HealthModule.swift'),
  'utf8',
);

/**
 * The module's own function that starts with `head`, up to `end` or the brace
 * that closes it.
 */
const functionSource = (head: string, end = '\n  }\n') => {
  const start = module.indexOf(`func ${head}`);
  expect(start, head).toBeGreaterThan(-1);
  return module.slice(start, module.indexOf(end, start) + end.length);
};

/** swiftc runs only on a Mac, and CI's unit tests run on Linux. */
const hasSwift = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * The module's functions on a phone that has steps and weight, and no time in
 * daylight, as before iOS 17. A Mac has no Health data, so HealthKit itself
 * would answer all of them the same.
 */
const mainSource = () => `import Foundation

typealias LynxCallbackBlock = (Any) -> Void
struct HKObjectType: Hashable {
  let name: String
  static func quantityType(forIdentifier name: String) -> HKObjectType? { .init(name: name) }
}
enum HKHealthStore {
  static var hasData = true
  static func isHealthDataAvailable() -> Bool { hasData }
}

final class Health {
  static let metrics = ["steps": (type: "steps", unit: ""), "weight": (type: "weight", unit: "")]
  static func type(named name: String) -> HKObjectType? {
    metrics[name].flatMap { HKObjectType.quantityType(forIdentifier: $0.type) }
  }

  /// What the module asks HealthKit about.
  var asked: [String] = []
  func ask(
    for types: Set<HKObjectType>, or callback: LynxCallbackBlock, _ done: () -> Void
  ) {
    asked = types.map(\\.name).sorted()
    done()
  }
  func status(
    of types: Set<HKObjectType>, or callback: LynxCallbackBlock, _ done: (String) -> Void
  ) {
    done("asked about \\(types.map(\\.name).sorted().joined(separator: " and "))")
  }

  ${functionSource('permission(')}
  ${functionSource('requestPermission(')}
  ${functionSource('readings(', '    let hourly').replace(/ {4}let hourly$/, '')}
    ask(for: [type], or: callback) { callback(["readings": [start, end].count]) }
  }
  private static ${functionSource('types(')}
  private static ${functionSource('range(')}
  private static ${functionSource('failure(_ code')}
}

let health = Health()
func say(_ name: String, _ call: (@escaping LynxCallbackBlock) -> Void) {
  health.asked = []
  call { answer in
    var line = answer as! [String: Any]
    line["message"] = nil
    line["name"] = name
    line["sheet"] = health.asked
    print(String(data: try! JSONSerialization.data(withJSONObject: line), encoding: .utf8)!)
  }
}
func readings(_ metric: String, end: Int = 2) -> [String: Any] {
  ["metric": metric, "start": 1, "end": end]
}

let lacking = ["data": ["timeInDaylight"]]
let some = ["data": ["steps", "timeInDaylight", "weight"]]
say("permission lacking") { health.permission(lacking, callback: $0) }
say("permission some") { health.permission(some, callback: $0) }
say("request lacking") { health.requestPermission(lacking, callback: $0) }
say("request some") { health.requestPermission(some, callback: $0) }
say("readings lacking") { health.readings(readings("timeInDaylight"), callback: $0) }
say("readings some") { health.readings(readings("steps"), callback: $0) }
say("readings backwards") { health.readings(readings("steps", end: 0), callback: $0) }
HKHealthStore.hasData = false
say("request without Health") { health.requestPermission(some, callback: $0) }
`;

describe("the iOS shell's HealthModule, asked for data iOS lacks", () => {
  it('names the metric that came with iOS 17 only there', () => {
    expect(module).toMatch(
      /if #available\(iOS 17\.0, \*\) \{\s*metrics\["timeInDaylight"\]/,
    );
  });

  it('answers a permission as unsupported, and a read as unavailable', () => {
    for (const name of ['permission(', 'requestPermission(']) {
      expect(functionSource(name)).toMatch(
        /let types = Self\.types\(for: options\) else \{\s*callback\(\["permission": "unsupported"\]\)/,
      );
    }
    expect(functionSource('readings(')).toMatch(
      /quantityType\(forIdentifier: metric\.type\)\s*else \{\s*callback\(Self\.failure\("unavailable"/,
    );
  });

  describe.runIf(hasSwift)('compiled on this Mac', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-health-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const answers = new Map<unknown, Record<string, unknown>>();

    beforeAll(() => {
      const source = path.join(dir, 'main.swift');
      writeFileSync(source, mainSource());
      const binary = path.join(dir, 'health');
      execFileSync('xcrun', ['swiftc', '-o', binary, source], {
        stdio: 'pipe',
      });
      for (const line of execFileSync(binary, { encoding: 'utf8' })
        .trim()
        .split('\n')) {
        const { name, ...answer } = JSON.parse(line) as Record<string, unknown>;
        answers.set(name, answer);
      }
      // Compiling takes seconds, and longer on a busy Mac.
    }, 120_000);

    it('has no permission for it, and opens no sheet', () => {
      const unsupported = { permission: 'unsupported', sheet: [] };
      expect(answers.get('permission lacking')).toEqual(unsupported);
      expect(answers.get('request lacking')).toEqual(unsupported);
      expect(answers.get('request without Health')).toEqual(unsupported);
    });

    it('asks about the rest when it comes with data iOS has', () => {
      const permission = 'asked about steps and weight';
      expect(answers.get('permission some')).toEqual({ permission, sheet: [] });
      expect(answers.get('request some')).toEqual({
        permission,
        sheet: ['steps', 'weight'],
      });
    });

    it('has no such data to read', () => {
      expect(answers.get('readings lacking')).toEqual({
        error: 'unavailable',
        sheet: [],
      });
      expect(answers.get('readings some')).toEqual({
        readings: 2,
        sheet: ['steps'],
      });
    });

    it('still fails for a range that ends before it starts', () => {
      expect(answers.get('readings backwards')).toEqual({
        error: 'failed',
        sheet: [],
      });
    });
  });
});
