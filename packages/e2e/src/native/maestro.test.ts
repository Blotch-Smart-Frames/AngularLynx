import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_FLOW_SECONDS,
  DISPLAY_NONE_KEPT,
  DISPLAY_NONE_LABEL,
  displayNoneLabels,
  driverMissedApp,
  failureStreak,
  type Flow,
  FLOWS,
  flowsFor,
  IOS_FIRST_SHARD_SECONDS,
  judgeFlow,
  lateContactsPicker,
  lostDevice,
  type NativeHost,
  PAY_BUTTON_BACKDROP,
  PAY_BUTTON_HALF,
  payButtonDrawn,
  reportSlowWaits,
  retriesUnexplained,
  silentLaunch,
  simulatorFault,
  slowContactsPickerLaunch,
  slowContactsShareSheetLaunch,
  slowSettingsLaunch,
  slowShareExtensionLaunch,
  slowShareSheetLaunch,
  slowWaits,
  slowWebKitLaunch,
  splitIntoShards,
  withoutAndroidSdk,
} from './maestro.ts';

const flow = (file: string, seconds?: number): Flow => ({
  file,
  description: file,
  seconds,
});

const total = (flows: readonly Flow[]) =>
  flows.reduce(
    (sum, { seconds }) => sum + (seconds ?? DEFAULT_FLOW_SECONDS),
    0,
  );

/** The flows e2e.yml splits between its iOS shards, per host. */
const SHARDED_HOSTS: readonly Pick<NativeHost, 'kind'>[] = [
  { kind: 'shell' },
  { kind: 'explorer' },
];

describe('FLOWS', () => {
  // A flow with no time still runs, counted as DEFAULT_FLOW_SECONDS, so a
  // missing one would only show as shards drifting apart again. This makes
  // it fail the PR that adds the flow instead.
  it('gives every flow CI shards a time, from its runs in the iOS job', () => {
    const withoutTime = SHARDED_HOSTS.flatMap((host) => flowsFor('ios', host))
      .filter(({ seconds }) => seconds === undefined)
      .map(({ file }) => file);
    expect(
      withoutTime,
      'Give these flows a `seconds` in FLOWS (src/native/maestro.ts): the median of their "[Passed] <flow> (<n>s)" lines in the iOS jobs\' Layer 6 logs',
    ).toEqual([]);
  });

  // Under other names the shell reads nothing, and the flow would pass whatever
  // the shell does with them.
  it('starts first-page.yaml with the extras the shell reads', () => {
    const shell = path.join(
      import.meta.dirname,
      '../../../native/templates/android/app/src/main/java/dev/angularlynx/shell',
    );
    const flow = readFileSync(
      path.join(import.meta.dirname, '../../native/first-page.yaml'),
      'utf8',
    );
    for (const [file, name, value] of [
      ['ShortcutsModule.kt', 'EXTRA_ID', 'open-counter'],
      ['ShortcutsModule.kt', 'EXTRA_ROUTE', '/opened?by=launch'],
      ['PushModule.kt', 'MESSAGE_ID', 'launch'],
      ['WidgetsModule.kt', 'EXTRA_ROUTE', '/opened?by=launch'],
    ] as const) {
      const module = readFileSync(path.join(shell, file), 'utf8');
      const extra = new RegExp(`${name} = "([\\w.]+)"`).exec(module)![1];
      expect(flow).toContain(`      ${extra}: ${value}\n`);
    }
  });

  it('gives each time as a positive whole number of seconds', () => {
    for (const { file, seconds } of FLOWS) {
      if (seconds !== undefined) {
        expect(Number.isInteger(seconds) && seconds > 0, file).toBe(true);
      }
    }
  });
});

describe('displayNoneLabels', () => {
  const screenshots =
    (
      shown: number | undefined,
      hidden: number | undefined,
      kept: readonly [shown: number, hidden: number] = [1_200, 1_200],
    ) =>
    (name: string) => {
      const shot = name === 'display-none-shown';
      const pixels = shot ? shown : hidden;
      return pixels === undefined
        ? undefined
        : new Map([
            ['255,255,255', 5_000],
            [DISPLAY_NONE_LABEL, pixels],
            [DISPLAY_NONE_KEPT, kept[shot ? 0 : 1]],
          ]);
    };

  it('passes when the labels show and then draw nothing', () => {
    expect(displayNoneLabels(screenshots(2_932, 0))).toBeUndefined();
  });

  // Before the fix, the hidden labels drew 2,932 pixels of their color at
  // the top left of their container on the iPhone 18 Pro simulator.
  it('fails when a hidden label is drawn', () => {
    expect(displayNoneLabels(screenshots(2_932, 2_932))).toMatch(
      /^text in a display: none element was drawn: the labels' 255,0,255 covered 2932 pixels in display-none-hidden\.png/,
    );
  });

  it("fails when the shown labels are too few to tell, as when the color isn't the fixture's", () => {
    expect(displayNoneLabels(screenshots(12, 0))).toMatch(
      /covered only 12 pixels in display-none-shown\.png/,
    );
  });

  it('fails when the kept label is hidden in either screenshot', () => {
    expect(displayNoneLabels(screenshots(2_932, 0, [0, 1_200]))).toBe(
      "the kept label's 0,255,255 covered only 0 pixels in display-none-shown.png: an element whose winning rule shows it was hidden as though display: none won",
    );
    expect(displayNoneLabels(screenshots(2_932, 0, [1_200, 3]))).toMatch(
      /covered only 3 pixels in display-none-hidden\.png/,
    );
  });

  it('reads a color a screenshot lacks as no pixels', () => {
    const white = new Map([['255,255,255', 5_000]]);
    const shown = new Map([
      [DISPLAY_NONE_LABEL, 2_932],
      [DISPLAY_NONE_KEPT, 1_200],
    ]);
    expect(displayNoneLabels(() => white)).toMatch(
      /covered only 0 pixels in display-none-shown\.png, too few/,
    );
    expect(
      displayNoneLabels((name) =>
        name === 'display-none-shown' ? shown : white,
      ),
    ).toMatch(/0,255,255 covered only 0 pixels in display-none-hidden\.png/);
  });

  it('fails without both screenshots', () => {
    expect(displayNoneLabels(screenshots(2_932, undefined))).toBe(
      'the flow saved no display-none-shown or display-none-hidden screenshot',
    );
    expect(displayNoneLabels(screenshots(undefined, 0))).toBe(
      'the flow saved no display-none-shown or display-none-hidden screenshot',
    );
  });
});

