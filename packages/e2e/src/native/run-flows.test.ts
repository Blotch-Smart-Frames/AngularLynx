import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as processModule from '../process.ts';
import { runAllowFailure, type RunResult } from '../process.ts';
import { type Flow, type FlowRunOptions, runFlows } from './maestro.ts';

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

  it("doesn't run a flow again when it failed on a simulator that's still booted", async () => {
    const failure = {
      code: 1,
      output: '[Failed] app (19s) (Assertion is false)',
    };
    maestro.mockResolvedValueOnce({
      ...failure,
      output: `${failure.output}\n[Passed] http (4s)`,
    });

    const outcomes = await runFlows([app, http], options);

    expect(deviceOff).toHaveBeenCalledOnce();
    expect(recover).not.toHaveBeenCalled();
    expect(maestro).toHaveBeenCalledOnce();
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
