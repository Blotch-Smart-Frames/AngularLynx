// cspell:words simctl openurl launchctl
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import {
  CheckError,
  check,
  exitWhenDone,
  run,
  runAllowFailure,
  start,
  step,
  stop,
} from '../process.ts';
import { HTTP_DATA, serveStatic } from '../static-server.ts';
import { retryAdbForkFailure } from './adb.ts';
import { crashesOf } from './background-refresh.ts';
import { approveLinks, bootSimulator } from './ios.ts';
import { type Platform, readAngularJson } from './native-package.ts';

/** The games page's link (fixtures/games.ts). */
const SCHEME = 'angularlynx-e2e';
const GAMES_LINK = `${SCHEME}://games`;

/**
 * How long the page has to report. The shells stop waiting for the phone's
 * game service well before it, and a new simulator's first launch of an app
 * takes the rest.
 */
const TIMEOUT_MS = 120_000;

/**
 * How long the app stays open after its report, before the screenshot: time
 * for the phone's own sign-in screen to come up, if it does.
 */
const SCREENSHOT_AFTER_MS = 5_000;

/**
 * What `LynxGames.status` can settle on in the app. Only Android's shell
 * answers `unavailable`, for a phone without Google Play services, which an
 * emulator image can be.
 */
const SETTLED: Record<Platform, readonly string[]> = {
  ios: ['signed-out', 'signed-in'],
  android: ['signed-out', 'signed-in', 'unavailable'],
};

/** The last report the games page made, from the static server's log. */
export const reportOf = (requests: string): URLSearchParams | undefined => {
  const query = [...requests.matchAll(/\/e2e-echo\?(games=\S+)/g)].at(-1)?.[1];
  return query === undefined ? undefined : new URLSearchParams(query);
};

/** What's wrong with the page's report, if anything. */
export const judgeReport = (
  platform: Platform,
  report: URLSearchParams | undefined,
): string[] => {
  if (!report) {
    return [
      `the games page made no request in ${TIMEOUT_MS / 1000}s: ${GAMES_LINK} didn't open it, or LynxGames.status stayed "starting".`,
    ];
  }
  const status = report.get('games')!;
  const unknown = report.get('unknown');
  const known = report.get('known');
  if (unknown === 'unavailable') {
    return [
      "the app has no AngularLynxGames module, though it's built with games.",
    ];
  }
  const failures: string[] = [];
  if (!SETTLED[platform].includes(status)) {
    failures.push(
      `LynxGames.status settled on "${status}", not ${SETTLED[platform].join(', ')}.`,
    );
  }
  if (unknown !== 'unknown-id') {
    failures.push(
      `a leaderboard angular.json doesn't have gave "${unknown}", not "unknown-id".`,
    );
  }
  // The page asks for nothing as someone who is signed in.
  const expected = status === 'signed-in' ? 'skipped' : status;
  if (known !== expected) {
    failures.push(
      `an achievement angular.json has gave "${known}", not "${expected}", with the status "${status}".`,
    );
  }
  return failures;
};

/** How the check drives a phone of one platform. */
type Phone = {
  /** Opens the games page in the app, as a link does. */
  readonly open: () => Promise<unknown>;
  readonly screenshot: (file: string) => Promise<unknown>;
  /** What shows that the app crashed, if it did. */
  readonly crashes: () => Promise<string[]>;
  readonly close: () => Promise<unknown>;
};

const onIos = async (
  binary: string,
  appId: string,
  logFile: string,
): Promise<Phone> => {
  const options = { cwd: process.cwd(), logFile, echo: false };
  const udid = await bootSimulator(logFile);
  const simctl = (...args: string[]) =>
    run('xcrun', ['simctl', ...args], options);
  const trySimctl = (...args: string[]) =>
    runAllowFailure('xcrun', ['simctl', ...args], {
      ...options,
      timeout: { ms: 60_000 },
    });
  await simctl('install', udid, binary);
  await approveLinks(udid, SCHEME, appId, logFile);
  return {
    open: () => simctl('openurl', udid, GAMES_LINK),
    screenshot: (file) => trySimctl('io', udid, 'screenshot', file),
    crashes: async () => {
      const { code, output } = await trySimctl(
        'spawn',
        udid,
        'launchctl',
        'list',
      );
      return code !== 0 || output.includes(`UIKitApplication:${appId}`)
        ? []
        : ['It no longer runs on the simulator.'];
    },
    close: () => trySimctl('shutdown', udid),
  };
};