describe('payButtonDrawn', () => {
  const pay = (bare?: number, half?: number) => (name: string) =>
    name === 'pay'
      ? new Map([
          ['255,255,255', 5_000],
          ...(bare === undefined ? [] : [[PAY_BUTTON_BACKDROP, bare] as const]),
          ...(half === undefined ? [] : [[PAY_BUTTON_HALF, half] as const]),
        ])
      : undefined;

  // On CI's Android emulator the button is 152 by 48 pixels, and its round
  // ends leave about 500 of them bare.
  it('passes when the button covers what it lies on', () => {
    expect(payButtonDrawn(pay(500, 3_648))).toBeUndefined();
    expect(payButtonDrawn(pay(undefined, 3_648))).toBeUndefined();
  });

  it('fails when nothing is drawn, or less than half the button', () => {
    expect(payButtonDrawn(pay(7_296, 3_648))).toBe(
      "<pay-button> wasn't drawn: 7296 pixels of the 255,0,255 under it show in pay.png, and half its size is 3648",
    );
    expect(payButtonDrawn(pay(3_648, 3_648))).toMatch(/wasn't drawn/);
  });

  it("fails when the view beside it isn't there to compare with", () => {
    expect(payButtonDrawn(pay(500, 99))).toMatch(
      /covered only 99 pixels of 0,255,255 in pay\.png/,
    );
    expect(payButtonDrawn(pay(500))).toMatch(/covered only 0 pixels/);
  });

  it('fails without the screenshot', () => {
    expect(payButtonDrawn(() => undefined)).toBe(
      'the flow saved no pay screenshot',
    );
  });

  // A backdrop in another color would count no bare pixels, and pass.
  it("looks for the page's own colors", () => {
    const page = readFileSync(
      new URL('../../fixtures/pay.ts', import.meta.url),
      'utf8',
    );
    const colors = [...page.matchAll(/background-color: #(\w{6})/g)].map(
      ([, hex]) =>
        [0, 2, 4].map((at) => parseInt(hex!.slice(at, at + 2), 16)).join(),
    );
    expect(colors).toEqual([PAY_BUTTON_BACKDROP, PAY_BUTTON_HALF]);
  });
});

describe('flowsFor', () => {
  for (const host of SHARDED_HOSTS) {
    for (const count of [2, 3]) {
      describe(`the iOS ${host.kind}'s flows on ${count} shards`, () => {
        const all = flowsFor('ios', host);
        const shards = Array.from({ length: count }, (_, index) =>
          flowsFor('ios', host, { index: index + 1, count }),
        );

        it('runs every flow on exactly one shard', () => {
          expect(
            shards
              .flat()
              .map(({ file }) => file)
              .sort(),
          ).toEqual(all.map(({ file }) => file).sort());
        });

        it("keeps each shard's flows in the list's order", () => {
          for (const shard of shards) {
            expect(shard).toEqual(all.filter((each) => shard.includes(each)));
          }
        });

        // Each flow goes to the shard with the least time so far, so the
        // longest shard is at most one flow longer than the shortest.
        it('balances the shards to within the longest flow', () => {
          const headStart = host.kind === 'shell' ? IOS_FIRST_SHARD_SECONDS : 0;
          const times = shards.map(
            (shard, index) => total(shard) + (index === 0 ? headStart : 0),
          );
          const longestFlow = Math.max(...all.map(({ seconds }) => seconds!));
          expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(
            longestFlow,
          );
        });
      });
    }
  }

  it('returns every flow for its platform and host without a shard', () => {
    expect(flowsFor('android', { kind: 'shell' })).toEqual(
      FLOWS.filter(
        ({ only }) =>
          (only?.platform ?? 'android') === 'android' &&
          (only?.host ?? 'shell') === 'shell',
      ),
    );
  });
});

describe('splitIntoShards', () => {
  it('puts the longest flows on different shards', () => {
    const flows = [flow('a', 10), flow('b', 50), flow('c', 40), flow('d', 20)];
    expect(
      splitIntoShards(flows, 2).map((shard) => shard.map(({ file }) => file)),
    )
      // b (50) → 1, c (40) → 2, d (20) → 2 at 40, a (10) → 1 at 50; each
      // shard in the list's order.
      .toEqual([
        ['a', 'b'],
        ['c', 'd'],
      ]);
  });

  it("counts the head start as shard 1's time", () => {
    const flows = [flow('a', 30), flow('b', 30), flow('c', 30)];
    expect(
      splitIntoShards(flows, 2, 45).map((shard) =>
        shard.map(({ file }) => file),
      ),
    ).toEqual([['c'], ['a', 'b']]);
  });

  it('counts a flow with no time as DEFAULT_FLOW_SECONDS', () => {
    const flows = [flow('timed', DEFAULT_FLOW_SECONDS - 1), flow('no-time')];
    expect(
      splitIntoShards(flows, 2).map((shard) => shard.map(({ file }) => file)),
    ).toEqual([['no-time'], ['timed']]);
  });

  it('breaks ties by list position and the lower shard, so runs agree', () => {
    const flows = [flow('a', 20), flow('b', 20), flow('c', 20), flow('d', 20)];
    expect(
      splitIntoShards(flows, 2).map((shard) => shard.map(({ file }) => file)),
    ).toEqual([
      ['a', 'c'],
      ['b', 'd'],
    ]);
  });

  it('leaves a shard empty when there are more shards than flows', () => {
    expect(splitIntoShards([flow('a', 20)], 2)).toEqual([[flow('a', 20)], []]);
  });
});

describe('slowContactsPickerLaunch', () => {
  // Lines from the app's log on the iOS job of run 46613732410 (issue
  // #1115), with their messages cut short.
  const asked =
    '2026-12-01 09:45:47.671631+0000 0x15140    Info        0x4edbb              27973  0    myapp: (PlugInKit) [com.apple.PlugInKit:lifecycle] [u B531325C-ED6C-489B-B6C9-36341810BA44:m (null)] [com.apple.ContactsUI.ContactsViewService(1.0)] activating plugin';
  const waiting = (time: string) =>
    `2026-12-01 ${time}+0000 0x15103    Default     0x0                  27973  0    myapp: (ContactsUI) Contact picker delayed appearance timed out - YES`;
  const started = (time: string) =>
    `2026-12-01 ${time}+0000 0x15141    Default     0x4edbb              27973  0    myapp: (PlugInKit) [com.apple.PlugInKit:lifecycle] [u B531325C-ED6C-489B-B6C9-36341810BA44:m (null)] [com.apple.ContactsUI.ContactsViewService(1.0)] got pid from ready request`;
  const stalled = [
    asked,
    waiting('09:45:57.672418'),
    waiting('09:46:07.676770'),
    waiting('09:46:17.681501'),
  ];

  it('finds the 35s the simulator took to start the picker on that run', () => {
    const log = [...stalled, started('09:46:22.189977')].join('\n');
    expect(slowContactsPickerLaunch(log)).toBe(
      "the simulator took 35s to start the contact picker's process",
    );
  });

  it("finds a picker the simulator hadn't started by the app's last line", () => {
    expect(slowContactsPickerLaunch(stalled.join('\n'))).toBe(
      "the simulator hadn't started the contact picker's process 30s after the app asked for it",
    );
  });

  it('finds nothing when the picker started in under a second, as on passing runs', () => {
    const log = [asked, started('09:45:48.091631')].join('\n');
    expect(slowContactsPickerLaunch(log)).toBeUndefined();
  });
});

describe('lateContactsPicker', () => {
  /**
   * ContactsUI's line from the app's log on PR #1191's iOS job (run
   * 47261530480), with its message cut short. That run's picker process got
   * its pid 23s after the app asked, under slowContactsPickerLaunch's 30s,
   * and its picker appeared about 41s after the app showed it.
   */
  const late = (time: string, process = '37483') =>
    `2026-12-04 ${time}+0000 0x1aa5a    Default     0x0                  ${process}  0    myapp: (ContactsUI) Contact picker delayed appearance timed out - YES`;
  const gotPid =
    '2026-12-04 04:25:48.150445+0000 0x1aab3    Default     0x68ae9              37483  0    myapp: (PlugInKit) [com.apple.PlugInKit:lifecycle] [u 722ACCDE-E9AC-4798-A50D-5BDB5457AB20:m (null)] [com.apple.ContactsUI.ContactsViewService(1.0)] got pid from ready request: 37519';

  it("finds the picker that hadn't appeared 30s after the app showed it on that run", () => {
    const log = [
      late('04:25:35.147399'),
      late('04:25:45.153822'),
      gotPid,
      late('04:25:55.157858'),
    ].join('\n');
    expect(lateContactsPicker(log)).toBe(
      "the contact picker hadn't appeared 30s after the app showed it",
    );
  });

  it('finds nothing when the picker was late once, as on a passing run', () => {
    expect(lateContactsPicker(late('04:25:35.147399'))).toBeUndefined();
  });

  it("doesn't add up separate pickers that were each a little late", () => {
    const log = [
      late('04:25:35.147399'),
      late('04:25:45.153822'),
      late('04:26:20.002113'),
    ].join('\n');
    expect(lateContactsPicker(log)).toBeUndefined();
  });

  it("doesn't add up different app processes' pickers", () => {
    const log = [
      late('04:25:35.147399'),
      late('04:25:45.153822'),
      late('04:25:55.157858', '37601'),
    ].join('\n');
    expect(lateContactsPicker(log)).toBeUndefined();
  });

  it("finds #1115's stalled picker, which logged three in a row too", () => {
    const log = [
      '2026-12-01 09:45:57.672418+0000 0x15103    Default     0x0                  27973  0    myapp: (ContactsUI) Contact picker delayed appearance timed out - YES',
      '2026-12-01 09:46:07.676770+0000 0x15103    Default     0x0                  27973  0    myapp: (ContactsUI) Contact picker delayed appearance timed out - YES',
      '2026-12-01 09:46:17.681501+0000 0x15103    Default     0x0                  27973  0    myapp: (ContactsUI) Contact picker delayed appearance timed out - YES',
    ].join('\n');
    expect(lateContactsPicker(log)).toBe(
      "the contact picker hadn't appeared 30s after the app showed it",
    );
  });
});

describe('simulatorFault', () => {
  let outputDir: string;
  const wifi = flow('wifi.yaml');

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
  });

  /**
   * Saves wifi.yaml's commands in a session that started at `session`, as
   * Maestro writes them: open-app.yaml's runFlow, then `command`, ending as
   * given. A failed command fails the runFlow around it with its message.
   */
  const ran = (
    command: string,
    status: 'COMPLETED' | 'FAILED',
    message?: string,
    session = '2026-11-30_052236',
  ) => {
    const dir = path.join(outputDir, session, 'wifi');
    mkdirSync(dir, { recursive: true });
    const metadata = { status, ...(message && { error: { message } }) };
    writeFileSync(
      path.join(dir, 'commands.json'),
      JSON.stringify([
        { command: { runFlowCommand: {} }, metadata },
        { command: { [command]: {} }, metadata },
      ]),
    );
  };

  // Lines from what simctl printed when it crashed during wifi.yaml's
  // launchApp on the nightly run 46357324290 (issue #1090).
  const simctlCrash = [
    "*** Terminating app due to uncaught exception 'NSInternalInconsistencyException', reason: 'Invalid parameter not satisfying: devicePair'",
    '*** First throw call stack:',
    '(',
    '\t0   CoreFoundation                      0x000000019355e8c0 __exceptionPreprocess + 176',
    '\t4   CoreSimulator                       0x000000010071d4f4 -[SimDeviceSet addDevicePairAsync:] + 260',
    '\t5   CoreSimulator                       0x0000000100723f7c -[SimDeviceSet handleXPCNotificationDevicePairAdded:] + 396',
    '\t12  CoreSimulator                       0x00000001006dc198 -[SimServiceContext defaultDeviceSetWithError:] + 64',
    '\t13  simctl                              0x00000001001aabc8 simctl + 93128',
    ')',
  ].join('\n');

  // Lines from what simctl printed when the simulator didn't start the app
  // for main-thread.yaml on a PR's run of 2026-11-28 (issue #987).
  const launchFault =
    "Simulator device failed to launch com.example.myapp.\nNo such process\n\tApplication launch for 'com.example.myapp' did not return a process handle nor launch error";

  it("finds simctl's crash in CoreSimulator during launchApp, as on that run", () => {
    ran('launchAppCommand', 'FAILED', simctlCrash);
    expect(simulatorFault(outputDir, wifi)).toBe(
      'simctl crashed in CoreSimulator',
    );
  });

  it("finds simctl's crash in another command that calls it", () => {
    ran('openLinkCommand', 'FAILED', simctlCrash);
    expect(simulatorFault(outputDir, wifi)).toBe(
      'simctl crashed in CoreSimulator',
    );
  });

  it("finds the simulator not starting the app, as on issue #987's runs", () => {
    ran('launchAppCommand', 'FAILED', launchFault);
    expect(simulatorFault(outputDir, wifi)).toBe(
      "the simulator didn't start the app",
    );
  });

  it('finds nothing when a command failed for another reason', () => {
    ran(
      'launchAppCommand',
      'FAILED',
      'Device became unreachable while processing terminateApp',
    );
    expect(simulatorFault(outputDir, wifi)).toBeUndefined();
  });

  it('finds nothing in an exception whose stack never reaches CoreSimulator', () => {
    ran(
      'launchAppCommand',
      'FAILED',
      "*** Terminating app due to uncaught exception 'NSInvalidArgumentException'\n(\n\t0   CoreFoundation 0x0 __exceptionPreprocess + 176\n)",
    );
    expect(simulatorFault(outputDir, wifi)).toBeUndefined();
  });

  it('finds nothing when every command completed', () => {
    ran('launchAppCommand', 'COMPLETED');
    expect(simulatorFault(outputDir, wifi)).toBeUndefined();
  });

  it("reads only the flow's latest session", () => {
    ran('launchAppCommand', 'FAILED', simctlCrash, '2026-11-30_052236');
    ran('launchAppCommand', 'COMPLETED', undefined, '2026-11-30_053100');
    expect(simulatorFault(outputDir, wifi)).toBeUndefined();
  });

  it('finds nothing when the flow has no commands', () => {
    expect(simulatorFault(outputDir, wifi)).toBeUndefined();
  });
});

