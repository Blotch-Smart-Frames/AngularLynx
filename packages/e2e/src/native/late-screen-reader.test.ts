import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunResult } from '../process.ts';
import { checkLateScreenReader, readerNodes } from './late-screen-reader.ts';
import { READER_PACKAGE, READER_SERVICE } from './screen-reader-app.ts';

const APP = 'com.example.app';

/**
 * What dumpsys prints around a service's own lines.
 */
const dumpsys = (lines: string[]) =>
  [
    `SERVICE ${READER_SERVICE} 1f2e3d pid=900 user=0`,
    '  Client:',
    ...lines.map((line) => `    ${line}`),
    '',
  ].join('\r\n');

/**
 * An emulator with the app on it, as far as the check can tell: what a
 * screen reader reaches, and what each command does. `catchesUp` says which
 * of the times a screen reader starts the app readies its open page for it.
 */
class FakePhone {
  readonly commands: string[] = [];
  readonly log: string[] = [];
  readonly settings = new Map([['touch_exploration_enabled', '0']]);
  catchesUp: (time: number) => boolean = () => true;
  /** Whether Lynx gives every element a view of its own, reader or not. */
  flattens = true;
  /** Whether it reads out what the page says to leave out. */
  readsHidden = false;
  clicks = true;
  #open = '';
  #starts = 0;
  #pages = 0;
  #readied = false;
  #count = 0;
  #lastRow = false;
  #sheet = false;

  /** The device's log, with a line from before the check. */
  readonly logcat = () =>
    ['Readied 1 elements for the screen reader', ...this.log].join('\n');

  readonly adb = async (args: string[]): Promise<RunResult> => {
    const command = args.join(' ');
    this.commands.push(command);
    return { code: 0, output: this.#run(command) };
  };

  #run(command: string): string {
    const [, link] = /-d angularlynx-e2e:\/\/(\S+)/.exec(command) ?? [];
    if (link !== undefined) {
      this.#open = link;
      if (link === 'screen-reader') {
        this.#pages++;
        this.#count = 0;
        this.#lastRow = false;
        this.#readied = this.#exploring || !this.flattens;
      }
      return '';
    }
    const [, name] = /settings get secure (\S+)/.exec(command) ?? [];
    if (name !== undefined) return `${this.settings.get(name) ?? 'null'}\n`;
    const [, put, value] = /settings put secure (\S+) (.+)/.exec(command) ?? [];
    if (put !== undefined) this.settings.set(put, value!);
    const [, gone] = /settings delete secure (\S+)/.exec(command) ?? [];
    if (gone !== undefined) this.settings.delete(gone);
    // On the button's middle, which only the sheet's has a place for.
    if (command === 'shell input tap 60 410') this.#sheet = true;
    const [, asked] =
      /dumpsys activity service \S+ReaderService (.+)/.exec(command) ?? [];
    return asked === undefined ? '' : this.#answer(asked);
  }

