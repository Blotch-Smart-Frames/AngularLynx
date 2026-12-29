// cspell:words IHDR IDAT IEND
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as processModule from '../process.ts';
import { runAllowFailure, type RunResult } from '../process.ts';
import {
  FLOWS,
  type Flow,
  type FlowRunOptions,
  lostDevice,
  runFlows,
} from './maestro.ts';

// runFlows starts Maestro through runAllowFailure. Each test answers its
// sessions in turn, as Maestro would have printed them, so no simulator or
// Maestro is needed.
vi.mock('../process.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof processModule>()),
  runAllowFailure: vi.fn(),
}));

const maestro = vi.mocked(runAllowFailure);

// Real flow files: runFlows reads each one to check the canvas flows.
const app: Flow = { file: 'app.yaml', description: 'renders' };
const http: Flow = { file: 'http.yaml', description: 'loads JSON' };

/**
 * What Maestro printed on the iOS job of 2026-12-02 (issue #1140), when the
 * simulator had shut down before Maestro looked up `--device`.
 */
const TOOK_FOR_IPHONE: RunResult = {
  code: 1,
  output: [
    'Detected connected iPhone with 71778C17-57BD-4191-8B57-B2666A8CC0BA!',
    'Building iOS driver for platform=iOS,id=71778C17-57BD-4191-8B57-B2666A8CC0BA...',
    'Apple account team ID must be specified to build drivers for connected iPhone.',
  ].join('\n'),
};

const passed = (...flows: Flow[]): RunResult => ({
  code: 0,
  output: flows
    .map((flow) => `[Passed] ${path.basename(flow.file, '.yaml')} (4s)`)
    .join('\n'),
});

/**
 * The flow files Maestro was given in each session.
 */
const sessions = () =>
  maestro.mock.calls.map(([, args]) =>
    args
      .filter((arg) => arg.endsWith('.yaml'))
      .map((arg) => path.basename(arg)),
  );

