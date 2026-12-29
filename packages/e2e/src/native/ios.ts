import { copyFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import {
  check,
  run,
  runAllowFailure,
  start,
  step,
  stop,
  waitFor,
} from '../process.ts';
import { EXPLORER, getExplorer } from './explorer.ts';
import {
  ensureLibraryPhoto,
  startAddingLibraryPhoto,
} from './library-photo.ts';
import {
  flowsFor,
  type NativeHost,
  judgeFlow,
  LOG_LINE_PROCESS,
  runFlows,
  type Shard,
  withoutAndroidSdk,
} from './maestro.ts';
import { repairPosterStore } from './poster-store.ts';

/** The simulator the E2E tests create and reuse, so a developer's own stays untouched. */
const DEVICE_NAME = 'AngularLynx E2E';

/**
 * A simulator's own files, which CoreSimulator keeps on the Mac.
 */
const deviceData = (udid: string) =>
  path.join(homedir(), 'Library/Developer/CoreSimulator/Devices', udid, 'data');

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
 * Empties the photo library of a simulator `simctl create` just made, before
 * its first boot, so the Photos daemon starts with a library of its own
 * rather than the runtime's sample photos (#1053).
 *
 * `simctl create` copies the runtime's SampleContent into the new device:
 * five JPEGs and IMG_0006.HEIC, with a Photos.sqlite whose thumbnails are an
 * older version (25, where iOS 27 wants 31). On the first boot the daemon
 * migrates the library, deletes every thumbnail and rebuilds all six
 * ("Rebuilding thumbs for batch of 6 assets"), decoding the HEIC in a
 * VideoToolbox HEVC tile decompression session. On GitHub's macOS runners
 * that session never finishes, and every photo library change waits behind
 * it: save-photo.yaml's add went unanswered in 21 of 33 iOS jobs, each
 * costing a reboot. A local Simulator gets through it in about 10 seconds,
 * which is why it only showed on CI.
 *
 * With the library gone, the daemon creates an empty one on the first boot,
 * with nothing to migrate or decode. No flow uses the sample photos:
 * photo.yaml picks the harness's own, the newest in the library.
 *
 * Only before the first boot: a simulator that has booted has a library the
 * daemon already migrated, and runs fine with it.
 */
const emptySamplePhotoLibrary = (udid: string) => {
  const media = path.join(deviceData(udid), 'Media');
  if (!existsSync(media)) {
    console.warn(
      `${DEVICE_NAME} has no photo library at ${media}; booting it as it is.`,
    );
    return;
  }
  for (const folder of ['DCIM', 'PhotoData']) {
    rmSync(path.join(media, folder), { recursive: true, force: true });
  }
};

/**
 * Boots the E2E simulator, creating it on the newest iOS runtime that runs a
 * plain iPhone Pro first. On GitHub's runners a simulator sometimes fails to
 * boot ("Data Migration Failed"); like Lynx's own CI
 * (run_sparkling_smoke.sh), fall back to the next runtime when that happens.
 */
export const bootSimulator = async (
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
    let udid = device?.udid;
    if (udid === undefined) {
      udid = (
        await simctl(
          ['create', DEVICE_NAME, deviceType.identifier, runtime.identifier],
          logFile,
        )
      ).trim();
      emptySamplePhotoLibrary(udid);
    }
    if (device?.state === 'Booted') {
      return udid;
    }
    // Only while it's shut down: a booting simulator's PosterBoard may be
    // writing the store. A new simulator has no store until its first boot.
    if (device?.state === 'Shutdown') {
      const broken = repairPosterStore(deviceData(udid));
      if (broken.length > 0) {
        console.warn(
          `${DEVICE_NAME}'s PosterBoard store had ${broken.length} StandBy poster(s) naming no descriptor (${broken.join(', ')}), which crash PosterBoard on every boot ("PosterBoard quit unexpectedly" on the Mac). Removed the store, so PosterBoard builds a new one.`,
        );
      }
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
 * How long the warm-up launch waits for the app's process to log its first
 * line. The slowest first launch seen took 25s before it did (see
 * {@link warmUpLaunch}); the limit leaves room for a slower one, and a
 * launch that takes longer only costs the flows a wait they'd have had anyway.
 */
const WARM_UP_START_MS = 90_000;

/**
 * How long the warm-up launch keeps the app open once it has started, so it
 * loads its bundle and draws its first screen (about two seconds on GitHub's
 * runners) before it's stopped.
 */
const WARM_UP_RUN_MS = 5_000;

/**
 * CoreSimulator's own log on the Mac, where CoreSimulatorService records the
 * simulators it boots and shuts down.
 */
const CORE_SIMULATOR_LOG = path.join(
  homedir(),
  'Library/Logs/CoreSimulator/CoreSimulator.log',
);

/**
 * The simulator's state as simctl lists it (`Booted`, `Shutdown`, ...), or
 * undefined if simctl didn't answer, which isn't taken for a shut-down
 * simulator.
 */
const simulatorState = async (udid: string, logFile: string) => {
  const result = await runAllowFailure(
    'xcrun',
    ['simctl', 'list', 'devices', '--json'],
    { cwd: process.cwd(), logFile, echo: false, timeout: { ms: 60_000 } },
  );
  if (result.code !== 0) {
    return undefined;
  }
  try {
    const { devices } = JSON.parse(result.output) as Pick<
      SimctlList,
      'devices'
    >;
    return Object.values(devices)
      .flat()
      .find((device) => device.udid === udid)?.state;
  } catch {
    return undefined;
  }
};

/**
 * Launches the app once, waits for it to start, and stops it, before Maestro
 * runs any flow.
 *
 * On GitHub's macOS runners the simulator sometimes takes 15 to 25 seconds to
 * start the first process of an app installed moments before: the process
 * exists, but logs nothing and draws nothing until then (issue #1041: 25s
 * before UIKit's first line on run 46229701255, the launch itself 17s on run
 * 46231328691; #862 had 24s). Later launches of the same app take 2 to 6
 * seconds. Every flow waits 20s for the app's first screen (open-app.yaml),
 * so the first flow of a session failed on a blank screen now and then,
 * whichever it was. Paying for that first launch here keeps it out of the
 * flows. It isn't a test: a launch that fails or stays silent is only
 * reported, and the flows run either way.
 */
const warmUpLaunch = async (
  udid: string,
  appId: string,
  appLog: () => string,
  logFile: string,
) => {
  const startedAt = Date.now();
  const launched = await runAllowFailure(
    'xcrun',
    ['simctl', 'launch', udid, appId],
    { cwd: process.cwd(), logFile, echo: false, timeout: { ms: 120_000 } },
  );
  // simctl prints "<bundle id>: <pid>" once the simulator started it.
  const pid = new RegExp(`${appId.replaceAll('.', '\\.')}: (\\d+)`).exec(
    launched.output,
  )?.[1];
  if (launched.code !== 0 || pid === undefined) {
    console.warn(
      `The warm-up launch of ${appId} failed (simctl exited with code ${launched.code}); running the flows anyway.`,
    );
    return;
  }
  const logged = () =>
    appLog()
      .split('\n')
      .some((line) => LOG_LINE_PROCESS.exec(line)?.[1] === pid);
  try {
    await waitFor(`${appId} to start`, logged, {
      timeoutMs: WARM_UP_START_MS,
    });
    console.log(
      `Warmed up ${appId}: it started in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`,
    );
    await new Promise((resolve) => setTimeout(resolve, WARM_UP_RUN_MS));
  } catch {
    console.warn(
      `${appId} logged nothing in ${WARM_UP_START_MS / 1000}s after its warm-up launch; running the flows anyway.`,
    );
  }
  await runAllowFailure('xcrun', ['simctl', 'terminate', udid, appId], {
    cwd: process.cwd(),
    logFile,
    echo: false,
    timeout: { ms: 60_000 },
  });
};

/**
 * The permissions the app's own build gets on iOS before it runs (`simctl
 * privacy grant`), so no flow waits for an iOS prompt. Android still asks,
 * and its flows answer, so the modules' code that asks is still tested.
 *
 * iOS draws each prompt in a process of its own, which GitHub's macOS runners
 * start late, and a prompt that comes up after its flow stopped waiting stays
 * over the app, failing every flow after it. calendar-events.yaml's alert
 * came up after a whole minute (#1317), and contacts.yaml's share sheet 28 to
 * 62 seconds after its tap (#1123, #1212), the flow that failed first most
 * often. The `stable-native-flows` lint rule turns away a flow that answers a
 * prompt on iOS, so a new one is granted here rather than tapped.
 *
 * App Tracking Transparency's prompt can't be granted (`simctl privacy` has no
 * service for it), so tracking.yaml still answers it.
 */
export const IOS_GRANTS = [
  // save-photo.yaml's add-only access. Its prompt is quick, but on GitHub's
  // iOS 27.2 Simulator an add sent the moment the person allowed it reached
  // the Photos daemon right after it dropped its cached authorizations for
  // the new answer, and was never answered.
  'photos-add',
  // calendar-events.yaml's full access, which Allow Full Access gives:
  // EventKit reads `fullAccess` and the simulator's calendars.
  'calendar',
  // contacts.yaml's getAll(), with full access, which "Share All" gives.
  'contacts',
  // apple-music.yaml's songs, and what now-playing.yaml finds playing.
  'media-library',
  // photo-albums.yaml's albums and photos, with full access.
  'photos',
  // reminders.yaml's lists and reminders.
  'reminders',
  // Always: region.yaml watches an area, which iOS allows only at all times.
  // It covers the location geolocation.yaml, background-location.yaml and
  // wifi.yaml (iOS gives a Wi-Fi network's name only to an app that may
  // locate the phone) ask for while the app is in use.
  'location-always',
  // record-audio.yaml and record-away.yaml.
  'microphone',
  // motion.yaml's step counter. The Simulator has no pedometer, so Core
  // Motion can't ask there: granted, the shell's module reads it as granted.
  'motion',
] as const;

/**
 * Lets links with `scheme` open the app `bundleId`, such as Lynx Explorer,
 * without iOS asking first ("Open in “LynxExplorer”?"), by saving the answer iOS would after a person taps Open:
 * LaunchServices keeps it per scheme and per app the link came from, which
 * for one `simctl` opens is CoreSimulatorBridge.
 *
 * open-app.yaml used to tap Open, and iOS draws the prompt late on GitHub's
 * macOS runners, like the permission prompts {@link IOS_GRANTS} avoids: on
 * the nightly run of 2026-12-23 it came up after the flow stopped looking for
 * it, and the link opened 58 seconds after it was sent (#1653).
 */
export const approveLinks = (
  udid: string,
  scheme: string,
  bundleId: string,
  logFile: string,
) =>
  simctl(
    [
      'spawn',
      udid,
      'defaults',
      'write',
      'com.apple.launchservices.schemeapproval',
      `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`,
      '-string',
      bundleId,
    ],
    logFile,
  );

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
    for (const service of IOS_GRANTS) {
      await simctl(['privacy', udid, 'grant', service, appId], logFile);
    }
  } else {
    await approveLinks(udid, 'lynx', EXPLORER.ios.bundleId, logFile);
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

  await warmUpLaunch(udid, appId, appLog, logFile);

  /**
   * When {@link deviceOff} last found the simulator shut down, until
   * {@link recover} boots it again and saves its log.
   */
  let shutDownAt: number | undefined;
  let offCount = 0;

  /**
   * Whether the simulator has shut down, which it has done by itself while
   * Maestro started (issue #1140); Maestro then took it for a physical
   * iPhone. Why it shuts down is still unknown, so this saves CoreSimulator's
   * log with the artifacts when it finds the simulator off.
   */
  const deviceOff = async () => {
    const state = await simulatorState(udid, logFile);
    if (state === undefined || state === 'Booted') {
      return false;
    }
    offCount++;
    shutDownAt = Date.now();
    console.warn(
      `${DEVICE_NAME} (${udid}) is ${state}, not Booted; saving CoreSimulator's log as ios-${host.kind}-shut-down-${offCount}-CoreSimulator.log.`,
    );
    // Only a debugging aid, like the screenshot: a log that can't be copied
    // mustn't keep the simulator from booting again and the flows from
    // running.
    try {
      copyFileSync(
        CORE_SIMULATOR_LOG,
        path.join(
          artifactsDir,
          `ios-${host.kind}-shut-down-${offCount}-CoreSimulator.log`,
        ),
      );
    } catch (error) {
      console.warn(
        `CoreSimulator's log couldn't be copied (${(error as Error).message}).`,
      );
    }
    return true;
  };

  /**
   * Restarts the simulator after Maestro lost it, so the flows that failed
   * run again on one that answers. On the run where Maestro lost it (#862),
   * the app's process was stuck: the driver couldn't stop it, and it would
   * still have been there for a new session. The app and the library photo
   * stay installed. Each command has a limit, since this runs when the
   * simulator has stopped answering. It also boots the simulator again after
   * it shut down (see {@link deviceOff}), when the shutdown fails harmlessly.
   */
  const recover = async () => {
    console.warn(`Restarting ${DEVICE_NAME} (${udid}).`);
    const offAt = shutDownAt;
    shutDownAt = undefined;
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
    if (offAt !== undefined) {
      // The simulator's own log from before it shut down, which a booted
      // simulator still has: ios-<host>.log streams only the app's process,
      // so it shows nothing once the app has stopped.
      const minutes = Math.ceil((Date.now() - offAt) / 60_000) + 10;
      await runAllowFailure(
        'xcrun',
        [
          'simctl',
          'spawn',
          udid,
          'log',
          'show',
          '--last',
          `${minutes}m`,
          '--style',
          'compact',
        ],
        {
          cwd: process.cwd(),
          logFile: path.join(
            artifactsDir,
            `ios-${host.kind}-shut-down-${offCount}-system.log`,
          ),
          echo: false,
          timeout: { ms: 5 * 60_000 },
        },
      );
    }
    logStreams.push(streamLog());
    // A new boot's first launch of the app can be as slow as the first
    // boot's.
    await warmUpLaunch(udid, appId, appLog, logFile);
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
      platform: 'ios',
      appId,
      host,
      outputDir: path.join(artifactsDir, `ios-${host.kind}`),
      logFile,
      screenshot,
      appLog,
      // The last stream is the one running: recover() starts a new one.
      appLogLive: () => {
        const { child } = logStreams.at(-1)!;
        return child.exitCode === null && child.signalCode === null;
      },
      recover,
      deviceOff,
      env: withoutAndroidSdk(process.env),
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