describe('driverMissedApp', () => {
  let outputDir: string;
  const app = flow('app.yaml');
  const explorer = 'com.lynx.LynxExplorer';
  const session = '2026-12-05_054055';

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
  });

  /**
   * Saves app.yaml's commands as on the nightly of 2026-12-05 (issue #1168):
   * open-app.yaml's runFlow, then its wait for "Count: 0" failing from
   * 05:42:03.952 to 05:42:24.730 UTC (or completing), and the driver's log
   * with `lines`.
   */
  const ran = (
    lines: readonly string[],
    status: 'COMPLETED' | 'FAILED' = 'FAILED',
  ) => {
    const dir = path.join(outputDir, session, 'app');
    mkdirSync(dir, { recursive: true });
    const assertStart = Date.parse('2026-12-05T05:42:03.952Z');
    writeFileSync(
      path.join(dir, 'commands.json'),
      JSON.stringify([
        {
          command: { runFlowCommand: {} },
          metadata: {
            status,
            timestamp: Date.parse('2026-12-05T05:41:47.044Z'),
            duration: 38_000,
          },
        },
        {
          command: { assertConditionCommand: {} },
          metadata: { status, timestamp: assertStart, duration: 20_778 },
        },
      ]),
    );
    writeFileSync(
      path.join(outputDir, session, 'xctest_runner_2026-12-05_054108.log'),
      lines.join('\n'),
    );
  };

  /**
   * A line of the driver's log of that run, logged at `time`.
   */
  const driver = (time: string, message: string) =>
    `2026-12-05 ${time}+0000 maestro-driver-iosUITests-Runner[80232:205863] ${message}`;
  const running = (time: string, appId = explorer) =>
    driver(time, `Detected running apps: ["${appId}"]`);
  const springboard = (time: string) =>
    driver(time, 'No foreground app found returning springboard app hierarchy');
  const snapshot = (time: string) =>
    driver(
      time,
      `[Start] View hierarchy snapshot for Application '${explorer}'`,
    );

  it("finds the driver reading SpringBoard's screen while the app ran, as on that run", () => {
    ran([
      running('05:42:03.986842'),
      running('05:42:04.007121'),
      springboard('05:42:04.008801'),
      running('05:42:24.230753'),
      springboard('05:42:24.231619'),
    ]);
    expect(driverMissedApp(outputDir, app, explorer)).toBe(
      "Maestro's iOS driver read SpringBoard's screen throughout, as XCTest didn't count the running app as in front",
    );
  });

  it("finds nothing when the driver read the app's screen during the failed command", () => {
    ran([
      running('05:42:04.007121'),
      springboard('05:42:04.008801'),
      running('05:42:20.000000'),
      snapshot('05:42:20.001000'),
    ]);
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  it("finds nothing when the app wasn't running", () => {
    ran([
      running('05:42:04.007121', 'com.apple.springboard'),
      springboard('05:42:04.008801'),
    ]);
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  it('finds nothing when the app stopped during the failed command', () => {
    ran([
      running('05:42:04.007121'),
      springboard('05:42:04.008801'),
      running('05:42:20.000000', 'com.apple.springboard'),
      springboard('05:42:20.001000'),
    ]);
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  // SpringBoard is in front until the app has started, so reading its screen
  // before the failed command says nothing.
  it('reads only the failed command, not open-app.yaml before it', () => {
    ran([
      running('05:41:54.171750'),
      springboard('05:41:54.173348'),
      running('05:42:04.007121'),
    ]);
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  it('finds nothing when no command failed', () => {
    ran(
      [running('05:42:04.007121'), springboard('05:42:04.008801')],
      'COMPLETED',
    );
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  it("finds nothing without the driver's log, as on Android", () => {
    ran([]);
    rmSync(
      path.join(outputDir, session, 'xctest_runner_2026-12-05_054108.log'),
    );
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });

  it('finds nothing when the flow has no commands', () => {
    expect(driverMissedApp(outputDir, app, explorer)).toBeUndefined();
  });
});

describe('slowWebKitLaunch', () => {
  /**
   * WebKit's lines in the app's log for webview.yaml's retry on run
   * 47578292422 (#1244, issue #1252), the second time in that boot the
   * simulator took over a minute and a half to start them.
   */
  const slow = [
    '2026-12-05 23:10:59.582647+0000 0x20436    Fault       0x66688              47204  14   myapp: (WebKit) [com.apple.WebKit:Process] GPU process (0x1136f0200) took 96.193405 seconds to launch',
    '2026-12-05 23:10:59.593447+0000 0x20436    Fault       0x66689              47204  14   myapp: (WebKit) [com.apple.WebKit:Process] WebContent process (0x1136d80c0) took 96.427375 seconds to launch',
  ].join('\n');

  it('asks for a restart, so the retry runs on a new boot', () => {
    expect(slowWebKitLaunch(slow)).toEqual({
      reason: "the simulator took 96s to start WebKit's GPU process",
      restart: true,
    });
  });

  it('finds nothing when WebKit started its processes in about a second', () => {
    expect(
      slowWebKitLaunch(
        slow.replace('96.193405', '1.193405').replace('96.427375', '1.427375'),
      ),
    ).toBeUndefined();
  });
});

describe('slowSettingsLaunch', () => {
  /**
   * Lines from Maestro's device-simulator.log for app-settings.yaml, with
   * their messages cut short: the job on run 47527250038 (issue #1241), whose
   * Settings never got a process, and a Settings process on run 47532492711,
   * which got one 0.06s after its job.
   */
  const job = (time: string) =>
    `2026-12-05 ${time}+0000  localhost runningboardd[1672]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.Preferences((null))>`;
  const settings = (time: string) =>
    `2026-12-05 ${time}+0000  localhost SpringBoard[1678]: (FrontBoard) [com.apple.FrontBoard:Process] [app<com.apple.Preferences>:19109] Bootstrap success!`;
  const springboard = (time: string) =>
    `2026-12-05 ${time}+0000  localhost SpringBoard[1669]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 1669`;

  it('finds the Settings process the simulator never started on that run, and asks for a restart', () => {
    const log = [
      job('14:37:05.480057'),
      springboard('14:37:30.000000'),
      springboard('14:38:07.300171'),
      'Child process terminated with signal 15: Terminated',
    ].join('\n');
    expect(slowSettingsLaunch('', undefined, log)).toEqual({
      reason:
        "the simulator hadn't started Settings' process 62s after it was asked for",
      restart: true,
    });
  });

  it('finds a Settings process the simulator took 30s or more to start', () => {
    const log = [job('14:37:05.480057'), settings('14:37:45.500000')].join(
      '\n',
    );
    expect(slowSettingsLaunch('', undefined, log)).toBe(
      "the simulator took 40s to start Settings' process",
    );
  });

  it('finds nothing when Settings started at once, as on passing runs', () => {
    const log = [
      job('18:45:30.670812'),
      settings('18:45:30.734927'),
      springboard('18:46:30.000000'),
    ].join('\n');
    expect(slowSettingsLaunch('', undefined, log)).toBeUndefined();
  });

  it("doesn't take a Settings process from before the job for its start", () => {
    const log = [
      settings('14:37:00.000000'),
      job('14:37:05.480057'),
      springboard('14:38:07.300171'),
    ].join('\n');
    expect(slowSettingsLaunch('', undefined, log)).toEqual({
      reason:
        "the simulator hadn't started Settings' process 62s after it was asked for",
      restart: true,
    });
  });

  it('finds nothing when the flow never opened Settings', () => {
    expect(
      slowSettingsLaunch('', undefined, springboard('14:38:07.300171')),
    ).toBeUndefined();
  });

  it("finds nothing without the simulator's log, as on Android", () => {
    expect(slowSettingsLaunch('')).toBeUndefined();
  });
});

describe('slowContactsShareSheetLaunch', () => {
  /**
   * Lines from Maestro's device-simulator.log for contacts.yaml on run
   * 47575288191 (#1243, issue #1251), with their messages cut short: the share
   * sheet's job, and SpringBoard's last line, 97s later, with no process for
   * the sheet in between.
   */
  const job =
    '2026-12-05 22:30:01.316475+0000  localhost runningboardd[4374]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.ContactsUI.LimitedAccessPromptView()>';
  const last =
    '2026-12-05 22:31:38.134780+0000  localhost SpringBoard[4371]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 4371';

  it('finds the share sheet the simulator never started on that run, and asks for a restart', () => {
    expect(
      slowContactsShareSheetLaunch('', undefined, [job, last].join('\n')),
    ).toEqual({
      reason:
        "the simulator hadn't started the contacts share sheet's process 97s after it was asked for",
      restart: true,
    });
  });

  it('finds nothing when the share sheet started at once', () => {
    const log = [
      job,
      '2026-12-05 22:30:01.512000+0000  localhost SpringBoard[4371]: (FrontBoard) [com.apple.FrontBoard:Process] [app<com.apple.ContactsUI.LimitedAccessPromptView>:5120] Bootstrap success!',
      last,
    ].join('\n');
    expect(slowContactsShareSheetLaunch('', undefined, log)).toBeUndefined();
  });

  describe("when SpringBoard's launch watchdog kills the sheet it started", () => {
    /**
     * Lines from contacts.yaml's device-simulator.log on run 47655828556
     * (#1261, issue #1262), with their messages cut short: the sheet's job,
     * its process 0.4s later, and SpringBoard ending it 31s after that, when
     * its launch ran over the watchdog's 30s.
     */
    const watchdogJob =
      '2026-12-06 14:07:58.923434+0000  localhost runningboardd[7148]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.ContactsUI.LimitedAccessPromptView()>';
    const bootstrap =
      '2026-12-06 14:07:59.337258+0000  localhost SpringBoard[7143]: (FrontBoard) [com.apple.FrontBoard:Process] [app<com.apple.ContactsUI.LimitedAccessPromptView>:35328] Bootstrap success!';
    const violated =
      '2026-12-06 14:08:30.169365+0000  localhost SpringBoard[7143]: (FrontBoardServices) [com.apple.FrontBoard:Watchdog] [app<com.apple.ContactsUI.LimitedAccessPromptView()>:35328] Watchdog <FBProcessWatchdog: 0x11c3b8d80; name: process-launch; time: 30.0s; cpuTime: 10.0s> provision violated';
    const killed =
      '2026-12-06 14:08:30.170666+0000  localhost SpringBoard[7143]: (FrontBoard) [com.apple.FrontBoard:Process] [app<com.apple.ContactsUI.LimitedAccessPromptView>:35328] Received termination request: <FBSProcessTerminationRequest: 0x11428abc0; label: "watchdog provision violated"; exceptionCode: "Watchdog Violation (0x8BADF00D)">';
    const end =
      '2026-12-06 14:08:31.000000+0000  localhost SpringBoard[7143]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 7143';

    it('asks for a restart', () => {
      expect(
        slowContactsShareSheetLaunch(
          '',
          undefined,
          [watchdogJob, bootstrap, violated, killed, end].join('\n'),
        ),
      ).toEqual({
        reason:
          "SpringBoard's launch watchdog killed the contacts share sheet's process 31s after it started",
        restart: true,
      });
    });

    it('asks for a restart when the sheet also started late', () => {
      const lateJob = watchdogJob.replace('14:07:58.923434', '14:07:19.000000');
      expect(
        slowContactsShareSheetLaunch(
          '',
          undefined,
          [lateJob, bootstrap, violated, killed, end].join('\n'),
        ),
      ).toEqual({
        reason:
          "SpringBoard's launch watchdog killed the contacts share sheet's process 31s after it started",
        restart: true,
      });
    });

    it('reports a late start the watchdog let finish without a restart', () => {
      const lateJob = watchdogJob.replace('14:07:58.923434', '14:07:19.000000');
      expect(
        slowContactsShareSheetLaunch(
          '',
          undefined,
          [lateJob, bootstrap, end].join('\n'),
        ),
      ).toBe(
        "the simulator took 40s to start the contacts share sheet's process",
      );
    });

    it('finds nothing when SpringBoard ends the sheet for another reason', () => {
      const dismissed = killed.replace(
        'watchdog provision violated',
        'process exited',
      );
      expect(
        slowContactsShareSheetLaunch(
          '',
          undefined,
          [watchdogJob, bootstrap, dismissed, end].join('\n'),
        ),
      ).toBeUndefined();
    });

    it("doesn't take another process's watchdog kill for the sheet's", () => {
      const settingsKilled = killed.replace(
        'app<com.apple.ContactsUI.LimitedAccessPromptView>:35328',
        'app<com.apple.Preferences>:35400',
      );
      expect(
        slowContactsShareSheetLaunch(
          '',
          undefined,
          [watchdogJob, bootstrap, settingsKilled, end].join('\n'),
        ),
      ).toBeUndefined();
    });
  });

  it("doesn't take Settings' job for the share sheet's", () => {
    const log = [
      '2026-12-05 22:30:01.316475+0000  localhost runningboardd[4374]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.Preferences((null))>',
      last,
    ].join('\n');
    expect(slowContactsShareSheetLaunch('', undefined, log)).toBeUndefined();
  });
});

describe('slowShareSheetLaunch', () => {
  /**
   * Lines from Maestro's device-simulator.log for share-target.yaml on run
   * 47583904854 (#1243, issue #1253), with their messages cut short: the
   * share sheet service's job, and the log's last line, 21s later, with no
   * process for it in between.
   */
  const job =
    '2026-12-06 00:00:40.160467+0000  localhost runningboardd[22622]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: osservice<com.apple.sharinguiservice>';
  const last =
    '2026-12-06 00:01:00.879000+0000  localhost SpringBoard[22619]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 22619';

  it("finds nothing within the 30s that would mean the simulator stalled, as that run's 21s", () => {
    expect(
      slowShareSheetLaunch('', undefined, [job, last].join('\n')),
    ).toBeUndefined();
  });

  it('asks for a restart when the service still had no process a minute after its job', () => {
    const minuteLater =
      '2026-12-06 00:01:41.000000+0000  localhost SpringBoard[22619]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 22619';
    expect(
      slowShareSheetLaunch('', undefined, [job, minuteLater].join('\n')),
    ).toEqual({
      reason:
        "the simulator hadn't started the share sheet's process 61s after it was asked for",
      restart: true,
    });
  });

  it('finds nothing when the service started at once, as on run 47572468365', () => {
    const log = [
      job,
      '2026-12-06 00:00:40.213000+0000  localhost runningboardd[22622]: (RunningBoard) [com.apple.runningboard:process] [osservice<com.apple.sharinguiservice>:54410] Bootstrap success!',
      last,
    ].join('\n');
    expect(slowShareSheetLaunch('', undefined, log)).toBeUndefined();
  });
});

describe('slowShareExtensionLaunch', () => {
  /**
   * Lines from Maestro's device-simulator.log for share-target.yaml on run
   * 47830799664 (#1266, issue #1267), with their messages cut short: the
   * job for the app's Share Extension, and the last line of the flow, 24s
   * later, with no process for it in between.
   */
  const job =
    '2026-12-07 13:56:22.828900+0000  localhost runningboardd[1770]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: xpcservice<com.example.myapp.ShareExtension([app<com.example.myapp((null))>:30611])>{vt hash: 0}{definition:com.example.myapp.ShareExtension[extension][client]}';
  const launch =
    '2026-12-07 13:56:22.828423+0000  localhost runningboardd[1770]: (RunningBoard) [com.apple.runningboard:ttl] Executing launch request for xpcservice<com.example.myapp.ShareExtension([app<com.example.myapp((null))>:30611])>{vt hash: 0}{definition:com.example.myapp.ShareExtension[extension][client]} (Launching extension com.example.myapp.ShareExtension for host 30611)';
  const last =
    '2026-12-07 13:56:46.950000+0000  localhost SpringBoard[1768]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 1768';
  /** A line a minute after the job, past the 30s that mean a stall. */
  const minuteLater =
    '2026-12-07 13:57:23.000000+0000  localhost SpringBoard[1768]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 1768';

  it("finds nothing within the 30s that would mean the simulator stalled, as that run's 24s", () => {
    expect(
      slowShareExtensionLaunch('', undefined, [launch, job, last].join('\n')),
    ).toBeUndefined();
  });

  it('asks for a restart when the extension still had no process a minute after its job', () => {
    expect(
      slowShareExtensionLaunch(
        '',
        undefined,
        [launch, job, minuteLater].join('\n'),
      ),
    ).toEqual({
      reason:
        "the simulator hadn't started the app's Share Extension's process 60s after it was asked for",
      restart: true,
    });
  });

  it('finds nothing when the extension started at once, as on run 47780432561', () => {
    const log = [
      job,
      '2026-12-07 13:56:22.895000+0000  localhost runningboardd[1770]: (RunningBoard) [com.apple.runningboard:process] [xpcservice<com.example.myapp.ShareExtension([app<com.example.myapp((null))>:30611])>{vt hash: 0}{definition:com.example.myapp.ShareExtension[extension][client]}:30515] This process will be managed.',
      // Past the 30s, so the check can only find nothing by having read the
      // line above as the extension's process.
      minuteLater,
    ].join('\n');
    expect(slowShareExtensionLaunch('', undefined, log)).toBeUndefined();
  });

  it("doesn't take the share sheet's job for the extension's", () => {
    const sheet =
      '2026-12-07 13:56:22.828900+0000  localhost runningboardd[1770]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: osservice<com.apple.sharinguiservice>';
    expect(
      slowShareExtensionLaunch('', undefined, [sheet, minuteLater].join('\n')),
    ).toBeUndefined();
  });
});

/**
 * Saves `commands` as the commands.json of `file`'s flow in a session started
 * at `session`, as Maestro writes it.
 */
const saveCommands = (
  outputDir: string,
  file: string,
  commands: readonly object[],
  session = '2026-12-05_212018',
) => {
  const dir = path.join(outputDir, session, path.basename(file, '.yaml'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'commands.json'), JSON.stringify(commands));
};

describe('silentLaunch', () => {
  let outputDir: string;
  const storeReview = flow('store-review.yaml');

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
  });

  /**
   * store-review.yaml's commands on run 47569472493 (#1242, issue #1249):
   * launchApp from 21:22:39.521 to 21:22:44.827 UTC, then open-app.yaml's
   * wait for "Count: 0" failing from 21:22:44.913 to 21:23:05.664 (or
   * completing).
   */
  const ran = (status: 'COMPLETED' | 'FAILED' = 'FAILED', waitMs = 20_751) =>
    saveCommands(outputDir, storeReview.file, [
      {
        command: { launchAppCommand: {} },
        metadata: {
          status: 'COMPLETED',
          timestamp: Date.parse('2026-12-05T21:22:39.521Z'),
          duration: 5_306,
        },
      },
      {
        command: { assertConditionCommand: {} },
        metadata: {
          status,
          timestamp: Date.parse('2026-12-05T21:22:44.913Z'),
          duration: waitMs,
        },
      },
    ]);

  /**
   * A line from that run's app log: by default from the process storage.yaml
   * ran just before.
   */
  const app = (time: string, pid = '16569') =>
    `2026-12-05 ${time}+0000 0xd2bd     Activity    0x445de              ${pid}  0    myapp: (UIKitCore) send gesture actions`;
  const before = app('21:22:38.316303');
  // The first line of the process apple-sign-in.yaml launched after.
  const after = app('21:23:32.131472', '18422');

  it('finds the app that logged nothing after its launch on that run', () => {
    ran();
    expect(
      silentLaunch(outputDir, storeReview, [before, after].join('\n')),
    ).toBe(
      "the app's process logged nothing for 21s after the simulator launched it",
    );
  });

  it('finds nothing when the app logged while the flow waited', () => {
    ran();
    const log = [before, app('21:22:45.100000', '17419'), after].join('\n');
    expect(silentLaunch(outputDir, storeReview, log)).toBeUndefined();
  });

  it("counts the new process's lines from the launch's start, before Maestro reports it done", () => {
    ran();
    const log = [before, app('21:22:42.000000', '17419'), after].join('\n');
    expect(silentLaunch(outputDir, storeReview, log)).toBeUndefined();
  });

  it("doesn't count the lines the replaced app logged as the launch closed it", () => {
    ran();
    const log = [before, app('21:22:40.000000'), after].join('\n');
    expect(silentLaunch(outputDir, storeReview, log)).toBe(
      "the app's process logged nothing for 21s after the simulator launched it",
    );
  });

  it('finds nothing after a launch that brings back the running process, as app-state.yaml does', () => {
    saveCommands(outputDir, storeReview.file, [
      {
        command: { launchAppCommand: { stopApp: false } },
        metadata: {
          status: 'COMPLETED',
          timestamp: Date.parse('2026-12-05T21:22:39.521Z'),
          duration: 5_306,
        },
      },
      {
        command: { assertConditionCommand: {} },
        metadata: {
          status: 'FAILED',
          timestamp: Date.parse('2026-12-05T21:22:44.913Z'),
          duration: 20_751,
        },
      },
    ]);
    expect(
      silentLaunch(outputDir, storeReview, [before, after].join('\n')),
    ).toBeUndefined();
  });

  it('finds nothing when the command failed less than 15s after the launch', () => {
    ran('FAILED', 5_000);
    expect(
      silentLaunch(outputDir, storeReview, [before, after].join('\n')),
    ).toBeUndefined();
  });

  it("finds nothing when the log has no line from before the launch, as when its stream wasn't running", () => {
    ran();
    expect(silentLaunch(outputDir, storeReview, after)).toBeUndefined();
  });

  it('times the silence from the last launch before the failed command', () => {
    // As storage.yaml does, which launches the app again to see it kept its
    // values: the app logged after the first launch, and nothing after the
    // second, 25s before the check gave up.
    saveCommands(outputDir, storeReview.file, [
      {
        command: { launchAppCommand: {} },
        metadata: {
          status: 'COMPLETED',
          timestamp: Date.parse('2026-12-05T21:22:00.000Z'),
          duration: 2_000,
        },
      },
      {
        command: { launchAppCommand: {} },
        metadata: {
          status: 'COMPLETED',
          timestamp: Date.parse('2026-12-05T21:22:38.000Z'),
          duration: 2_000,
        },
      },
      {
        command: { assertConditionCommand: {} },
        metadata: {
          status: 'FAILED',
          timestamp: Date.parse('2026-12-05T21:22:40.100Z'),
          duration: 24_900,
        },
      },
    ]);
    const log = [app('21:22:10.000000'), app('21:22:30.000000')].join('\n');
    expect(silentLaunch(outputDir, storeReview, log)).toBe(
      "the app's process logged nothing for 25s after the simulator launched it",
    );
  });

  it('finds nothing when no command failed', () => {
    ran('COMPLETED');
    expect(
      silentLaunch(outputDir, storeReview, [before, after].join('\n')),
    ).toBeUndefined();
  });

  it('finds nothing when the flow has no commands', () => {
    expect(silentLaunch(outputDir, storeReview, before)).toBeUndefined();
  });
});

describe('lostDevice', () => {
  let outputDir: string;
  const webview = flow('webview.yaml');

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
  });

  const launchApp = (status: string, message?: string) =>
    saveCommands(outputDir, webview.file, [
      {
        command: { launchAppCommand: {} },
        metadata: { status, ...(message && { error: { message } }) },
      },
    ]);

  it("finds the lost device in webview.yaml's launchApp on run 47532492711, which the report called Unknown error", () => {
    launchApp(
      'FAILED',
      'Device became unreachable while processing terminateApp',
    );
    expect(lostDevice(outputDir, webview)).toBe(true);
  });

  it('finds nothing when a command failed for another reason', () => {
    launchApp('FAILED', 'Assertion is false: "Count: 0" is visible');
    expect(lostDevice(outputDir, webview)).toBe(false);
  });

  it('finds nothing when every command completed', () => {
    launchApp('COMPLETED');
    expect(lostDevice(outputDir, webview)).toBe(false);
  });

  it('finds nothing when the flow has no commands', () => {
    expect(lostDevice(outputDir, webview)).toBe(false);
  });
});

describe('withoutAndroidSdk', () => {
  it('drops every variable Maestro finds the Android SDK by, and keeps the rest', () => {
    const env = {
      ANDROID_HOME: '/sdk',
      ANDROID_SDK_ROOT: '/sdk',
      ANDROID_SDK_HOME: '/sdk',
      ANDROID_SDK: '/sdk',
      ANDROID: '/sdk',
      ANDROID_NDK_HOME: '/sdk/ndk',
      PATH: '/usr/bin',
    };
    expect(withoutAndroidSdk(env)).toEqual({
      ANDROID_NDK_HOME: '/sdk/ndk',
      PATH: '/usr/bin',
    });
    // The environment it was given is left as it was.
    expect(env.ANDROID_HOME).toBe('/sdk');
  });
});

describe('retriesUnexplained', () => {
  it('runs a lone failure again, however few flows the host has', () => {
    expect(retriesUnexplained(1, 1)).toBe(true);
    expect(retriesUnexplained(1, 2)).toBe(true);
  });

  it('runs failures again while they are no more than half the flows', () => {
    expect(retriesUnexplained(11, 22)).toBe(true);
    expect(retriesUnexplained(12, 22)).toBe(false);
    expect(retriesUnexplained(2, 2)).toBe(false);
  });
});

describe('failureStreak', () => {
  it('stops a session once three flows in a row fail', () => {
    const stopOn = failureStreak(6);

    expect(
      stopOn('[Failed] calendar-events (1m 35s) (Assertion is false)'),
    ).toBeUndefined();
    expect(
      stopOn(
        '[Failed] play-audio (31s) (Assertion is false: "Count: 0" is visible)',
      ),
    ).toBeUndefined();
    expect(stopOn('[Failed] background-location (31s)')).toBe(
      '3 flows in a row failed, the last native/background-location.yaml, which points at the device rather than each flow',
    );
  });

  it('starts counting again after a flow passes, and reads only result lines', () => {
    const stopOn = failureStreak(6);

    for (const line of [
      '[Failed] app (19s)',
      '[Failed] http (4s)',
      '[Passed] gestures (8s)',
      'Waiting for flows to complete...',
      '[Failed] wifi (36s)',
      '[Failed] motion (24s)',
    ]) {
      expect(stopOn(line)).toBeUndefined();
    }
  });

  it("doesn't stop a session at its last flow, with nothing left to save", () => {
    const stopOn = failureStreak(3);

    stopOn('[Failed] app (19s)');
    stopOn('[Failed] http (4s)');

    expect(stopOn('[Failed] gestures (8s)')).toBeUndefined();
  });
});

describe('judgeFlow', () => {
  const app: Flow = { file: 'app.yaml', description: 'renders' };
  const githubActions = process.env['GITHUB_ACTIONS'];

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (githubActions === undefined) {
      delete process.env['GITHUB_ACTIONS'];
    } else {
      process.env['GITHUB_ACTIONS'] = githubActions;
    }
  });

  it('passes a flow that passed only when it ran again, and says it is flaky', () => {
    delete process.env['GITHUB_ACTIONS'];

    expect(
      judgeFlow(app, 'ios', {
        status: 'passed',
        flaky: 'Assertion is false: "Count: 0" is visible',
      }),
    ).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      `! native/app.yaml (the app renders) failed on ios with nothing in the device's logs to explain it, then passed when it ran again. Its first failure: Assertion is false: "Count: 0" is visible`,
    );
    expect(console.log).not.toHaveBeenCalled();
  });

  it('annotates a flaky flow on GitHub Actions, escaping what would end the message', () => {
    process.env['GITHUB_ACTIONS'] = 'true';

    judgeFlow(app, 'android', {
      status: 'passed',
      flaky: '100% wrong\n- line two',
    });

    expect(console.log).toHaveBeenCalledWith(
      `::warning title=Flaky android E2E flow::native/app.yaml (the app renders) failed on android with nothing in the device's logs to explain it, then passed when it ran again. Its first failure: 100%25 wrong%0A- line two`,
    );
  });

  it('says nothing about a flow that passed the first time', () => {
    expect(judgeFlow(app, 'ios', { status: 'passed' })).toBeUndefined();
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('slowWaits', () => {
  /**
   * One `extendedWaitUntil` as Maestro writes it to `commands.json`.
   */
  const wait = (
    text: string,
    timeout: number,
    took: number,
    { status = 'COMPLETED', optional = false } = {},
  ) => ({
    command: {
      assertConditionCommand: {
        condition: { visible: { textRegex: text, optional: false } },
        timeout: String(timeout),
        optional,
      },
    },
    metadata: { status, duration: took },
  });

  it('finds the waits that took over half their timeout', () => {
    expect(
      slowWaits([
        wait('Count: 0', 20_000, 23_300),
        wait('Kate Bell', 30_000, 19_400),
        wait('Returns: 0', 15_000, 525),
        wait('Keyboard: out', 10_000, 5_000),
      ]),
    ).toEqual([
      { text: 'Count: 0', timeoutMs: 20_000, tookMs: 23_300 },
      { text: 'Kate Bell', timeoutMs: 30_000, tookMs: 19_400 },
    ]);
  });

  it('leaves out waits that failed, optional waits and other commands', () => {
    expect(
      slowWaits([
        wait('Count: 0', 20_000, 21_000, { status: 'FAILED' }),
        wait('Run: never shown', 4_000, 4_000, { optional: true }),
        {
          command: { tapOnElement: { selector: { textRegex: 'Open' } } },
          metadata: { status: 'COMPLETED', duration: 9_000 },
        },
        { command: { assertConditionCommand: { condition: {} } } },
      ]),
    ).toEqual([]);
  });

  it('names a wait for an element that has no text by its condition', () => {
    expect(
      slowWaits([
        {
          command: {
            assertConditionCommand: {
              condition: { notVisible: { idRegex: 'spinner' } },
              timeout: '10000',
            },
          },
          metadata: { status: 'COMPLETED', duration: 8_000 },
        },
      ]),
    ).toEqual([
      {
        text: '{"notVisible":{"idRegex":"spinner"}}',
        timeoutMs: 10_000,
        tookMs: 8_000,
      },
    ]);
  });
});

describe('reportSlowWaits', () => {
  const app: Flow = { file: 'app.yaml', description: 'renders' };
  const xelement: Flow = { file: 'xelement.yaml', description: 'XElement' };
  const githubActions = process.env['GITHUB_ACTIONS'];
  const launch = (tookMs: number) => ({
    text: 'Count: 0',
    timeoutMs: 20_000,
    tookMs,
  });

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (githubActions === undefined) {
      delete process.env['GITHUB_ACTIONS'];
    } else {
      process.env['GITHUB_ACTIONS'] = githubActions;
    }
  });

  it('warns once per wait, with the longest it took and every flow it was slow in', () => {
    delete process.env['GITHUB_ACTIONS'];

    reportSlowWaits(
      [
        { flow: app, wait: launch(12_300) },
        { flow: xelement, wait: launch(23_300) },
        { flow: app, wait: launch(11_000) },
      ],
      'ios',
    );

    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '! The wait for "Count: 0" took up to 23.3 s of its 20.0 s on ios, in native/app.yaml, native/xelement.yaml, which passed. A wait this close to its limit is the next flaky failure: give it more time (a wait ends as soon as its text shows, so a passing run loses nothing), or find out what made it slow.',
    );
    expect(console.log).not.toHaveBeenCalled();
  });

  it('annotates each slow wait on GitHub Actions, escaping what would end the message', () => {
    process.env['GITHUB_ACTIONS'] = 'true';

    reportSlowWaits(
      [
        {
          flow: app,
          wait: { text: 'Done: 100%', timeoutMs: 10_000, tookMs: 6_000 },
        },
      ],
      undefined,
    );

    expect(console.log).toHaveBeenCalledWith(
      '::warning title=Slow native E2E wait::The wait for "Done: 100%25" took 6.0 s of its 10.0 s, in native/app.yaml, which passed. A wait this close to its limit is the next flaky failure: give it more time (a wait ends as soon as its text shows, so a passing run loses nothing), or find out what made it slow.',
    );
  });

  it('says nothing when no wait was slow', () => {
    reportSlowWaits([], 'android');

    expect(console.warn).not.toHaveBeenCalled();
  });
});