describe('runFlows when the simulator shuts down', () => {
  let outputDir: string;
  let options: FlowRunOptions;
  let recover: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let deviceOff: ReturnType<typeof vi.fn<() => Promise<boolean>>>;

  beforeEach(() => {
    recover = vi.fn(async () => {});
    deviceOff = vi.fn(async () => false);
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
    options = {
      device: '71778C17-57BD-4191-8B57-B2666A8CC0BA',
      appId: 'com.example.app',
      host: {
        kind: 'shell',
        binary: 'App.app',
        appId: 'com.example.app',
        processName: 'App',
      },
      outputDir,
      logFile: path.join(outputDir, 'commands.log'),
      screenshot: async () => {},
      recover,
      deviceOff,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('boots the simulator again and runs every flow in a new session when Maestro took it for a physical iPhone', async () => {
    maestro
      .mockResolvedValueOnce(TOOK_FOR_IPHONE)
      .mockResolvedValueOnce(passed(app, http));

    const outcomes = await runFlows([app, http], options);

    expect([...outcomes.values()]).toEqual([
      { status: 'passed' },
      { status: 'passed' },
    ]);
    expect(sessions()).toEqual([
      ['app.yaml', 'http.yaml'],
      ['app.yaml', 'http.yaml'],
    ]);
    expect(recover).toHaveBeenCalledOnce();
  });

  it('runs a flow that failed again when the simulator is found off after the session, whatever Maestro printed', async () => {
    deviceOff.mockResolvedValueOnce(true);
    maestro
      .mockResolvedValueOnce({
        code: 1,
        output:
          '[Failed] app (19s) (Element not found: Text matching regex: Hello)',
      })
      .mockResolvedValueOnce(passed(app, http));

    const outcomes = await runFlows([app, http], options);

    expect([...outcomes.values()]).toEqual([
      { status: 'passed' },
      { status: 'passed' },
    ]);
    expect(sessions()[1]).toEqual(['app.yaml', 'http.yaml']);
    expect(recover).toHaveBeenCalledOnce();
  });

  it('says the simulator shut down, rather than that Maestro exited, when it shuts down again after the restart', async () => {
    maestro.mockResolvedValue(TOOK_FOR_IPHONE);

    const outcomes = await runFlows([app, http], options);

    expect(maestro).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledOnce();
    expect([...outcomes.values()]).toEqual([
      {
        status: 'not-run',
        reason:
          "the device shut down during Maestro's session, again after it was restarted",
      },
      {
        status: 'not-run',
        reason:
          "the device shut down during Maestro's session, again after it was restarted",
      },
    ]);
  });

  it("runs a flow that failed on a simulator that's still booted again, after a restart, rather than for the simulator", async () => {
    const failure = {
      code: 1,
      output: '[Failed] app (19s) (Assertion is false)',
    };
    maestro
      .mockResolvedValueOnce({
        ...failure,
        output: `${failure.output}\n[Passed] http (4s)`,
      })
      .mockResolvedValueOnce(failure);

    const outcomes = await runFlows([app, http], options);

    expect(deviceOff).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenCalledOnce();
    expect(sessions()).toEqual([['app.yaml', 'http.yaml'], ['app.yaml']]);
    expect(outcomes.get(app)).toEqual({
      status: 'failed',
      reason: 'Assertion is false',
    });
  });

  it("doesn't ask whether the simulator is off after a session that passed", async () => {
    maestro.mockResolvedValueOnce(passed(app, http));

    await runFlows([app, http], options);

    expect(deviceOff).not.toHaveBeenCalled();
  });

  it('runs every flow again when Maestro says the simulator it was asked for is not connected', async () => {
    // What Maestro 2.10 printed on a Mac for the shut-down E2E simulator.
    maestro
      .mockResolvedValueOnce({
        code: 1,
        output:
          'Device 71778C17-57BD-4191-8B57-B2666A8CC0BA was requested, but it is not connected.',
      })
      .mockResolvedValueOnce(passed(app));

    const outcomes = await runFlows([app], options);

    expect(outcomes.get(app)).toEqual({ status: 'passed' });
    expect(recover).toHaveBeenCalledOnce();
  });

  it('says the device shut down without running the flows again when it has no way to recover', async () => {
    maestro.mockResolvedValueOnce(TOOK_FOR_IPHONE);

    const outcomes = await runFlows([app], {
      ...options,
      recover: undefined,
      deviceOff: undefined,
    });

    expect(maestro).toHaveBeenCalledOnce();
    expect(outcomes.get(app)).toEqual({
      status: 'not-run',
      reason: "the device shut down during Maestro's session",
    });
  });
});

describe('runFlows after a device fault', () => {
  let outputDir: string;
  let options: FlowRunOptions;
  let recover: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let appLog: string;
  let appLogLive: boolean;

  beforeEach(() => {
    recover = vi.fn(async () => {});
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
    appLog = '';
    appLogLive = true;
    options = {
      device: '71778C17-57BD-4191-8B57-B2666A8CC0BA',
      appId: 'com.example.app',
      host: {
        kind: 'shell',
        binary: 'App.app',
        appId: 'com.example.app',
        processName: 'App',
      },
      outputDir,
      logFile: path.join(outputDir, 'commands.log'),
      screenshot: async () => {},
      appLog: () => appLog,
      appLogLive: () => appLogLive,
      recover,
      deviceOff: async () => false,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  /**
   * A Maestro session started at `session` (a folder name, which sorts by
   * time) that printed `output` and saved `flow`'s commands, its JUnit
   * failure and its device-simulator.log, as Maestro does.
   */
  const session =
    (
      run: number,
      session: string,
      flow: Flow,
      output: string,
      saved: {
        commands?: readonly object[];
        failure?: string;
        systemLog?: string;
      } = {},
    ) =>
    async (): Promise<RunResult> => {
      const name = path.basename(flow.file, '.yaml');
      const dir = path.join(outputDir, session, name);
      mkdirSync(path.join(dir, 'logs'), { recursive: true });
      writeFileSync(
        path.join(dir, 'commands.json'),
        JSON.stringify(saved.commands ?? []),
      );
      if (saved.systemLog !== undefined) {
        writeFileSync(
          path.join(dir, 'logs/device-simulator.log'),
          saved.systemLog,
        );
      }
      if (saved.failure !== undefined) {
        writeFileSync(
          path.join(outputDir, `report-${run}.xml`),
          `<testsuites><testsuite><testcase id="${name}" name="${name}"><failure>${saved.failure}</failure></testcase></testsuite></testsuites>`,
        );
      }
      return { code: output.startsWith('[Passed]') ? 0 : 1, output };
    };

  // webview.yaml on run 47532492711 (#1232, issue #1246): it failed on a slow
  // WebKit launch, and in its retry Maestro lost the device in launchApp,
  // which the JUnit report called only "Unknown error".
  const webview: Flow = {
    file: 'webview.yaml',
    description: 'loads and draws a page',
    deviceFault: () => "the simulator took 124s to start WebKit's GPU process",
  };
  const slowWebKit = session(
    1,
    '2026-12-05_183920',
    webview,
    '[Failed] webview (2m 29s) (Assertion is false: "Web view: loaded" is visible)',
  );
  const lost = (run: number, folder: string) =>
    session(run, folder, webview, '[Failed] webview (1m 14s)', {
      failure: 'Unknown error',
      commands: [
        {
          command: { launchAppCommand: {} },
          metadata: {
            status: 'FAILED',
            error: {
              message:
                'Device became unreachable while processing terminateApp',
            },
          },
        },
      ],
    });

  it('runs a flow again after its device-fault retry lost the device, without spending its allowance', async () => {
    maestro
      .mockImplementationOnce(slowWebKit)
      .mockImplementationOnce(lost(2, '2026-12-05_185351'))
      .mockImplementationOnce(
        session(3, '2026-12-05_190500', webview, '[Passed] webview (27s)'),
      );

    const outcomes = await runFlows([webview], options);

    expect(outcomes.get(webview)).toEqual({ status: 'passed' });
    expect(sessions()).toEqual([
      ['webview.yaml'],
      ['webview.yaml'],
      ['webview.yaml'],
    ]);
    // Brought back once, after the session that lost it.
    expect(recover).toHaveBeenCalledOnce();
  });

  it('reports the failure that reached the app when Maestro loses the device again', async () => {
    maestro
      .mockImplementationOnce(slowWebKit)
      .mockImplementationOnce(lost(2, '2026-12-05_185351'))
      .mockImplementationOnce(lost(3, '2026-12-05_190500'));

    const outcomes = await runFlows([webview], options);

    expect(maestro).toHaveBeenCalledTimes(3);
    expect(outcomes.get(webview)).toEqual({
      status: 'failed',
      reason: 'Assertion is false: "Web view: loaded" is visible',
    });
  });

  it("doesn't run a flow again on its own check once Maestro has lost the device as often as runFlows allows", async () => {
    maestro
      .mockImplementationOnce(lost(1, '2026-12-05_185351'))
      .mockImplementationOnce(lost(2, '2026-12-05_190500'));

    const outcomes = await runFlows([webview], options);

    // webview's own check would have run it again in a third session.
    expect(maestro).toHaveBeenCalledTimes(2);
    expect(outcomes.get(webview)).toMatchObject({ status: 'failed' });
    expect(recover).toHaveBeenCalledOnce();
  });

  it('restarts the simulator before app-settings.yaml runs again when Settings never got a process', async () => {
    const appSettings = FLOWS.find(({ file }) => file === 'app-settings.yaml')!;
    maestro
      .mockImplementationOnce(
        session(
          1,
          '2026-12-05_143013',
          appSettings,
          '[Failed] app-settings (1m 27s) (Assertion is false: "(?i)(General|Allow .* to Access)" is visible)',
          {
            systemLog: [
              '2026-12-05 14:37:05.480057+0000  localhost runningboardd[1672]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.Preferences((null))>',
              '2026-12-05 14:38:07.300171+0000  localhost SpringBoard[1669]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 1669',
            ].join('\n'),
          },
        ),
      )
      .mockImplementationOnce(
        session(
          2,
          '2026-12-05_145000',
          appSettings,
          '[Passed] app-settings (22s)',
        ),
      );

    const outcomes = await runFlows([appSettings], options);

    expect(outcomes.get(appSettings)).toEqual({ status: 'passed' });
    expect(recover).toHaveBeenCalledOnce();
  });

  describe('in the flows after a fault that lasts until the device restarts', () => {
    const contacts = FLOWS.find(({ file }) => file === 'contacts.yaml')!;
    const calendar = FLOWS.find(({ file }) => file === 'calendar-events.yaml')!;

    /**
     * A Maestro session that printed `output`, with a folder for each flow it
     * ran, as Maestro saves them, and `contacts`'s device-simulator.log: the
     * contacts share sheet's job and SpringBoard's last line 97s later, with
     * no process for the sheet between them (run 47575288191, issue #1251).
     */
    const shared =
      (run: number, folder: string, ran: readonly Flow[], output: string) =>
      async (): Promise<RunResult> => {
        for (const flow of ran) {
          const dir = path.join(
            outputDir,
            folder,
            path.basename(flow.file, '.yaml'),
          );
          mkdirSync(path.join(dir, 'logs'), { recursive: true });
          writeFileSync(path.join(dir, 'commands.json'), '[]');
          if (flow === contacts) {
            writeFileSync(
              path.join(dir, 'logs/device-simulator.log'),
              [
                '2026-12-05 22:30:01.316475+0000  localhost runningboardd[4374]: (RunningBoard) [com.apple.runningboard:job] Creating and launching job for: app<com.apple.ContactsUI.LimitedAccessPromptView()>',
                '2026-12-05 22:31:38.134780+0000  localhost SpringBoard[4371]: (XCTAutomationSupport) [com.apple.dt.xctest:Default] AX element pid: 4371',
              ].join('\n'),
            );
          }
        }
        return { code: output.includes('[Failed]') ? 1 : 0, output };
      };
    const contactsFailed =
      '[Failed] contacts (52s) (Assertion is false: "Contacts: (?!…).*" is visible)';
    const calendarFailed =
      '[Failed] calendar-events (24s) (Assertion is false: "Count: 0" is visible)';

    // #1256's run 47627180461 (issue #1258): contacts.yaml's share sheet
    // stalled, and calendar-events.yaml, next in the session, launched the app
    // under the sheet it left.
    it('runs a flow that failed after it again, after the restart', async () => {
      maestro
        .mockImplementationOnce(
          shared(
            1,
            '2026-12-06_093000',
            [contacts, calendar],
            [contactsFailed, calendarFailed].join('\n'),
          ),
        )
        .mockImplementationOnce(
          shared(
            2,
            '2026-12-06_094000',
            [contacts, calendar],
            ['[Passed] contacts (31s)', '[Passed] calendar-events (12s)'].join(
              '\n',
            ),
          ),
        );

      const outcomes = await runFlows([contacts, calendar], options);

      expect(outcomes.get(contacts)).toEqual({ status: 'passed' });
      expect(outcomes.get(calendar)).toEqual({ status: 'passed' });
      expect(recover).toHaveBeenCalledOnce();
      expect(sessions()).toEqual([
        ['contacts.yaml', 'calendar-events.yaml'],
        ['contacts.yaml', 'calendar-events.yaml'],
      ]);
      expect(console.warn).toHaveBeenCalledWith(
        '! native/calendar-events.yaml failed (Assertion is false: "Count: 0" is visible), and it ran after native/contacts.yaml failed, on the device that failure left, which restarts before the flows run again; running it again (1 of 1).',
      );
    });

    it('keeps the failure of a flow that failed before it', async () => {
      maestro
        .mockImplementationOnce(
          shared(
            1,
            '2026-12-06_093000',
            [calendar, contacts],
            [calendarFailed, contactsFailed].join('\n'),
          ),
        )
        .mockImplementationOnce(
          shared(2, '2026-12-06_094000', [contacts], '[Passed] contacts (31s)'),
        );

      const outcomes = await runFlows([calendar, contacts], options);

      expect(outcomes.get(calendar)).toEqual({
        status: 'failed',
        reason: 'Assertion is false: "Count: 0" is visible',
      });
      expect(outcomes.get(contacts)).toEqual({ status: 'passed' });
      expect(sessions()).toEqual([
        ['calendar-events.yaml', 'contacts.yaml'],
        ['contacts.yaml'],
      ]);
    });

    it("doesn't run a flow that failed after a fault that needs no restart again", async () => {
      const webview: Flow = {
        file: 'webview.yaml',
        description: 'loads and draws a page',
        deviceFault: () =>
          "the simulator took 124s to start WebKit's GPU process",
      };
      maestro
        .mockImplementationOnce(
          shared(
            1,
            '2026-12-06_093000',
            [webview, calendar],
            [
              '[Failed] webview (2m 29s) (Assertion is false: "Web view: loaded" is visible)',
              calendarFailed,
            ].join('\n'),
          ),
        )
        .mockImplementationOnce(
          shared(2, '2026-12-06_094000', [webview], '[Passed] webview (40s)'),
        );

      const outcomes = await runFlows([webview, calendar], options);

      expect(outcomes.get(calendar)).toEqual({
        status: 'failed',
        reason: 'Assertion is false: "Count: 0" is visible',
      });
      expect(recover).not.toHaveBeenCalled();
    });
  });

  it('restarts the simulator before webview.yaml runs again when WebKit was slow to start', async () => {
    // Run 47578292422 (#1244, issue #1252): WebKit took 125s to start, past
    // the flow's 2-minute wait.
    const realWebview = FLOWS.find(({ file }) => file === 'webview.yaml')!;
    maestro
      .mockImplementationOnce(async () => {
        appLog +=
          '2026-12-05 23:01:20.186101+0000 0x14197    Fault       0x4bfd8              27842  14   myapp: (WebKit) [com.apple.WebKit:Process] WebContent process (0x1166200c0) took 125.528974 seconds to launch\n';
        return session(
          1,
          '2026-12-05_225500',
          realWebview,
          '[Failed] webview (2m 20s) (Assertion is false: "Web view: loaded" is visible)',
        )();
      })
      .mockImplementationOnce(
        session(2, '2026-12-05_230800', realWebview, '[Passed] webview (31s)'),
      );

    const outcomes = await runFlows([realWebview], options);

    expect(outcomes.get(realWebview)).toEqual({ status: 'passed' });
    expect(recover).toHaveBeenCalledOnce();
  });

  /**
   * store-review.yaml's session on run 47569472493 (#1242, issue #1249), as
   * app.yaml: the launch the simulator never ran, and the wait that failed.
   */
  const silent = session(
    1,
    '2026-12-05_212018',
    app,
    '[Failed] app (28s) (Assertion is false: "Count: 0" is visible)',
    {
      commands: [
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
            status: 'FAILED',
            timestamp: Date.parse('2026-12-05T21:22:44.913Z'),
            duration: 20_751,
          },
        },
      ],
    },
  );
  const beforeLaunch =
    '2026-12-05 21:22:38.316303+0000 0xd2bd     Activity    0x445de              16569  0    myapp: (UIKitCore) send gesture actions';

  it('runs a flow again without a restart when the app it launched never logged', async () => {
    appLog = beforeLaunch;
    maestro
      .mockImplementationOnce(silent)
      .mockImplementationOnce(
        session(2, '2026-12-05_213000', app, '[Passed] app (16s)'),
      );

    const outcomes = await runFlows([app], options);

    expect(outcomes.get(app)).toEqual({ status: 'passed' });
    expect(recover).not.toHaveBeenCalled();
  });

  it("doesn't take the app's silence for a launch that never ran once the log's stream has stopped", async () => {
    appLog = beforeLaunch;
    appLogLive = false;
    maestro
      .mockImplementationOnce(silent)
      .mockImplementationOnce(
        session(
          2,
          '2026-12-05_213000',
          app,
          '[Failed] app (28s) (Assertion is false: "Count: 0" is visible)',
        ),
      );

    const outcomes = await runFlows([app], options);

    // It runs again all the same, for a failure nothing explains, on a
    // restarted simulator rather than for a launch the simulator never ran.
    expect(console.warn).toHaveBeenCalledWith(
      `! native/app.yaml failed (Assertion is false: "Count: 0" is visible), and nothing in the device's logs explains the failure, so it runs again in a new session to tell a flake from a bug; running it again (1 of 1).`,
    );
    expect(recover).toHaveBeenCalledOnce();
    expect(outcomes.get(app)).toEqual({
      status: 'failed',
      reason: 'Assertion is false: "Count: 0" is visible',
    });
  });

  it('runs the flows Maestro never reported on in the new session, with the one it lost the device in', async () => {
    const http: Flow = { file: 'http.yaml', description: 'fetches' };
    maestro.mockImplementationOnce(lost(1, '2026-12-05_185351'));
    maestro.mockImplementationOnce(
      session(
        2,
        '2026-12-05_190500',
        webview,
        '[Passed] webview (27s)\n[Passed] http (3s)',
      ),
    );

    const outcomes = await runFlows([webview, http], options);

    expect(sessions()).toEqual([
      ['webview.yaml', 'http.yaml'],
      ['webview.yaml', 'http.yaml'],
    ]);
    expect(outcomes.get(webview)).toEqual({ status: 'passed' });
    expect(outcomes.get(http)).toEqual({ status: 'passed' });
    expect(recover).toHaveBeenCalledOnce();
  });

  describe("when Maestro's Android device server dies", () => {
    const named = (file: string) => FLOWS.find((flow) => flow.file === file)!;
    const geolocation = named('geolocation.yaml');
    const motion = named('motion.yaml');
    const region = named('region.yaml');
    const shareTarget = named('share-target.yaml');
    const ran = [geolocation, motion, region, shareTarget];

    /**
     * The session on #1243's run 47588544485 (issue #1254), cut down to four
     * flows: the device server died in geolocation.yaml, adb had the emulator
     * offline for motion.yaml's commands, region.yaml's report names the
     * server again, and share-target.yaml reached the emulator after it came
     * back, on a screen the earlier flows left behind.
     */
    const died = async (): Promise<RunResult> => {
      const folder = path.join(outputDir, '2026-12-06_004805');
      const offline = {
        status: 'FAILED',
        error: {
          message:
            'Command failed (host:transport:emulator-5554): device offline',
        },
      };
      for (const flow of ran) {
        const name = path.basename(flow.file, '.yaml');
        mkdirSync(path.join(folder, name), { recursive: true });
        writeFileSync(
          path.join(folder, name, 'commands.json'),
          JSON.stringify(
            flow === motion
              ? [{ command: { launchAppCommand: {} }, metadata: offline }]
              : [],
          ),
        );
      }
      const failures: [Flow, string][] = [
        [
          geolocation,
          "maestro.android.DeviceServerDiedException: Device server died during 'viewHierarchy' on emulator-5554 (568ms since last byte, connection age 152218ms): StatusRuntimeException: UNAVAILABLE",
        ],
        [motion, 'Unknown error'],
        [
          region,
          "maestro.android.DeviceServerDiedException: Device server died during 'setLocation' on emulator-5554 (10ms since last byte, connection age 153237ms): StatusRuntimeException: UNAVAILABLE",
        ],
        [shareTarget, 'Element not found: Text matching regex: Share'],
      ];
      writeFileSync(
        path.join(outputDir, 'report-1.xml'),
        `<testsuites><testsuite>${failures
          .map(([flow, message]) => {
            const name = path.basename(flow.file, '.yaml');
            return `<testcase id="${name}" name="${name}"><failure>${message}</failure></testcase>`;
          })
          .join('')}</testsuite></testsuites>`,
      );
      return {
        code: 1,
        output: [
          '[Failed] geolocation (6s)',
          '[Failed] motion (61ms)',
          '[Failed] region (473ms)',
          '[Failed] share-target (21s) (Element not found: Text matching regex: Share)',
        ].join('\n'),
      };
    };

    it('runs every flow that failed in that session again once the emulator is back', async () => {
      maestro
        .mockImplementationOnce(died)
        .mockResolvedValueOnce(passed(...ran));

      const outcomes = await runFlows(ran, options);

      for (const flow of ran) {
        expect(outcomes.get(flow)).toEqual({ status: 'passed' });
      }
      expect(recover).toHaveBeenCalledOnce();
      expect(sessions()).toEqual([
        ['geolocation.yaml', 'motion.yaml', 'region.yaml', 'share-target.yaml'],
        ['geolocation.yaml', 'motion.yaml', 'region.yaml', 'share-target.yaml'],
      ]);
    });

    it('takes a command adb failed with the emulator offline for a lost device', async () => {
      await died();

      expect(lostDevice(outputDir, motion)).toBe(true);
      expect(lostDevice(outputDir, shareTarget)).toBe(false);
    });
  });
});

describe('runFlows when nothing explains a failure', () => {
  let outputDir: string;
  let options: FlowRunOptions;
  let recover: ReturnType<typeof vi.fn<() => Promise<void>>>;

  const named = (file: string) => FLOWS.find((flow) => flow.file === file)!;
  // Seven flows with no device-fault check of their own, so that three of
  // them failing is no more than half (retriesUnexplained).
  const [first, second, third, fourth, fifth, sixth, seventh] = [
    'app.yaml',
    'lazy-route.yaml',
    'xelement.yaml',
    'main-thread.yaml',
    'background.yaml',
    'gestures.yaml',
    'http.yaml',
  ].map(named) as [Flow, Flow, Flow, Flow, Flow, Flow, Flow];
  const all = [first, second, third, fourth, fifth, sixth, seventh];
  const name = (flow: Flow) => path.basename(flow.file, '.yaml');
  const failed = (
    flow: Flow,
    reason = 'Assertion is false: "Count: 0" is visible',
  ) => `[Failed] ${name(flow)} (31s) (${reason})`;
  const passedLine = (flow: Flow) => `[Passed] ${name(flow)} (9s)`;

  beforeEach(() => {
    recover = vi.fn(async () => {});
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
    options = {
      device: '71778C17-57BD-4191-8B57-B2666A8CC0BA',
      appId: 'com.example.app',
      platform: 'ios',
      host: {
        kind: 'shell',
        binary: 'App.app',
        appId: 'com.example.app',
        processName: 'App',
      },
      outputDir,
      logFile: path.join(outputDir, 'commands.log'),
      screenshot: async () => {},
      recover,
      deviceOff: async () => false,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('runs a flow that failed again after a restart, and calls it flaky when it passes', async () => {
    maestro
      .mockResolvedValueOnce({
        code: 1,
        output: [
          passedLine(first),
          failed(second, 'Assertion is false: "Shared: url" is visible'),
          passedLine(third),
        ].join('\n'),
      })
      .mockResolvedValueOnce({ code: 0, output: passedLine(second) });

    const outcomes = await runFlows([first, second, third], options);

    expect(outcomes.get(second)).toEqual({
      status: 'passed',
      flaky: 'Assertion is false: "Shared: url" is visible',
    });
    expect(outcomes.get(first)).toEqual({ status: 'passed' });
    expect(sessions()).toEqual([
      ['app.yaml', 'lazy-route.yaml', 'xelement.yaml'],
      ['lazy-route.yaml'],
    ]);
    expect(recover).toHaveBeenCalledOnce();
  });

  it('puts the device back before every session, also after one that failed or hung', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const steps: string[] = [];
    const answer = (result: RunResult) => async () => {
      steps.push('session');
      return result;
    };
    maestro
      .mockImplementationOnce(
        answer({
          code: 1,
          output: [
            failed(first),
            passedLine(second),
            passedLine(third),
            passedLine(fourth),
          ].join('\n'),
        }),
      )
      // Hung on the flow that ran again, with nothing printed.
      .mockImplementationOnce(
        answer({ code: 1, output: '', timedOut: { output: '' } }),
      )
      .mockImplementationOnce(answer({ code: 0, output: passedLine(first) }));

    const outcomes = await runFlows([first, second, third, fourth], {
      ...options,
      recover: async () => {
        steps.push('recover');
      },
      beforeSession: async () => {
        steps.push('beforeSession');
      },
    });

    expect(outcomes.get(first)?.status).toBe('passed');
    expect(steps).toEqual([
      'beforeSession',
      'session',
      'recover',
      'beforeSession',
      'session',
      // recover doesn't run after a session that hung.
      'beforeSession',
      'session',
    ]);
  });

  it("doesn't run the failures again when more than half of the flows failed", async () => {
    maestro.mockResolvedValueOnce({
      code: 1,
      output: [failed(first), passedLine(second), failed(third)].join('\n'),
    });

    const outcomes = await runFlows([first, second, third], options);

    expect(maestro).toHaveBeenCalledOnce();
    expect(recover).not.toHaveBeenCalled();
    expect(outcomes.get(first)).toMatchObject({ status: 'failed' });
    expect(outcomes.get(third)).toMatchObject({ status: 'failed' });
  });

  it("doesn't run a flow marked as a known failure on the platform again", async () => {
    const known: Flow = {
      ...first,
      knownFailure: { ios: '#1 the counter is off by one' },
    };
    maestro.mockResolvedValueOnce({
      code: 1,
      output: [failed(known), passedLine(second)].join('\n'),
    });

    const outcomes = await runFlows([known, second], options);

    expect(maestro).toHaveBeenCalledOnce();
    expect(outcomes.get(known)).toMatchObject({ status: 'failed' });
  });

  it('runs a flow marked as a known failure on the other platform again', async () => {
    const known: Flow = {
      ...first,
      knownFailure: { android: '#1 the counter is off by one' },
    };
    maestro
      .mockResolvedValueOnce({
        code: 1,
        output: [failed(known), passedLine(second)].join('\n'),
      })
      .mockResolvedValueOnce({ code: 0, output: passedLine(known) });

    const outcomes = await runFlows([known, second], options);

    expect(maestro).toHaveBeenCalledTimes(2);
    expect(outcomes.get(known)).toMatchObject({ status: 'passed' });
  });

  describe('when flows fail in a row', () => {
    // The nightly run of 2026-12-10 (#1313): calendar-events.yaml's alert
    // stayed over the app, and every flow after it failed at "Count: 0".
    const streak = [
      passedLine(first),
      failed(
        second,
        'Assertion is false: "Allow Full Access|Allow" is visible',
      ),
      failed(third),
      failed(fourth),
    ].join('\n');
    const stoppedSession: RunResult = {
      code: 1,
      // What Maestro printed once it was told to stop.
      output: `${streak}\n${failed(fifth)}\n${failed(sixth)}\n${failed(seventh)}`,
      stopped: {
        reason: '3 flows in a row failed',
        output: streak,
      },
    };

    it('stops the session, restarts the device, and runs the flows that failed and the ones it never reached in a new one', async () => {
      maestro.mockResolvedValueOnce(stoppedSession).mockResolvedValueOnce({
        code: 0,
        output: [second, third, fourth, fifth, sixth, seventh]
          .map(passedLine)
          .join('\n'),
      });

      const outcomes = await runFlows(all, options);

      expect(sessions()).toEqual([
        all.map(({ file }) => file),
        [second, third, fourth, fifth, sixth, seventh].map(({ file }) => file),
      ]);
      expect(recover).toHaveBeenCalledOnce();
      // The first failure of the streak is the flaky one. The flows after it
      // ran on the device it left, and aren't.
      expect(outcomes.get(second)).toEqual({
        status: 'passed',
        flaky: 'Assertion is false: "Allow Full Access|Allow" is visible',
      });
      for (const flow of [third, fourth, fifth, sixth, seventh]) {
        expect(outcomes.get(flow)).toEqual({ status: 'passed' });
      }
    });

    it('stops a session for a streak only once', async () => {
      maestro.mockResolvedValueOnce(stoppedSession).mockResolvedValueOnce({
        code: 1,
        output: [second, third, fourth, fifth, sixth, seventh]
          .map((flow) => failed(flow))
          .join('\n'),
      });

      const outcomes = await runFlows(all, options);

      const stopOn = maestro.mock.calls.map(
        ([, , runOptions]) => runOptions.stopOn,
      );
      expect(stopOn[0]).toBeTypeOf('function');
      expect(stopOn[1]).toBeUndefined();
      // Every flow but the first failed twice, or once with more than half
      // failing, so none runs a third time.
      expect(maestro).toHaveBeenCalledTimes(2);
      for (const flow of [second, third, fourth, fifth, sixth, seventh]) {
        expect(outcomes.get(flow)).toMatchObject({ status: 'failed' });
      }
    });
  });
});

describe('runFlows on a wait that came near its timeout', () => {
  let outputDir: string;

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  /**
   * Saves `flow`'s commands.json with one wait that took `took` ms of 20 s.
   */
  const saveWait = (flow: Flow, took: number) => {
    const dir = path.join(
      outputDir,
      '2026-12-10_052406',
      path.basename(flow.file, '.yaml'),
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'commands.json'),
      JSON.stringify([
        {
          command: {
            assertConditionCommand: {
              condition: { visible: { textRegex: 'Count: 0' } },
              timeout: '20000',
            },
          },
          metadata: { status: 'COMPLETED', duration: took },
        },
      ]),
    );
  };

  it('warns about it in the flows that passed, once the flows have run', async () => {
    saveWait(app, 14_000);
    saveWait(http, 21_000);
    const httpFailed =
      '[Failed] http (31s) (Assertion is false: "HTTP: pong" is visible)';
    maestro
      .mockResolvedValueOnce({
        code: 1,
        output: [passed(app).output, httpFailed].join('\n'),
      })
      .mockResolvedValueOnce({ code: 1, output: httpFailed });

    await runFlows([app, http], {
      device: 'emulator-5554',
      appId: 'com.example.app',
      platform: 'android',
      host: {
        kind: 'shell',
        binary: 'app.apk',
        appId: 'com.example.app',
        processName: 'com.example.app',
      },
      outputDir,
      logFile: path.join(outputDir, 'commands.log'),
      screenshot: async () => {},
    });

    // http.yaml's wait ended in time too, but its flow failed twice, which
    // says so already.
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.filter(([line]) =>
          String(line).startsWith('! The wait for'),
        ),
    ).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledWith(
      '! The wait for "Count: 0" took 14.0 s of its 20.0 s on android, in native/app.yaml, which passed. A wait this close to its limit is the next flaky failure: give it more time (a wait ends as soon as its text shows, so a passing run loses nothing), or find out what made it slow.',
    );
  });
});

describe('runFlows on a flow that checks its screenshots', () => {
  let outputDir: string;
  let options: FlowRunOptions;

  const named = (file: string) => FLOWS.find((flow) => flow.file === file)!;
  const [app, lazy, xelement] = [
    'app.yaml',
    'lazy-route.yaml',
    'xelement.yaml',
  ].map(named) as [Flow, Flow, Flow];
  // A real flow file, with a check that fails on any magenta pixel.
  const pixels: Flow = {
    file: 'display-none.yaml',
    description: 'draws no magenta',
    screenshots: (colors) => {
      const shot = colors('shot');
      if (!shot) return 'no shot';
      return shot.has('255,0,255') ? 'magenta was drawn' : undefined;
    },
  };

  /**
   * An 8-bit RGB PNG of one row, a pixel of each color, as
   * `simctl io screenshot` saves one. countColors reads no CRC, so each
   * chunk's is left 0.
   */
  const png = (colors: (readonly [number, number, number])[]) => {
    const chunk = (type: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return Buffer.concat([
        length,
        Buffer.from(type, 'latin1'),
        data,
        Buffer.alloc(4),
      ]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(colors.length, 0);
    header.writeUInt32BE(1, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.from([0, ...colors.flat()]))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  };

  /**
   * Saves the pixels flow's `shot` in the Maestro session started at
   * `session`.
   */
  const saveShot = (session: string, magenta: boolean) => {
    const dir = path.join(outputDir, session, 'display-none', 'takeScreenshot');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'shot.png'),
      png([[255, 255, 255], magenta ? [255, 0, 255] : [0, 0, 0]]),
    );
  };

  const passedLines = (...flows: Flow[]) => ({
    code: 0,
    output: flows
      .map((flow) => `[Passed] ${path.basename(flow.file, '.yaml')} (9s)`)
      .join('\n'),
  });

  beforeEach(() => {
    outputDir = mkdtempSync(path.join(tmpdir(), 'maestro-output-'));
    options = {
      device: '71778C17-57BD-4191-8B57-B2666A8CC0BA',
      appId: 'com.example.app',
      platform: 'ios',
      host: {
        kind: 'shell',
        binary: 'App.app',
        appId: 'com.example.app',
        processName: 'App',
      },
      outputDir,
      logFile: path.join(outputDir, 'commands.log'),
      screenshot: async () => {},
      recover: async () => {},
      deviceOff: async () => false,
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(outputDir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('passes a flow whose screenshots pass its check', async () => {
    maestro.mockImplementationOnce(async () => {
      saveShot('2026-12-13_210150', false);
      return passedLines(app, pixels, lazy, xelement);
    });

    const outcomes = await runFlows([app, pixels, lazy, xelement], options);

    expect(outcomes.get(pixels)).toEqual({ status: 'passed' });
    expect(maestro).toHaveBeenCalledOnce();
  });

  it("fails a flow Maestro passed when its screenshots don't pass, and runs it again", async () => {
    maestro
      .mockImplementationOnce(async () => {
        saveShot('2026-12-13_210150', true);
        return passedLines(app, pixels, lazy, xelement);
      })
      .mockImplementationOnce(async () => {
        saveShot('2026-12-13_210400', true);
        return passedLines(pixels);
      });

    const outcomes = await runFlows([app, pixels, lazy, xelement], options);

    expect(outcomes.get(pixels)).toEqual({
      status: 'failed',
      reason: 'magenta was drawn',
    });
    expect(outcomes.get(app)).toEqual({ status: 'passed' });
    expect(sessions()).toEqual([
      ['app.yaml', 'display-none.yaml', 'lazy-route.yaml', 'xelement.yaml'],
      ['display-none.yaml'],
    ]);
  });

  it('reads the screenshots of the latest session the flow ran in', async () => {
    maestro
      .mockImplementationOnce(async () => {
        saveShot('2026-12-13_210150', true);
        return passedLines(app, pixels, lazy, xelement);
      })
      .mockImplementationOnce(async () => {
        saveShot('2026-12-13_210400', false);
        return passedLines(pixels);
      });

    const outcomes = await runFlows([app, pixels, lazy, xelement], options);

    expect(outcomes.get(pixels)).toEqual({
      status: 'passed',
      flaky: 'magenta was drawn',
    });
  });

  it('hands the check nothing for a screenshot the flow never saved', async () => {
    maestro
      .mockResolvedValueOnce(passedLines(app, pixels, lazy, xelement))
      .mockResolvedValueOnce(passedLines(pixels));

    const outcomes = await runFlows([app, pixels, lazy, xelement], options);

    expect(outcomes.get(pixels)).toEqual({
      status: 'failed',
      reason: 'no shot',
    });
  });

  it('hands the check nothing for a screenshot it cannot read', async () => {
    maestro
      .mockImplementationOnce(async () => {
        const dir = path.join(
          outputDir,
          '2026-12-13_210150',
          'display-none',
          'takeScreenshot',
        );
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'shot.png'), 'not a PNG');
        return passedLines(app, pixels, lazy, xelement);
      })
      .mockResolvedValueOnce(passedLines(pixels));

    const outcomes = await runFlows([app, pixels, lazy, xelement], options);

    expect(outcomes.get(pixels)).toMatchObject({ reason: 'no shot' });
  });
});
