import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { check, run, runAllowFailure, start, step, stop } from '../process.ts';
import { EXPLORER, getExplorer } from './explorer.ts';
import {
  ensureLibraryPhoto,
  startAddingLibraryPhoto,
} from './library-photo.ts';
import {
  flowsFor,
  type NativeHost,
  judgeFlow,
  runFlows,
  type Shard,
} from './maestro.ts';

/** The simulator the E2E tests create and reuse, so a developer's own stays untouched. */
const DEVICE_NAME = 'AngularLynx E2E';

type SimctlList = {
  devices: Record<string, { name: string; udid: string; state: string }[]>;
  runtimes: {
    identifier: string;
    name: string;
    isAvailable: boolean;
    platform?: string;
    /** Newest first. */
    supportedDeviceTypes?: {
      identifier: string;
      name: string;
      productFamily?: string;
    }[];
  }[];
};

const simctl = async (args: string[], logFile: string) =>
  (
    await run('xcrun', ['simctl', ...args], {
      cwd: process.cwd(),
      logFile,
      echo: false,
    })
  ).output;

/**
 * Boots the E2E simulator, creating it on the newest iOS runtime that runs a
 * plain iPhone Pro first. On GitHub's runners a simulator sometimes fails to
 * boot ("Data Migration Failed"); like Lynx's own CI
 * (run_sparkling_smoke.sh), fall back to the next runtime when that happens.
 */
const bootSimulator = async (
  logFile: string,
  { wait = true }: { wait?: boolean } = {},
): Promise<string> => {
  const list = JSON.parse(
    await simctl(['list', '--json'], logFile),
  ) as SimctlList;
  /**
   * Each runtime runs only some device types, and the global device type
   * list isn't in release order: on GitHub's macOS 15 image its last iPhone
   * was the 6s Plus, which iOS 26 can't run (`simctl create` exit 147).
   */
  const iPhonesOf = (runtime: SimctlList['runtimes'][number]) =>
    runtime.supportedDeviceTypes?.filter(
      (type) => type.productFamily === 'iPhone',
    ) ?? [];
  const isPlainPro = (type: { name: string }) =>
    /^iPhone \d+ Pro$/.test(type.name);
  const newestFirst = list.runtimes
    .filter(
      (runtime) => runtime.isAvailable && runtime.identifier.includes('iOS'),
    )
    .reverse();
  check(
    newestFirst.length > 0,
    'No iOS Simulator runtime is installed. Install one in Xcode → Settings → Components.',
  );
  // Runtimes with a plain "iPhone <n> Pro" go first, even when a newer one
  // has none. iOS 27.1 runs only the iPhone Duo, a new screen shape on which
  // Lynx Explorer's page ignores Maestro's taps and `simctl io screenshot`
  // exits 22. Picking a Pro within the newest runtime alone still landed on
  // the Duo, so every nightly run on GitHub's 2026-10-23 xcode-27 image
  // failed; iOS 27.0's iPhone 18 Pro passes.
  const runtimes = [
    ...newestFirst.filter((runtime) => iPhonesOf(runtime).some(isPlainPro)),
    ...newestFirst.filter((runtime) => !iPhonesOf(runtime).some(isPlainPro)),
  ];

  for (const runtime of runtimes) {
    const iPhones = iPhonesOf(runtime);
    const deviceType = iPhones.find(isPlainPro) ?? iPhones[0];
    if (!deviceType) {
      console.warn(
        `${runtime.name} supports no iPhone; trying another runtime.`,
      );
      continue;
    }
    const device = list.devices[runtime.identifier]?.find(
      (candidate) => candidate.name === DEVICE_NAME,
    );
    const udid =
      device?.udid ??
      (
        await simctl(
          ['create', DEVICE_NAME, deviceType.identifier, runtime.identifier],
          logFile,
        )
      ).trim();
    if (device?.state === 'Booted') {
      return udid;
    }
    // Fails harmlessly when an earlier prepareIos() already started booting.
    await runAllowFailure('xcrun', ['simctl', 'boot', udid], {
      cwd: process.cwd(),
      logFile,
      echo: false,
    });
    if (!wait) {
      return udid;
    }
    const status = await runAllowFailure(
      'xcrun',
      ['simctl', 'bootstatus', udid, '-b'],
      {
        cwd: process.cwd(),
        logFile,
        echo: false,
      },
    );
    if (status.code === 0) {
      console.log(`Booted ${DEVICE_NAME} (${runtime.name}, ${udid})`);
      return udid;
    }
    console.warn(
      `${DEVICE_NAME} failed to boot on ${runtime.name}; trying another runtime.`,
    );
    await runAllowFailure('xcrun', ['simctl', 'delete', udid], {
      cwd: process.cwd(),
      logFile,
      echo: false,
    });
  }
  check(false, `${DEVICE_NAME} failed to boot on every installed iOS runtime.`);
};

