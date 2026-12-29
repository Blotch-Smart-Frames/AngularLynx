import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEMPLATES_DIR } from '../generate.ts';

const source = (file: string) =>
  path.join(TEMPLATES_DIR, 'ios/App', `${file}.swift`);

const [command, ...compiler] =
  process.platform === 'darwin'
    ? (['xcrun', 'swiftc'] as const)
    : (['swiftc'] as const);

/**
 * Whether to compile the file and run it. CI always does, on GitHub's Linux
 * machines, which come with Swift: without it the tests fail there, rather
 * than skip unseen. Somebody's own machine can do without.
 */
const hasSwift = (() => {
  if (process.env['CI']) return true;
  try {
    execFileSync(command, [...compiler, '--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * Runs the steps it reads, and prints what the ones that ask something got, as
 * one JSON array. Each account has a store, which every phone that's signed in
 * to it shares. A phone nobody is signed in on has one of its own.
 */
const MAIN = String.raw`
import Foundation

final class Account {
  var values: [String: Any] = [:]
}

final class Cloud: SyncedStore {
  var account = Account()
  /// What the app took out or put in, in order.
  var sent: [String] = []

  var dictionaryRepresentation: [String: Any] { account.values }
  func object(forKey key: String) -> Any? { account.values[key] }
  func set(_ text: String?, forKey key: String) {
    sent.append(key)
    account.values[key] = text
  }
  func removeObject(forKey key: String) {
    sent.append(key)
    account.values[key] = nil
  }
  func synchronize() -> Bool { true }
}

final class Phone {
  let name: String
  let file: URL
  let cloud = Cloud()
  var marks = 0
  var told: [[String]] = []
  var values: SyncedValues!

  init(_ name: String) {
    self.name = name
    file = folder.appendingPathComponent("\(name)/values.json")
    launch()
  }

  func launch() {
    values = SyncedValues(
      file: file, cloud: cloud,
      makeId: { [unowned self] in
        self.marks += 1
        return "\(self.name)\(self.marks)"
      },
      tell: { [unowned self] in self.told.append($0) })
  }
}

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let files = FileManager.default
let steps =
  try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())
  as! [[Any]]
var accounts: [String: Account] = [:]
var phones: [String: Phone] = [:]
var phone: Phone!
var results: [Any] = []

func run(_ step: [Any]) throws -> Any? {
  let command = step[0] as! String
  let argument: Any = step.count > 1 ? step[1] : NSNull()
  switch command {
  case "phone":
    let name = argument as! String
    phone = phones[name] ?? Phone(name)
    phones[name] = phone
  case "launch":
    phone.launch()
  case "signs in":
    let name = argument as! String
    accounts[name] = accounts[name] ?? Account()
    phone.cloud.account = accounts[name]!
  case "signs out":
    phone.cloud.account = Account()
  case "arrives":
    for (key, value) in argument as! [String: Any] {
      phone.cloud.account.values[key] = value is NSNull ? nil : value
    }
  case "loses iCloud's data":
    phone.cloud.account.values = [:]
  case "hears":
    let news: [String: SyncedValues.News] = [
      "new account": .newAccount, "first download": .firstDownload, "change": .other,
    ]
    try phone.values.hear(news[argument as! String]!)
  case "saves":
    let key = argument as! String
    let was = try phone.values.read([key]).entries[key]
    let entry = step[2] as? String
    guard try phone.values.write([.init(key: key, was: was, entry: entry)]) else {
      return "not saved"
    }
  case "writes":
    let changes = (argument as! [[String: Any]]).map {
      SyncedValues.Change(
        key: $0["key"] as! String, was: $0["was"] as? String, entry: $0["entry"] as? String)
    }
    return try phone.values.write(changes)
  case "reads":
    return try phone.values.read(argument as? [String]).entries
  case "counts":
    let reading = try phone.values.read(nil)
    return [reading.count, reading.bytes]
  case "syncs":
    return try phone.values.sync()
  case "store":
    return phone.cloud.account.values
  case "sent":
    defer { phone.cloud.sent = [] }
    return phone.cloud.sent.sorted()
  case "told":
    defer { phone.told = [] }
    return phone.told
  case "restores":
    let name = argument as! String
    let restored = Phone(name)
    try files.createDirectory(
      at: restored.file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try files.copyItem(at: phone.file, to: restored.file)
    phone = restored
    phones[name] = restored
  case "deletes the app":
    try files.removeItem(at: phone.file)
    phone.launch()
  case "file is":
    try files.createDirectory(
      at: phone.file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data((argument as! String).utf8).write(to: phone.file)
    phone.launch()
  case "files":
    let names = try files.contentsOfDirectory(
      atPath: phone.file.deletingLastPathComponent().path)
    return try names.sorted().map {
      try String(
        contentsOf: phone.file.deletingLastPathComponent().appendingPathComponent($0),
        encoding: .utf8)
    }
  case "locks the file":
    try files.setAttributes([.posixPermissions: 0], ofItemAtPath: phone.file.path)
  case "unlocks the file":
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: phone.file.path)
  case "locks the folder":
    try files.setAttributes(
      [.posixPermissions: 0o500], ofItemAtPath: phone.file.deletingLastPathComponent().path)
  case "unlocks the folder":
    try files.setAttributes(
      [.posixPermissions: 0o700], ofItemAtPath: phone.file.deletingLastPathComponent().path)
  case "newest":
    return SyncedValues.newest(argument as! String, step[2] as! String)
  default:
    fatalError(command)
  }
  return nil
}

for step in steps {
  do {
    if let result = try run(step) { results.append(result) }
  } catch let failure as SyncedValues.Failure {
    results.append(["error": failure.code])
  }
}
print(String(decoding: try JSONSerialization.data(withJSONObject: results), as: UTF8.self))
`;

type Step = readonly [command: string, ...rest: unknown[]];

const PREFIX = 'angular-lynx-phone:';
const MARK = '{"version":1}';

/**
 * The marks with these ids, as they are in a store.
 */
const marks = (...ids: string[]) =>
  Object.fromEntries(ids.map((id) => [PREFIX + id, MARK]));

const entry = (changed: number, value?: unknown) =>
  JSON.stringify({ version: 1, changed, value });

/**
 * How many bytes keys and their texts take.
 */
const size = (texts: Readonly<Record<string, string>>) =>
  Buffer.byteLength(Object.entries(texts).flat().join(''));

describe("the iOS shell's synced values", () => {
  it('gives iCloud a value in one place, which looks for the mark first', () => {
    const swift = readFileSync(source('SyncedValues'), 'utf8');
    expect(swift.match(/^import .*$/gm)).toEqual(['import Foundation']);
    expect(swift.match(/cloud\.(set|removeObject)\(.*?\)/g)).toEqual([
      'cloud.set(entry, forKey: key)',
      'cloud.removeObject(forKey: key)',
      'cloud.set(Self.markText, forKey: mark)',
    ]);
    const send = swift.slice(swift.indexOf('private func send('));
    expect(send.split('\n')[1]).toBe('    guard isInStore else { return }');
    // The module gives it the store and does nothing else with it.
    expect(readFileSync(source('SyncedStorageModule'), 'utf8')).not.toMatch(
      /\.(set|removeObject|dictionaryRepresentation)\b/,
    );
  });
});

describe.runIf(hasSwift)('the synced values, compiled', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-synced-'));
  const binary = path.join(dir, 'values');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  beforeAll(() => {
    const main = path.join(dir, 'main.swift');
    writeFileSync(main, MAIN);
    execFileSync(
      command,
      [
        ...compiler,
        '-swift-version',
        '5',
        source('SyncedValues'),
        main,
        '-o',
        binary,
      ],
      { stdio: 'pipe' },
    );
    // Compiling takes seconds, and longer on a busy machine.
  }, 180_000);

  /**
   * Runs `steps` on phones that have nothing yet, the first of them `mine`.
   */
  const run = (...steps: Step[]): unknown[] =>
    JSON.parse(
      execFileSync(binary, [mkdtempSync(path.join(dir, 'run-'))], {
        encoding: 'utf8',
        input: JSON.stringify([['phone', 'mine'], ...steps]),
      }),
    );

  /** What another person's store has: a phone of theirs, and its values. */
  const theirs = { ...marks('theirs'), units: entry(9, 'theirs') };

  describe('whose values they are', () => {
    it("reads what's in the store on a new phone, and puts its mark there", () => {
      expect(
        run(
          ['signs in', 'B'],
          ['arrives', theirs],
          ['reads'],
          ['store'],
          ['sent'],
          ['told'],
          ['syncs'],
        ),
      ).toEqual([
        { units: entry(9, 'theirs') },
        { ...theirs, ...marks('mine1') },
        [PREFIX + 'mine1'],
        [['units']],
        true,
      ]);
    });

    it('does the same after the app was deleted and installed again', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['deletes the app'],
          ['reads'],
          ['saves', 'theme', entry(6, 'dark')],
          ['store'],
        ),
      ).toEqual([
        { units: entry(5, 'mine') },
        {
          ...marks('mine1', 'mine2'),
          units: entry(5, 'mine'),
          theme: entry(6, 'dark'),
        },
      ]);
    });

    it('sends nothing of A to B, and shows nothing of it, when the account changed while the app was closed', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(500, 'mine')],
          ['saves', 'secret', entry(500, 'mine')],
          ['sent'],
          ['signs in', 'B'],
          ['arrives', theirs],
          ['launch'],
          ['syncs'],
          ['reads'],
          ['sent'],
          ['store'],
        ),
      ).toEqual([
        [PREFIX + 'mine1', 'secret', 'units'],
        true,
        { units: entry(9, 'theirs') },
        [PREFIX + 'mine2'],
        { ...theirs, ...marks('mine2') },
      ]);
    });

    it.each(['new account', 'first download', 'change'])(
      'does the same while the app is open, whether iOS calls it a %s or not',
      (news) => {
        expect(
          run(
            ['signs in', 'A'],
            ['saves', 'units', entry(500, 'mine')],
            ['saves', 'secret', entry(500, 'mine')],
            // The copy is from an earlier run of the app.
            ['launch'],
            ['reads'],
            ['sent'],
            ['signs in', 'B'],
            ['arrives', theirs],
            ['hears', news],
            ['told'],
            ['reads'],
            ['sent'],
          ),
        ).toEqual([
          { units: entry(500, 'mine'), secret: entry(500, 'mine') },
          [PREFIX + 'mine1', 'secret', 'units'],
          [['secret', 'units']],
          { units: entry(9, 'theirs') },
          [PREFIX + 'mine2'],
        ]);
      },
    );

    it("keeps A's values, and what is saved after, from a store with nothing in it", () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'list', entry(5, ['a'])],
          ['signs in', 'B'],
          ['launch'],
          ['syncs'],
          ['reads'],
          // It can be made of A's.
          ['saves', 'list', entry(6, ['a', 'b'])],
          ['reads'],
          ['store'],
          // B's values arrive after all.
          ['arrives', theirs],
          ['reads'],
          ['store'],
        ),
      ).toEqual([
        false,
        { list: entry(5, ['a']) },
        { list: entry(6, ['a', 'b']) },
        {},
        { units: entry(9, 'theirs') },
        { ...theirs, ...marks('mine2') },
      ]);
    });

    it('starts B with nothing when iOS says the account is new, and sends what B saves', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['signs in', 'B'],
          ['hears', 'new account'],
          ['told'],
          ['reads'],
          ['launch'],
          ['reads'],
          ['saves', 'theme', entry(6, 'dark')],
          ['store'],
        ),
      ).toEqual([
        [['units']],
        {},
        {},
        { ...marks('mine2'), theme: entry(6, 'dark') },
      ]);
    });

    it('goes on as A after A signed out and in again, with what was saved in between', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'metric')],
          ['signs out'],
          ['launch'],
          ['reads'],
          ['saves', 'theme', entry(6, 'dark')],
          ['store'],
          ['signs in', 'A'],
          ['arrives', { units: entry(7, 'imperial') }],
          ['told'],
          ['hears', 'new account'],
          ['told'],
          ['reads'],
          ['store'],
        ),
      ).toEqual([
        { units: entry(5, 'metric') },
        {},
        [],
        [['units']],
        { units: entry(7, 'imperial'), theme: entry(6, 'dark') },
        {
          ...marks('mine1'),
          units: entry(7, 'imperial'),
          theme: entry(6, 'dark'),
        },
      ]);
    });

    it("brings A's values back with A, says which keys differ, and keeps B's from A", () => {
      const a = { units: entry(5, 'a'), same: entry(1, 1), only: entry(5, 1) };
      const b = { units: entry(9, 'b'), same: entry(1, 1), theme: entry(9, 1) };
      expect(
        run(
          ['signs in', 'A'],
          ...Object.entries(a).map((saved): Step => ['saves', ...saved]),
          ['signs in', 'B'],
          ['arrives', { ...marks('theirs'), ...b }],
          ['launch'],
          ['reads'],
          ['saves', 'theme', entry(10, 2)],
          ['told'],
          ['signs in', 'A'],
          ['hears', 'change'],
          ['told'],
          ['reads'],
          ['store'],
          ['signs in', 'B'],
          ['reads'],
        ),
      ).toEqual([
        b,
        [['only', 'theme', 'units']],
        [['only', 'theme', 'units']],
        a,
        { ...marks('mine1'), ...a },
        { ...b, theme: entry(10, 2) },
      ]);
    });

    it('takes the values along when somebody signs in for the first time', () => {
      expect(
        run(
          ['saves', 'units', entry(5, 'mine')],
          ['saves', 'theme', entry(5, 'dark')],
          ['launch'],
          ['syncs'],
          // iOS adds what the account has to what was saved here.
          ['arrives', theirs],
          ['hears', 'new account'],
          ['told'],
          ['reads'],
          ['store'],
        ),
      ).toEqual([
        true,
        [['units']],
        { units: entry(9, 'theirs'), theme: entry(5, 'dark') },
        { ...theirs, ...marks('mine1'), theme: entry(5, 'dark') },
      ]);
    });

    it("reads a backup's values on a new phone at once, and sends them once the store has the mark", () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'metric')],
          ['restores', 'new'],
          ['reads'],
          ['saves', 'units', entry(6, 'imperial')],
          ['store'],
          ['signs in', 'A'],
          ['reads'],
          ['store'],
        ),
      ).toEqual([
        { units: entry(5, 'metric') },
        {},
        { units: entry(6, 'imperial') },
        { ...marks('mine1'), units: entry(6, 'imperial') },
      ]);
    });

    it('gives two phones that start together a mark each', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['phone', 'other'],
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'other')],
          ['phone', 'mine'],
          ['saves', 'theme', entry(5, 'mine')],
          ['store'],
          ['reads'],
          ['phone', 'other'],
          ['reads'],
        ),
      ).toEqual([
        {
          ...marks('mine1', 'other1'),
          units: entry(5, 'other'),
          theme: entry(5, 'mine'),
        },
        { units: entry(5, 'other'), theme: entry(5, 'mine') },
        { units: entry(5, 'other'), theme: entry(5, 'mine') },
      ]);
    });

    it('takes two marks in one store for one account, and keeps the newest of each value', () => {
      expect(
        run(
          ['saves', 'units', entry(7, 'first')],
          ['saves', 'theme', entry(8, 'first')],
          ['signs in', 'A'],
          ['arrives', theirs],
          ['launch'],
          ['saves', 'theme', entry(6, 'second')],
          ['told'],
          // The mark from before is late.
          ['arrives', marks('mine1')],
          ['hears', 'change'],
          ['told'],
          ['store'],
          // Either mark is enough from now on.
          ['signs in', 'B'],
          ['arrives', marks('mine1')],
          ['reads'],
        ),
      ).toEqual([
        [['theme', 'units']],
        [['theme']],
        {
          ...theirs,
          ...marks('mine1', 'mine2'),
          theme: entry(8, 'first'),
        },
        { units: entry(9, 'theirs'), theme: entry(8, 'first') },
      ]);
    });

    it("keeps the values on each phone when iCloud's are deleted, and shows a new phone's in their place once there is one", () => {
      const results = run(
        ['signs in', 'A'],
        ['saves', 'units', entry(5, 'mine')],
        ['phone', 'other'],
        ['signs in', 'A'],
        ['reads'],
        ["loses iCloud's data"],
        ['reads'],
        ['saves', 'theme', entry(6, 'other')],
        ['store'],
        ['phone', 'new'],
        ['signs in', 'A'],
        ['saves', 'units', entry(7, 'new')],
        ['phone', 'mine'],
        ['reads'],
        ['phone', 'other'],
        ['reads'],
        ['store'],
        ['files'],
      );
      const files = results.pop() as readonly string[];
      expect(results).toEqual([
        { units: entry(5, 'mine') },
        { units: entry(5, 'mine') },
        {},
        { units: entry(7, 'new') },
        { units: entry(7, 'new') },
        { ...marks('new1', 'mine2', 'other2'), units: entry(7, 'new') },
      ]);
      // Its own are still in its file, with a mark that won't come back.
      expect(JSON.parse(files[0]!)).toMatchObject({
        others: [
          {
            marks: [PREFIX + 'other1'],
            entries: { units: entry(5, 'mine'), theme: entry(6, 'other') },
          },
        ],
      });
    });

    it("waits rather than take other code's values for an account", () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['signs out'],
          ['arrives', { launches: 7, name: 'text' }],
          ['reads', ['units']],
          ['syncs'],
          ['signs in', 'A'],
          ['syncs'],
        ),
      ).toEqual([{ units: entry(5, 'mine') }, false, true]);
    });

    it("sets a copy aside for a store that's from a newer version of the app", () => {
      const newer = { units: '{"version":2,"data":"theirs"}' };
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'theme', entry(5, 'mine')],
          ['signs in', 'B'],
          ['arrives', newer],
          ['reads'],
          ['store'],
        ),
      ).toEqual([newer, { ...newer, ...marks('mine2') }]);
    });
  });

  describe("a new phone's first change, which iCloud's first download replaced", () => {
    /** iCloud's copy in place of all that the phone had. */
    const download: Step[] = [
      ['signs in', 'A'],
      ['arrives', theirs],
    ];

    it.each([
      ['before', []],
      // The app can ask for a value between the download and the news of it.
      ['after', [['reads', []]]],
    ] as const)(
      'is kept with the rest when the news comes %s a read',
      (_, meanwhile) => {
        expect(
          run(
            ['saves', 'units', entry(500, 'mine')],
            ['saves', 'theme', entry(500, 'mine')],
            ...download,
            ...meanwhile,
            ['told'],
            ['hears', 'first download'],
            ['reads'],
            ['store'],
          ).slice(-2),
        ).toEqual([
          { units: entry(500, 'mine'), theme: entry(500, 'mine') },
          {
            ...marks('theirs', meanwhile.length > 0 ? 'mine2' : 'mine1'),
            units: entry(500, 'mine'),
            theme: entry(500, 'mine'),
          },
        ]);
      },
    );

    it("loses to a newer one, as any of the person's phones does", () => {
      expect(
        run(
          ['saves', 'units', entry(5, 'mine')],
          ...download,
          ['hears', 'first download'],
          ['told'],
          ['reads'],
        ),
      ).toEqual([[['units']], { units: entry(9, 'theirs') }]);
    });

    it('is set aside when it is from an earlier run of the app', () => {
      expect(
        run(
          ['saves', 'theme', entry(5, 'mine')],
          ['launch'],
          ...download,
          ['hears', 'first download'],
          ['reads'],
          ['store'],
        ),
      ).toEqual([
        { units: entry(9, 'theirs') },
        { ...theirs, ...marks('mine2') },
      ]);
    });

    it.each<[string, ...Step[]]>([
      ['somebody else signed in', ['hears', 'new account']],
      ['somebody signed out', ['signs out'], ['syncs']],
    ])('is set aside when %s since the app started', (_, ...meanwhile) => {
      expect(
        run(
          ['saves', 'theme', entry(5, 'mine')],
          ...meanwhile,
          ...download,
          ['hears', 'first download'],
          ['reads'],
          ['store'],
        ).slice(-2),
      ).toEqual([
        { units: entry(9, 'theirs') },
        { ...theirs, ...marks('mine2') },
      ]);
    });
  });

  describe('the marks', () => {
    it('are given to nobody, and count toward the room there is', () => {
      const text = entry(5, 'é');
      expect(
        run(
          ['signs in', 'A'],
          ['arrives', marks('one', 'two')],
          ['saves', 'units', text],
          ['told'],
          ['reads'],
          ['reads', [PREFIX + 'one', PREFIX + 'mine1']],
          ['counts'],
          ['arrives', marks('three')],
          ['hears', 'change'],
          ['told'],
        ),
      ).toEqual([
        [],
        { units: text },
        {},
        [4, size({ units: text, ...marks('one', 'two', 'mine1') })],
        [],
      ]);
    });

    it('count while the store has none of them', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['signs out'],
          ['counts'],
        ),
      ).toEqual([[2, size({ units: entry(5, 'mine'), ...marks('mine1') })]]);
    });

    it('stay when the app clears or drops all it can read', () => {
      const removed = entry(Date.now());
      expect(
        run(
          ['signs in', 'A'],
          ['arrives', theirs],
          ['saves', 'theme', entry(5, 'dark')],
          [
            'writes',
            [
              { key: 'units', was: entry(9, 'theirs'), entry: removed },
              { key: 'theme', was: entry(5, 'dark'), entry: removed },
            ],
          ],
          ['store'],
          [
            'writes',
            [
              { key: 'units', was: removed },
              { key: 'theme', was: removed },
            ],
          ],
          ['store'],
          ['syncs'],
        ),
      ).toEqual([
        true,
        { ...marks('theirs', 'mine1'), units: removed, theme: removed },
        true,
        marks('theirs', 'mine1'),
        true,
      ]);
    });
  });

  describe("one account's values", () => {
    it('keep the newest of two as Android does', () => {
      const cases: readonly Record<
        'keeps' | 'ours' | 'theirs' | 'kept',
        string
      >[] = JSON.parse(
        readFileSync(
          path.join(
            TEMPLATES_DIR,
            'android/app/src/test/resources/newest-cases.json',
          ),
          'utf8',
        ),
      );
      expect(cases.length).toBeGreaterThan(20);
      const newest = run(
        ...cases.map(({ ours, theirs }): Step => ['newest', ours, theirs]),
      );
      expect(
        cases.map(({ keeps, ours }, i) => [
          keeps,
          newest[i] === ours ? 'ours' : 'theirs',
        ]),
      ).toEqual(cases.map(({ keeps, kept }) => [keeps, kept]));
    });

    it("go back when iCloud dropped this phone's newer change, and the app hears nothing", () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['saves', 'theme', entry(5, 'mine')],
          ['arrives', { units: entry(4, 'other'), theme: null }],
          ['hears', 'change'],
          ['told'],
          ['store'],
        ),
      ).toEqual([
        [],
        {
          ...marks('mine1'),
          units: entry(5, 'mine'),
          theme: entry(5, 'mine'),
        },
      ]);
    });

    it("are another phone's once it changed them, also with half an emoji in them", () => {
      const half = entry(6, '\ud83d');
      expect(half).toContain('\\ud83d');
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['arrives', { units: half, gone: entry(6) }],
          ['hears', 'change'],
          ['told'],
          ['sent'],
          ['signs out'],
          ['reads'],
        ),
      ).toEqual([
        [['gone', 'units']],
        [PREFIX + 'mine1', 'units'],
        { units: half, gone: entry(6) },
      ]);
    });

    it("change to nothing that this version can't read, or other code of the app's saved", () => {
      const newer = '{"version":2,"changed":1}';
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['arrives', { units: newer, launches: 7 }],
          ['hears', 'change'],
          ['told'],
          ['reads'],
          ['store'],
          // The phone still has its own.
          ['arrives', { units: null }],
          ['reads', ['units']],
        ),
      ).toEqual([
        [['launches', 'units']],
        { units: newer, launches: '' },
        { ...marks('mine1'), units: newer, launches: 7 },
        { units: entry(5, 'mine') },
      ]);
    });

    it('are all written, or none when one of them changed meanwhile', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'a', entry(5, 'é')],
          [
            'writes',
            [
              { key: 'b', entry: entry(6) },
              { key: 'a', was: entry(5, 'e\u0301'), entry: entry(6) },
            ],
          ],
          ['writes', [{ key: 'a', entry: entry(6) }]],
          ['reads'],
          [
            'writes',
            [
              { key: 'b', entry: entry(6) },
              { key: 'a', was: entry(5, 'é') },
            ],
          ],
          ['store'],
        ),
      ).toEqual([
        false,
        false,
        { a: entry(5, 'é') },
        true,
        { ...marks('mine1'), b: entry(6) },
      ]);
    });

    it('go back to the store but for a key that was removed long ago', () => {
      const now = Date.now();
      const old = entry(now - 200 * 24 * 60 * 60 * 1000);
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'old', old],
          ['saves', 'new', entry(now)],
          // Another phone made room.
          ['arrives', { old: null, new: null }],
          ['reads'],
          ['store'],
        ),
      ).toEqual([{ new: entry(now) }, { ...marks('mine1'), new: entry(now) }]);
    });

    it('take no key that iCloud ends the app over', () => {
      expect(
        run(
          ['writes', [{ key: 'é'.repeat(33), entry: entry(5) }]],
          ['reads'],
          ['store'],
        ),
      ).toEqual([{ error: 'failed' }, {}, {}]);
    });
  });

  describe('the file', () => {
    it("is left alone when it's from a newer version of the app", () => {
      const newer = '{"version":2,"copies":{}}';
      expect(
        run(
          ['file is', newer],
          ['signs in', 'B'],
          ['arrives', theirs],
          ['reads'],
          ['saves', 'units', entry(500, 'mine')],
          ['syncs'],
          ['files'],
          ['store'],
        ),
      ).toEqual([
        { error: 'unreadable' },
        { error: 'unreadable' },
        { error: 'unreadable' },
        [newer],
        theirs,
      ]);
    });

    it.each(['', '{"version":1,"copy"', '{"version":1}', '[]'])(
      "is set aside when it's damaged: %j",
      (damaged) => {
        const [reads, files] = run(
          ['signs in', 'A'],
          ['arrives', theirs],
          ['file is', damaged],
          ['reads'],
          ['files'],
        );
        expect(reads).toEqual({ units: entry(9, 'theirs') });
        expect(files).toEqual([expect.stringContaining('mine1'), damaged]);
      },
    );

    it('is waited for before the phone is first unlocked, and so is news of an account', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['launch'],
          ['locks the file'],
          ['signs in', 'B'],
          ['hears', 'new account'],
          ['reads'],
          ['unlocks the file'],
          ['reads'],
          ['store'],
        ),
      ).toEqual([{ error: 'failed' }, { error: 'failed' }, {}, {}]);
    });

    it('has a value before iCloud does, or neither has it', () => {
      expect(
        run(
          ['signs in', 'A'],
          ['saves', 'units', entry(5, 'mine')],
          ['locks the folder'],
          ['saves', 'units', entry(6, 'mine')],
          ['reads'],
          ['unlocks the folder'],
          ['store'],
        ),
      ).toEqual([
        { error: 'failed' },
        { units: entry(5, 'mine') },
        { ...marks('mine1'), units: entry(5, 'mine') },
      ]);
    });
  });
});
