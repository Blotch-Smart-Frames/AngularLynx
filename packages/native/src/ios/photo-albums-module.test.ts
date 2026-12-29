import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const module = readFileSync(
  fileURLToPath(
    new URL('../../templates/ios/App/PhotoAlbumsModule.swift', import.meta.url),
  ),
  'utf8',
);

/**
 * `SelectionCalls`, from its first line to the brace that closes it.
 */
const selectionCalls = () => {
  const start = module.indexOf('final class SelectionCalls {');
  expect(start).toBeGreaterThan(-1);
  return module.slice(start, module.indexOf('\n}\n', start) + 3);
};

/**
 * CI's unit tests run on Linux, which has no swiftc, so a Mac runs the class
 * and the source check stands in there.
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

/**
 * Each case has a screen the test opens and closes by hand, and a clock it
 * moves a second at a time, and prints what happened as one line.
 */
const CASES = `
final class Phone {
  var timers: [() -> Void] = []
  var screen = SelectionCalls.Screen.open
  var opens = 0
  var refuses = false
  var done: [() -> Void] = []
  var answers: [String] = []
  lazy var calls = SelectionCalls { self.timers.append($0) }

  func choose(_ name: String) -> Bool {
    calls.wait({ self.answers.append(name) }) { done in
      if self.refuses { return nil }
      self.opens += 1
      self.screen = .open
      self.done.append(done)
      return { self.screen }
    }
  }

  func second() {
    let due = timers
    timers = []
    due.forEach { $0() }
  }

  var line: String { "\\(opens) opened, answered [\\(answers.joined(separator: " "))]" }
}

func report(_ name: String, _ run: (Phone) -> [String]) {
  print("\\(name): \\(run(Phone()).joined(separator: "; "))")
}

report("shared") { phone in
  _ = phone.choose("a")
  _ = phone.choose("b")
  let before = phone.line
  phone.done[0]()
  return [before, phone.line]
}
report("gone") { phone in
  _ = phone.choose("a")
  phone.screen = .gone
  _ = phone.choose("b")
  let before = phone.line
  phone.done.last?()
  return [before, phone.line]
}
report("late") { phone in
  _ = phone.choose("a")
  phone.screen = .gone
  _ = phone.choose("b")
  phone.done[0]()
  return [phone.line]
}
report("alone") { phone in
  _ = phone.choose("a")
  phone.second()
  phone.screen = .gone
  phone.second()
  let once = phone.line
  phone.second()
  return [once, phone.line, "\\(phone.timers.count) timers"]
}
report("kept") { phone in
  _ = phone.choose("a")
  phone.screen = .gone
  phone.second()
  phone.done[0]()
  phone.second()
  return [phone.line, "\\(phone.timers.count) timers"]
}
report("open") { phone in
  _ = phone.choose("a")
  for _ in 1...600 { phone.second() }
  return [phone.line]
}
report("slow") { phone in
  _ = phone.choose("a")
  phone.screen = .opening
  _ = phone.choose("b")
  phone.second()
  phone.screen = .open
  for _ in 1...5 { phone.second() }
  return [phone.line]
}
report("never") { phone in
  _ = phone.choose("a")
  phone.screen = .opening
  phone.second()
  phone.second()
  return [phone.line]
}
report("refused") { phone in
  phone.refuses = true
  let refused = phone.choose("a")
  phone.refuses = false
  let opened = phone.choose("b")
  phone.done[0]()
  return ["\\(refused) \\(opened)", phone.line]
}
`;

describe("the iOS shell's PhotoAlbumsModule", () => {
  it("opens iOS's screen through the calls that can't get stuck", () => {
    const start = module.indexOf('func changeSelection(');
    const change = module.slice(start, module.indexOf('\n  }\n', start));
    expect(change).toContain('self.choosing.wait(');
    expect(change).toContain('return Self.look(over: presenter)');
    // It skips a screen that's closing, as the other modules' does.
    expect(module).toContain(
      'while let presented = top?.presentedViewController, !presented.isBeingDismissed {',
    );
    // The class is compiled by itself below.
    expect(selectionCalls()).not.toMatch(/UI[A-Z]|PH[A-Z]|Dispatch/);
  });

  describe.runIf(hasSwift)('compiled on this Mac', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'selection-calls-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const results = new Map<string, string>();
    beforeAll(() => {
      const source = path.join(dir, 'main.swift');
      writeFileSync(source, `import Foundation\n\n${selectionCalls()}${CASES}`);
      const binary = path.join(dir, 'main');
      execFileSync('xcrun', ['swiftc', source, '-o', binary], {
        stdio: 'pipe',
      });
      for (const line of execFileSync(binary, { encoding: 'utf8' })
        .trim()
        .split('\n')) {
        const [name = '', result = ''] = line.split(/: (.*)/);
        results.set(name, result);
      }
      // Compiling takes seconds, and longer on a busy Mac.
    }, 120_000);

    it('opens one screen for two calls at once, and answers both', () => {
      expect(results.get('shared')).toBe(
        '1 opened, answered []; 1 opened, answered [a b]',
      );
    });

    it("answers the calls that waited and opens it again once the screen is gone without iOS's word", () => {
      expect(results.get('gone')).toBe(
        '2 opened, answered [a]; 2 opened, answered [a b]',
      );
    });

    it("doesn't answer them when the earlier screen calls back late", () => {
      expect(results.get('late')).toBe('2 opened, answered [a]');
    });

    it('answers a call by itself once the screen has been gone a while', () => {
      expect(results.get('alone')).toBe(
        '1 opened, answered []; 1 opened, answered [a]; 0 timers',
      );
    });

    it('waits for iOS to call back just after the screen goes, and answers once', () => {
      expect(results.get('kept')).toBe('1 opened, answered [a]; 0 timers');
    });

    it('waits as long as the person takes', () => {
      expect(results.get('open')).toBe('1 opened, answered []');
    });

    it('shares a screen that takes a moment to open', () => {
      expect(results.get('slow')).toBe('1 opened, answered []');
    });

    it('answers when iOS never opens it', () => {
      expect(results.get('never')).toBe('1 opened, answered [a]');
    });

    it('says when it can’t open one, and opens the next', () => {
      expect(results.get('refused')).toBe('false true; 1 opened, answered [b]');
    });
  });
});