  get #exploring() {
    return this.settings.get('touch_exploration_enabled') === '1';
  }

  #answer(asked: string): string {
    if (this.settings.get('enabled_accessibility_services') !== READER_SERVICE)
      return 'No services match: ReaderService\n';
    if (asked.startsWith('explore')) {
      const on = asked === 'explore on';
      this.settings.set('touch_exploration_enabled', on ? '1' : '0');
      if (on && this.catchesUp(++this.#starts)) {
        this.#readied = true;
        this.log.push('Readied 9 elements for the screen reader');
      }
    } else if (asked.startsWith('click')) {
      const name = asked.replace(`click ${APP} `, '');
      if (!this.clicks) return dumpsys(['reader|refused']);
      if (name === 'Read again') this.#count++;
      if (name === 'Last row') this.#lastRow = true;
      if (name === 'Close reader sheet') this.#sheet = false;
    } else {
      return dumpsys([...this.#nodes(), 'reader|done']);
    }
    return dumpsys(['reader|done']);
  }

  #nodes(): string[] {
    const text = (name: string) => `reader|node|-|0,0,100,20|${name}`;
    const control = (name: string) => `reader|node|click|0,0,80,40|${name}`;
    if (this.#open !== 'screen-reader') return [text('Fonts: packaged')];
    if (this.#sheet) {
      return [
        text('Reader sheet'),
        ...(this.#readied
          ? [text('In the sheet'), control('Close reader sheet')]
          : []),
      ];
    }
    return [
      text(`Reader page ${this.#pages}`),
      'reader|node|-|20,390,100,430|Open reader sheet',
      ...(this.#readied
        ? [
            text(`Read ${this.#count} times`),
            control('Read again'),
            control('Last row'),
            text(this.#lastRow ? 'Reader row 30' : 'Reader row 1'),
            ...(this.readsHidden ? [text('Not for the reader')] : []),
          ]
        : []),
    ];
  }
}

const check = (phone: FakePhone) =>
  checkLateScreenReader({
    adb: phone.adb,
    tryAdb: phone.adb,
    appId: APP,
    logFile: 'unused.log',
    logcat: phone.logcat,
    build: async (dir) => `${dir}/reader.apk`,
    pollMs: 1,
    timeoutMs: 40,
  });

describe('readerNodes', () => {
  it('reads the elements out of what dumpsys prints', () => {
    expect(
      readerNodes(
        dumpsys([
          'reader|node|click|10,20,110,60|Read again',
          'reader|node|-|0,-40,320,0|A | B',
          'reader|done',
        ]),
      ),
    ).toEqual([
      { name: 'Read again', clickable: true, x: 60, y: 40 },
      { name: 'A | B', clickable: false, x: 160, y: -20 },
    ]);
  });

  it("tells a service that isn't there from an empty screen", () => {
    expect(readerNodes('No services match: ReaderService\n')).toBeUndefined();
    expect(readerNodes(dumpsys(['reader|done']))).toEqual([]);
  });
});

describe('checkLateScreenReader', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes when the app readies the page that was open, each time', async () => {
    const phone = new FakePhone();
    await expect(check(phone)).resolves.toEqual([]);
    expect(vi.mocked(console.log).mock.calls).toEqual([
      ['Readied 9 elements for the screen reader'],
      ['Readied 9 elements for the screen reader'],
    ]);
  });

  it('leaves the emulator as it was', async () => {
    const phone = new FakePhone();
    phone.settings.set('enabled_accessibility_services', 'com.example/.Own');
    await check(phone);
    expect(phone.settings.get('enabled_accessibility_services')).toBe(
      'com.example/.Own',
    );
    expect(phone.commands).toContain(`uninstall ${READER_PACKAGE}`);

    const fresh = new FakePhone();
    await check(fresh);
    expect(fresh.settings.has('enabled_accessibility_services')).toBe(false);
  });

  it('fails when the page stays as it was', async () => {
    const phone = new FakePhone();
    phone.catchesUp = () => false;
    await expect(check(phone)).resolves.toEqual([
      expect.stringMatching(
        /didn't reach "Read 0 times", .* within .*It reached: Reader page 1, Open reader sheet\./,
      ),
    ]);
  });

  it('fails when only the first start of a screen reader is caught up with', async () => {
    const phone = new FakePhone();
    phone.catchesUp = (time) => time === 1;
    await expect(check(phone)).resolves.toEqual([
      expect.stringContaining(
        'didn\'t reach "In the sheet", "Close reader sheet"',
      ),
    ]);
  });

  it('fails when the page never needed it, since that proves nothing', async () => {
    const phone = new FakePhone();
    phone.flattens = false;
    await expect(check(phone)).resolves.toEqual([
      expect.stringContaining('this check proves nothing'),
    ]);
  });

  it("fails when a control can be reached and doesn't answer", async () => {
    const phone = new FakePhone();
    phone.clicks = false;
    await expect(check(phone)).resolves.toEqual([
      expect.stringContaining('couldn\'t click "Read again"'),
    ]);
  });

  it('fails when it reaches what the page leaves out', async () => {
    const phone = new FakePhone();
    phone.readsHidden = true;
    await expect(check(phone)).resolves.toEqual([
      expect.stringContaining('accessibility-element="false"'),
    ]);
  });

  it('says what went wrong with adb, and still cleans up', async () => {
    const phone = new FakePhone();
    const { adb } = phone;
    await expect(
      checkLateScreenReader({
        adb: async (args) => {
          if (args.includes('install')) throw new Error('no space left');
          return adb(args);
        },
        tryAdb: adb,
        appId: APP,
        logFile: 'unused.log',
        logcat: () => '',
        build: async (dir) => `${dir}/reader.apk`,
      }),
    ).resolves.toEqual(['no space left']);
    expect(phone.commands).toContain(`uninstall ${READER_PACKAGE}`);
  });
});