/**
 * Starts booting the simulator and downloads Explorer without waiting for the
 * boot to finish. CI runs this first, so the boot (the slowest part of the
 * iOS job) overlaps with installing Maestro and the other setup steps. So
 * does adding photo.yaml's library photo, which a background job does once
 * the boot finishes: on CI's runners `simctl addmedia` can take minutes
 * (#624). Only the app's own build runs photo.yaml, but CI always tests it,
 * and a photo in the library changes nothing for Explorer's flows.
 */
export const prepareIos = async (logFile: string) => {
  step('Layer 6: start the iOS Simulator and download Lynx Explorer');
  const udid = await bootSimulator(logFile, { wait: false });
  startAddingLibraryPhoto(udid, logFile);
  await getExplorer('ios', logFile);
  console.log(`${DEVICE_NAME} (${udid}) is booting`);
};

/**
 * Lines in Explorer's log that mean the app's JavaScript failed. Lynx reports
 * uncaught errors and console.error through its own logger, tagged [lynx].
 */
const JS_ERROR_PATTERN =
  /\[lynx\].*\b(Uncaught|TypeError|ReferenceError|SyntaxError|RangeError|lynx_console.*error|js error)/i;

/**
 * Layer 6 on iOS: installs the app's own simulator build, or Lynx Explorer
 * opening the bundle, on the simulator and runs the Maestro flows against it.
 */
