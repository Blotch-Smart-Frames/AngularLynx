import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';
import { IOS_WATCH_APP_SOURCE } from './project.ts';

const module = readFileSync(
  path.join(TEMPLATES_DIR, 'ios', IOS_WATCH_APP_SOURCE),
  'utf8',
);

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
 * What the module keeps on the phone, which is plain Foundation: its files, in
 * a folder of the test's own, and what each step of `MAIN` found.
 */
const MAIN = `
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let folder = root.appendingPathComponent("unread", isDirectory: true)
func say(_ name: String, _ value: Any) {
  let line = try! JSONSerialization.data(withJSONObject: [name, value])
  print(String(data: line, encoding: .utf8)!)
}
func item(_ id: String) -> WatchMessageItem { WatchMessageItem(id: id, json: id) }

var box = WatchMessageBox(folder: folder, most: 3)
say("empty", box.isEmpty)
for id in ["../../out", "b", "c"] { _ = box.add(item(id)) }
say("order", box.all().map(\\.id))
say("repeated", [box.add(item("b")), box.all().count])
say("names", try! FileManager.default.contentsOfDirectory(atPath: folder.path))
say("excluded", try! folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup!)
box = WatchMessageBox(folder: folder, most: 3)
say("again", box.all().map(\\.id))
say("dropped", box.add(item("d")))
say("newest", box.all().map(\\.id))
say("removed", [box.remove("c"), box.remove("c")])
say("left", box.all().map(\\.id))

let many = WatchMessageBox(folder: root.appendingPathComponent("many"), most: 100)
let group = DispatchGroup()
for i in 0..<80 { DispatchQueue.global().async(group: group) { _ = many.add(item(String(i / 2))) } }
group.wait()
say("many", many.all().count)

// A file is where the folder should be, as on a phone that can't write.
let blocked = root.appendingPathComponent("blocked")
try! Data().write(to: blocked)
let full = WatchMessageBox(folder: blocked, most: 2)
for id in ["a", "b", "c"] { _ = full.add(item(id)) }
say("unwritten", full.all().map(\\.id))
say("unwritten removed", full.remove("b"))
say("unwritten left", full.all().map(\\.id))
`;

describe.runIf(hasSwift)('the messages the iOS shell keeps', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-watch-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let found: Record<string, unknown>;

  beforeAll(() => {
    const start = module.indexOf('/// A message in a WatchMessageBox.');
    const end = module.indexOf('/// The session with the watch,');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const source = path.join(dir, 'main.swift');
    writeFileSync(
      source,
      `import Foundation\n${module.slice(start, end)}\n${MAIN}`,
    );
    const binary = path.join(dir, 'watch');
    execFileSync('xcrun', ['swiftc', '-o', binary, source], { stdio: 'pipe' });
    const lines = execFileSync(binary, [dir], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    found = Object.fromEntries(
      lines
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as [string, unknown]),
    );
  }, 120_000);

  it('keeps them in order, each once, for the next run of the app', () => {
    expect(found).toMatchObject({
      empty: true,
      order: ['../../out', 'b', 'c'],
      repeated: [0, 3],
      again: ['../../out', 'b', 'c'],
      removed: [true, true],
      left: ['b', 'd'],
    });
  });

  it("names no file after an id, which could lead out of the folder, and stays out of the phone's backups", () => {
    const names = found['names'] as string[];
    expect(names).toHaveLength(3);
    for (const name of names) expect(name).toMatch(/^\d{15}\.json$/);
    expect(found['excluded']).toBe(true);
  });

  it('drops the oldest at the limit', () => {
    expect(found).toMatchObject({ dropped: 1, newest: ['b', 'c', 'd'] });
  });

  it('keeps each once when many threads add them, and each comes twice', () => {
    expect(found['many']).toBe(40);
  });

  it("keeps what it can't write until the app ends", () => {
    expect(found).toMatchObject({
      unwritten: ['b', 'c'],
      'unwritten removed': true,
      'unwritten left': ['c'],
    });
  });
});

it('writes the files so that a locked phone can, once it was unlocked', () => {
  expect(module).toContain(
    '[.atomic, .completeFileProtectionUntilFirstUserAuthentication]',
  );
});
