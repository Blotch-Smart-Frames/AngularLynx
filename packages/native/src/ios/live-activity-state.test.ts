import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';

/**
 * CI's unit tests run on Linux, which has no swiftc. Its iOS build compiles
 * these files, and a Mac runs them here.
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

const SOURCES = ['LiveActivityState.swift', 'LiveActivityLog.swift'].map(
  (file) => path.join(TEMPLATES_DIR, 'ios/App', file),
);

/** Runs each case and prints what came of it, as one JSON object. */
const MAIN = String.raw`
import Foundation

struct Values: Codable, Hashable {
  struct Stop: Codable, Hashable { let name: String }
  let driver: String
  let stopsBefore: Int
  var stops: [Stop]?
}
struct Optionals: Codable, Hashable { var driver: String? }

var results: [String: Any] = [:]

func read<V: Codable & Hashable>(_ content: String, _ values: V.Type) -> String {
  do {
    let state = try LiveActivityState<V>.read(content)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(data: try encoder.encode(state), encoding: .utf8)!
  } catch let failure as LiveActivityFailure {
    return "\(failure.code): \(failure.message ?? "")"
  } catch {
    return "threw something else"
  }
}
let sam = #""values":{"driver":"Sam","stopsBefore":2}"#
results["read"] = [
  "all of it": read(
    #"{"title":"Sam","text":"a/b","shortText":"12","progress":0.5,"endsAt":1800000000123,\#(sam)}"#,
    Values.self),
  "only a title": read(#"{"title":"Sam"}"#, NoLiveActivityValues.self),
  "values nobody reads": read(#"{"title":"Sam","values":{"a":1}}"#, NoLiveActivityValues.self),
  "more than the struct has": read(
    #"{"title":"Sam","values":{"driver":"Sam","stopsBefore":2,"a":1}}"#, Values.self),
  "values that may be left out": read(#"{"title":"Sam"}"#, Optionals.self),
  "no values": read(#"{"title":"Sam"}"#, Values.self),
  "one missing": read(#"{"title":"Sam","values":{"driver":"Secret"}}"#, Values.self),
  "one of another type": read(
    #"{"title":"Sam","values":{"driver":"Secret","stopsBefore":"two"}}"#, Values.self),
  "a null": read(#"{"title":"Sam","values":{"driver":null,"stopsBefore":2}}"#, Values.self),
  "a fraction": read(#"{"title":"Sam","values":{"driver":"S","stopsBefore":2.5}}"#, Values.self),
  "one in a list": read(
    #"{"title":"Sam","values":{"driver":"S","stopsBefore":2,"stops":[{"name":"a"},{}]}}"#,
    Values.self),
]

let past = try LiveActivityState<NoLiveActivityValues>.read(#"{"title":"a","endsAt":1000}"#)
let later = try LiveActivityState<NoLiveActivityValues>.read(#"{"title":"a","endsAt":9e12}"#)
results["countdown"] = [
  past.countdown!.lowerBound == past.countdown!.upperBound,
  later.countdown!.contains(Date()),
]

let start = Date(timeIntervalSince1970: 0)
let hour = 3600.0
func entry(_ id: String, at hours: Double = 0) -> LiveActivityLog.Entry {
  LiveActivityLog.Entry(id: id, kind: "timer", route: "/" + id, startedAt: start + hours * hour)
}
func gone(_ log: inout LiveActivityLog) -> [String] {
  log.takeGone().map { "\($0.id) \($0.kind) \($0.route ?? "") \($0.reason.rawValue)" }
}
func log(_ change: (inout LiveActivityLog) -> Void) -> [String] {
  var log = LiveActivityLog()
  for id in ["a", "b", "c"] { log.add(entry(id)) }
  change(&log)
  // What's kept when the app closes is all there is.
  log = try! JSONDecoder().decode(LiveActivityLog.self, from: JSONEncoder().encode(log))
  return log.shown.map(\.id) + gone(&log) + gone(&log)
}
results["log"] = [
  "dismissed": log { _ = $0.went("b", .dismissed) },
  "ended, then dismissed": log {
    _ = $0.went("b", .ended)
    _ = $0.went("b", .dismissed)
  },
  "ended by the app": log {
    $0.forget("b")
    _ = $0.went("b", .ended)
  },
  "added twice": log { $0.add(entry("a", at: 1)) },
  "gone while closed": log { $0.keep(only: ["b"], now: start + 2 * hour) },
  "gone after its time": log {
    $0.add(entry("d", at: 7))
    $0.keep(only: ["b"], now: start + 8 * hour)
  },
]
var many = LiveActivityLog()
for index in 0..<60 {
  many.add(entry("\(index)"))
  _ = many.went("\(index)", .ended)
}
let kept = gone(&many)
results["many"] = [kept.count, kept.first!] as [Any]

print(String(data: try JSONSerialization.data(withJSONObject: results), encoding: .utf8)!)
`;

describe.runIf(hasSwift)("the live activities' Swift", () => {
  let dir: string;
  let results: Record<string, unknown>;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-activity-swift-'));
    const main = path.join(dir, 'main.swift');
    writeFileSync(main, MAIN);
    const binary = path.join(dir, 'activities');
    execFileSync('xcrun', [
      'swiftc',
      '-swift-version',
      '5',
      ...SOURCES,
      main,
      '-o',
      binary,
    ]);
    results = JSON.parse(execFileSync(binary, { encoding: 'utf8' }));
  }, 120_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads what the runtime sent, and writes it the same', () => {
    expect(results['read']).toEqual({
      'all of it':
        '{"endsAt":1800000000123,"progress":0.5,"shortText":"12","text":"a/b","title":"Sam","values":{"driver":"Sam","stopsBefore":2}}',
      'only a title': '{"title":"Sam"}',
      'values nobody reads': '{"title":"Sam"}',
      'more than the struct has':
        '{"title":"Sam","values":{"driver":"Sam","stopsBefore":2}}',
      'values that may be left out': '{"title":"Sam","values":{}}',
      // Each names the value that's wrong, and nothing of what's in it.
      'no values':
        "invalid-values: values is missing, which this activity's Swift needs.",
      'one missing':
        "invalid-values: values.stopsBefore is missing, which this activity's Swift needs.",
      'one of another type':
        "invalid-values: values.stopsBefore has to be Int for this activity's Swift.",
      'a null':
        "invalid-values: values.driver has to be String for this activity's Swift.",
      'a fraction':
        "invalid-values: This activity's Swift can't read its values. A number with a fraction needs a Double.",
      'one in a list':
        "invalid-values: values.stops[1].name is missing, which this activity's Swift needs.",
    });
  });

  it('counts down to a time that may have passed', () => {
    expect(results['countdown']).toEqual([true, true]);
  });

  it('knows which went without the app, once, and why', () => {
    expect(results['log']).toEqual({
      dismissed: ['a', 'c', 'b timer /b dismissed'],
      'ended, then dismissed': ['a', 'c', 'b timer /b ended'],
      'ended by the app': ['a', 'c'],
      'added twice': ['a', 'b', 'c'],
      'gone while closed': [
        'b',
        'a timer /a dismissed',
        'c timer /c dismissed',
      ],
      'gone after its time': [
        'b',
        'a timer /a ended',
        'c timer /c ended',
        'd timer /d dismissed',
      ],
    });
    // For an app that never asks, the latest stay.
    expect(results['many']).toEqual([50, '10 timer /10 ended']);
  });
});