export const runOnIosSimulator = async ({
  host,
  artifactsDir,
  logFile,
  keepRunning = false,
  shard,
}: {
  host: NativeHost;
  artifactsDir: string;
  logFile: string;
  keepRunning?: boolean;
  /** Run only this part of the flows (see {@link Shard}). */
  shard?: Shard;
}) => {
  step(
    `Layer 6: iOS Simulator (${host.kind === 'shell' ? "the app's own build" : 'Lynx Explorer'})`,
  );
  const app =
    host.kind === 'shell' ? host.binary : await getExplorer('ios', logFile);
  const appId = host.kind === 'shell' ? host.appId : EXPLORER.ios.bundleId;
  const processName = host.kind === 'shell' ? host.processName : 'LynxExplorer';
  const udid = await bootSimulator(logFile);
  await simctl(['install', udid, app], logFile);
  // Only the shell runs photo.yaml, which picks this photo. In CI,
  // prepareIos() started adding it while the simulator booted.
  if (host.kind === 'shell') {
    await ensureLibraryPhoto(udid, logFile);
    // save-photo.yaml's add-only access, granted before the app runs. On
    // GitHub's iOS 27.2 Simulator, an add sent the moment the person allowed
    // it in the prompt has reached the Photos daemon, right after it dropped
    // its cached authorizations for the new answer, and never been answered.
    await simctl(['privacy', udid, 'grant', 'photos-add', appId], logFile);
  }

  // The app's own log, for JavaScript errors and for debugging failures,
  // with the simulator's Metal compiler's lines about the app: whether it
  // began the app's compiles is how stalledMetalCompiler (maestro.ts) tells a
  // compiler the simulator never started from the app's own fault. Each of
  // those lines names the app as "ParentProcessName=<process>_<pid>".
  const explorerLog = path.join(artifactsDir, `ios-${host.kind}.log`);
  writeFileSync(explorerLog, '');
  const streamLog = () =>
    start(
      'xcrun',
      [
        'simctl',
        'spawn',
        udid,
        'log',
        'stream',
        '--level',
        'debug',
        '--predicate',
        `process == "${processName}" OR (process == "MTLCompilerService" AND composedMessage CONTAINS "ParentProcessName=${processName}_")`,
      ],
      { cwd: process.cwd(), logFile: explorerLog, echo: false },
    );
  // A stream per boot of the simulator, since restarting it (recover below)
  // ends the stream.
  const logStreams = [streamLog()];
  const appLog = () => logStreams.map((stream) => stream.output()).join('');

  /**
   * Restarts the simulator after Maestro lost it, so the flows that failed
   * run again on one that answers. On the run where Maestro lost it (#862),
   * the app's process was stuck: the driver couldn't stop it, and it would
   * still have been there for a new session. The app and the library photo
   * stay installed. Each command has a limit, since this runs when the
   * simulator has stopped answering.
   */
  const recover = async () => {
    console.warn(`Restarting ${DEVICE_NAME} (${udid}).`);
    stop(logStreams.at(-1)!.child);
    const simctlWithin = (args: string[], minutes: number) =>
      runAllowFailure('xcrun', ['simctl', ...args], {
        cwd: process.cwd(),
        logFile,
        echo: false,
        timeout: { ms: minutes * 60_000 },
      });
    await simctlWithin(['shutdown', udid], 2);
    await simctlWithin(['boot', udid], 2);
    const status = await simctlWithin(['bootstatus', udid, '-b'], 5);
    if (status.code !== 0) {
      console.warn(
        `${DEVICE_NAME} didn't finish booting (simctl exited with code ${status.code}); running the flows anyway.`,
      );
    }
    logStreams.push(streamLog());
  };

  /**
   * Only a debugging aid, so its failure mustn't fail the host or hide the
   * flows' own results: on the iPhone Duo it exited 22, and the run reported
   * only that, even for the host whose flows had all passed. It takes a
   * second or two; the limit is for a simulator that has stopped answering,
   * which is when the screenshot of a Maestro hang is taken.
   */
  const screenshot = async (file: string) => {
    const result = await runAllowFailure(
      'xcrun',
      ['simctl', 'io', udid, 'screenshot', file],
      { cwd: process.cwd(), logFile, echo: false, timeout: { ms: 60_000 } },
    );
    if (result.code !== 0) {
      console.warn(
        `The screenshot ${path.basename(file)} failed (simctl exited with code ${result.code}).`,
      );
    }
  };

  const failures: string[] = [];
  try {
    const outcomes = await runFlows(flowsFor('ios', host, shard), {
      device: udid,
      appId,
      host,
      outputDir: path.join(artifactsDir, `ios-${host.kind}`),
      logFile,
      screenshot,
      appLog,
      recover,
    });
    for (const [flow, outcome] of outcomes) {
      const failure = judgeFlow(flow, 'ios', outcome);
      if (failure) {
        failures.push(failure);
      }
    }
    await screenshot(path.join(artifactsDir, `ios-${host.kind}-final.png`));
  } finally {
    stop(logStreams.at(-1)!.child);
    if (!keepRunning) {
      await runAllowFailure('xcrun', ['simctl', 'shutdown', udid], {
        cwd: process.cwd(),
        logFile,
        echo: false,
      });
    }
  }

  const jsErrors = appLog()
    .split('\n')
    .filter((line) => JS_ERROR_PATTERN.test(line));
  if (jsErrors.length > 0) {
    failures.push(`The app logged JavaScript errors:\n${jsErrors.join('\n')}`);
  }
  return failures;
};