const onAndroid = async (
  binary: string,
  appId: string,
  logFile: string,
  artifactsDir: string,
): Promise<Phone> => {
  const options = {
    cwd: process.cwd(),
    logFile,
    echo: false,
    timeout: { ms: 120_000 },
  };
  const tryAdb = (...args: string[]) => runAllowFailure('adb', args, options);
  const adb = async (...args: string[]) => {
    const result = await retryAdbForkFailure(() => tryAdb(...args));
    check(
      result.code === 0,
      `\`adb ${args.join(' ')}\` exited with code ${result.code}: ${result.output}`,
    );
    return result;
  };
  await adb('wait-for-device');
  // The flows' app has the same ID, and what it was granted and has stored.
  await tryAdb('uninstall', appId);
  await adb('install', binary);
  await adb('reverse', `tcp:${HTTP_DATA.port}`, `tcp:${HTTP_DATA.port}`);
  await adb('logcat', '-c');
  const logcat = start('adb', ['logcat', '-v', 'time'], {
    cwd: process.cwd(),
    logFile: path.join(artifactsDir, 'android-games-logcat.log'),
    echo: false,
  });
  return {
    open: () =>
      adb(
        'shell',
        'am',
        'start',
        '-W',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        GAMES_LINK,
        appId,
      ),
    screenshot: async (file) => {
      const onDevice = '/data/local/tmp/angular-lynx-e2e-games.png';
      await tryAdb('shell', 'screencap', '-p', onDevice);
      await tryAdb('pull', onDevice, file);
    },
    crashes: () => Promise.resolve(crashesOf(logcat.output(), appId)),
    close: async () => {
      stop(logcat.child);
      await tryAdb('uninstall', appId);
      await tryAdb('reverse', '--remove-all');
    },
  };
};

/**
 * Opens the app built with angular.json's `games` on the simulator or the
 * emulator, and checks what its games page reports: that the shell has the
 * module, that `LynxGames.status` settles without an account, and that the
 * module knows the names in angular.json from the ones that aren't.
 *
 * It's an app of its own, and Maestro doesn't drive it: the phone signs people
 * in as such an app starts, and its screen may cover the page at a time of
 * the phone's choosing. So nothing here taps, and the screenshot shows whether
 * the screen came up.
 */
export const checkGames = async ({
  platform,
  appId,
  binary,
  artifactsDir,
}: {
  platform: Platform;
  appId: string;
  /** The app's `-simulator.app` or `.apk`. */
  binary: string;
  artifactsDir: string;
}) => {
  step(`Layer 6: the ${platform} app with games`);
  mkdirSync(artifactsDir, { recursive: true });
  const logFile = path.join(artifactsDir, `${platform}-games-commands.log`);
  const requestLog = path.join(artifactsDir, `${platform}-games-requests.log`);
  writeFileSync(requestLog, '');
  const report = () => reportOf(readFileSync(requestLog, 'utf8'));
  const server = await serveStatic(HTTP_DATA.routes, {
    host: '127.0.0.1',
    port: HTTP_DATA.port,
    onRequest: (line) =>
      appendFileSync(requestLog, `${new Date().toISOString()} ${line}\n`),
  });
  let phone: Phone | undefined;
  const failures: string[] = [];
  try {
    phone = await (platform === 'ios'
      ? onIos(binary, appId, logFile)
      : onAndroid(binary, appId, logFile, artifactsDir));
    await phone.open();
    const deadline = Date.now() + TIMEOUT_MS;
    while (!report() && Date.now() < deadline) await delay(1_000);
    await delay(SCREENSHOT_AFTER_MS);
    await phone.screenshot(path.join(artifactsDir, `${platform}-games.png`));
    failures.push(...judgeReport(platform, report()));
    const crashes = await phone.crashes();
    if (crashes.length > 0) {
      failures.push(`the app crashed:\n${crashes.join('\n')}`);
    }
  } finally {
    await phone?.close();
    server.close();
    server.closeAllConnections();
  }
  check(
    failures.length === 0,
    `The ${platform} app with games failed:\n  - ${failures.join('\n  - ')}\nA screenshot and logs are in ${artifactsDir}.`,
  );
  console.log(`✓ The ${platform} app with games reported "${report()}"`);
};

/**
 *   node packages/e2e/src/native/games.ts --platform ios \
 *     --app <app> --binary <the folder compile-features.ts --keep filled>
 *
 * `--app` is the built app's folder, for its ID.
 */
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      app: { type: 'string' },
      binary: { type: 'string' },
      'artifacts-dir': { type: 'string' },
    },
  });
  try {
    const { platform, app, binary } = values;
    check(
      platform === 'ios' || platform === 'android',
      '--platform must be ios or android',
    );
    check(app, "--app must point at the built app's folder");
    check(
      binary,
      '--binary must point at the folder compile-features.ts --keep filled',
    );
    const suffix = platform === 'ios' ? '-simulator.app' : '.apk';
    const file =
      existsSync(binary) &&
      readdirSync(binary).find((name) => name.endsWith(suffix));
    check(
      file,
      `${binary} has no ${suffix}: the app with games wasn't built (compile-features.ts --keep).`,
    );
    await checkGames({
      platform,
      appId: Object.values(readAngularJson(app).projects)[0]!.architect.build
        .options.appId,
      binary: path.join(binary, file),
      artifactsDir:
        values['artifacts-dir'] ??
        path.join(import.meta.dirname, '../../artifacts'),
    });
    exitWhenDone(0, 60_000);
  } catch (error) {
    console.error(
      `\n✗ ${error instanceof CheckError ? error.message : (error as Error).stack}`,
    );
    process.exit(1);
  }
}
