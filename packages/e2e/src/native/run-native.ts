import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CheckError, check, exitWhenDone, run, step } from '../process.ts';
import { HTTP_DATA, serveStatic } from '../static-server.ts';
import { runOnAndroidEmulator } from './android.ts';
import { prepareIos, runOnIosSimulator } from './ios.ts';
import {
  keepShell,
  shellKey,
  signApp,
  useKeptShell,
  xcodeVersion,
} from './kept-shell.ts';
import {
  flowsFor,
  type NativeHost,
  parseShard,
  type Shard,
} from './maestro.ts';
import {
  buildFromBundle,
  loadNativePackage,
  type Platform,
  readAngularJson,
} from './native-package.ts';

/**
 * Builds the app's binary from its built bundle with the native builder in
 * `nativeDir` (an unpacked @blotch/angular-lynx-native), calling it as `ng
 * build --platform` does. For an app copied without node_modules: CI's iOS
 * job gets the app the Linux build-app job scaffolded and bundled, so the
 * Mac only builds the shell. Installing the app there took 7 to 8 minutes of
 * the job, and the native builder uses only Node's built-ins.
 *
 * What it skips is `ng build --platform`'s own wiring (Angular CLI, the
 * builder, rspeedy), which is the same on every platform: build-app runs it
 * for Android, and the nightly macOS fresh-app job installs and builds the
 * app on a Mac.
 *
 * With `keptDir`, for iOS, it uses the shell kept there instead of building
 * one, or keeps the one it builds there (see kept-shell.ts).
 */
const buildWithNativePackage = async (
  platform: Platform,
  appDir: string,
  nativeDir: string,
  keptDir: string | undefined,
  logFile: string,
) => {
  step(`Layer 6: the ${platform} app, from the built bundle`);
  const projectName = Object.keys(readAngularJson(appDir).projects)[0]!;
  const bundleDir = path.join(appDir, 'dist');
  const log = (message: string) => {
    console.log(message);
    appendFileSync(logFile, `${message}\n`);
  };
  const outputDir = path.join(bundleDir, platform);
  const key = keptDir && shellKey({ appDir, nativeDir, xcode: xcodeVersion() });
  if (keptDir && key) {
    const app = await useKeptShell({
      key,
      keptDir,
      nativeDir,
      bundleDir,
      outputDir,
    });
    if (app) {
      await signApp(app, logFile);
      log(
        `  ✓ ${path.relative(appDir, app)}, an earlier run's build with this app's bundle: nothing else the build reads has changed`,
      );
      return;
    }
  }
  const { artifacts } = await buildFromBundle({
    native: await loadNativePackage(nativeDir),
    platform,
    appDir,
    bundleDir,
    workDir: path.join(tmpdir(), 'angular-lynx-e2e-native', projectName),
    outputDir,
    log,
  });
  for (const artifact of artifacts) {
    log(`  ✓ ${path.relative(appDir, artifact)}`);
  }
  const app = artifacts.find((artifact) => artifact.endsWith('-simulator.app'));
  if (keptDir && key && app) {
    await keepShell({ app, key, keptDir, nativeDir, bundleDir });
  }
};

/**
 * Describes the app's own binary from `ng build --platform`, the command users
 * run, for the Maestro flows. It runs the build first unless `prebuilt`: CI
 * builds the Android app in another job, before the emulator starts, and
 * hands this one the app's folder with the APK in `dist/android`. With
 * `nativeDir`, it builds the binary from the app's bundle with that native
 * builder instead (see buildWithNativePackage). The iOS build needs Lynx's
 * XCFrameworks: published ones, or a local folder in
 * ANGULAR_LYNX_IOS_FRAMEWORKS (see packages/native/README.md).
 */
const shellHost = async (
  platform: Platform,
  appDir: string,
  logFile: string,
  prebuilt: boolean,
  nativeDir: string | undefined,
  keptDir: string | undefined,
): Promise<NativeHost> => {
  if (nativeDir) {
    await buildWithNativePackage(platform, appDir, nativeDir, keptDir, logFile);
  } else if (!prebuilt) {
    step(`Layer 6: ng build --platform ${platform}`);
    await run('npx', ['ng', 'build', '--platform', platform], {
      cwd: appDir,
      logFile,
    });
  }
  const appId = Object.values(readAngularJson(appDir).projects)[0]!.architect
    .build.options.appId;
  const outputDir = path.join(appDir, 'dist', platform);
  const files = readdirSync(outputDir);
  // The Wear OS app's APK is beside the phone's (addWatchApp in scaffold.ts).
  const binary = files.find((file) =>
    platform === 'ios'
      ? file.endsWith('-simulator.app')
      : file.endsWith('.apk') && !file.endsWith('-watch.apk'),
  );
  check(
    binary,
    `ng build --platform ${platform} wrote no app to ${outputDir}.`,
  );
  // The flows pass without it, so nothing else would say it's missing.
  const watchApps =
    platform === 'ios'
      ? path.join(outputDir, binary, 'Watch')
      : path.join(outputDir, binary.replace(/\.apk$/, '-watch.apk'));
  check(
    existsSync(watchApps),
    `ng build --platform ${platform} built no watch app: ${watchApps} is missing, though the app's angular.json has watchApp.`,
  );
  return {
    kind: 'shell',
    binary: path.join(outputDir, binary),
    appId,
    // The executable is the .app's name without "-simulator".
    processName: binary.replace(/-simulator\.app$/, ''),
  };
};

/**
 * Runs the flows in `host` on the platform's simulator or emulator. Returns
 * the failures.
 */
const runFlows = (
  platform: Platform,
  host: NativeHost,
  {
    artifactsDir,
    logFile,
    requestLog,
    port,
    keepRunning,
    shard,
  }: {
    artifactsDir: string;
    logFile: string;
    requestLog: string;
    port: number;
    keepRunning: boolean;
    shard: Shard | undefined;
  },
) =>
  platform === 'ios'
    ? runOnIosSimulator({ host, artifactsDir, logFile, keepRunning, shard })
    : runOnAndroidEmulator({
        host,
        port,
        artifactsDir,
        logFile,
        requestLog,
        shard,
      });

/**
 * Lynx Explorer opening the app's bundle from the local static server
 * runNative() starts: the dev path, where `ng serve` hands Explorer a bundle
 * URL. Returns the failures.
 */
const runInExplorer = async (
  platform: Platform,
  requestLog: string,
  options: Parameters<typeof runFlows>[2],
): Promise<string[]> => {
  const { port } = options;
  // The bundle URL is passed unencoded. Explorer 4.1.0 read everything after
  // `url=` as-is; 4.3.0's router on iOS URL-decodes the `url` parameter
  // unless it holds `://` and an `&`. This URL has neither an `&` nor a `%`,
  // so it arrives the same either way. Re-check when bumping
  // EXPLORER.version.
  const bundleUrl = `http://127.0.0.1:${port}/main.lynx.bundle`;
  // Only this host's requests: the shell may have run first.
  const logStart = readFileSync(requestLog, 'utf8').length;
  const failures = await runFlows(
    platform,
    { kind: 'explorer', bundleUrl },
    options,
  );
  // Independent of the flows, which would only report that they couldn't
  // find an element: Explorer must at least have fetched the bundle.
  if (
    !readFileSync(requestLog, 'utf8')
      .slice(logStart)
      .includes('200 GET /main.lynx.bundle')
  ) {
    failures.push(
      `Lynx Explorer never fetched ${bundleUrl}; the deep link didn't open it (see ${platform}-requests.log).`,
    );
  }
  return failures;
};

/**
 * Serves the bundle for Lynx Explorer, and fixtures/http-data.json for the
 * counter fixture's HTTP check in both hosts, on localhost: the simulator
 * shares the Mac's network, and the emulator reaches the host through
 * `adb reverse`. Explorer allows plain HTTP. Every request is logged, since
 * which bundles the app actually requested is the first question when a
 * native check fails, and Explorer doesn't log it.
 */
const startServers = async (
  bundleDir: string | undefined,
  port: number,
  requestLog: string,
) => {
  writeFileSync(requestLog, '');
  const options = {
    host: '127.0.0.1',
    onRequest: (line: string) =>
      appendFileSync(requestLog, `${new Date().toISOString()} ${line}\n`),
  };
  const servers = [
    await serveStatic(
      [
        ...HTTP_DATA.routes,
        ...(bundleDir ? [{ prefix: '/', dir: path.resolve(bundleDir) }] : []),
      ],
      { ...options, port },
    ),
  ];
  // The fixture's URL has a fixed port.
  if (port !== HTTP_DATA.port) {
    servers.push(
      await serveStatic(HTTP_DATA.routes, {
        ...options,
        port: HTTP_DATA.port,
      }),
    );
  }
  // Every connection, so stopping the servers ends them as well. close()
  // alone waits for the ones still open: a WebSocket, which the server no
  // longer counts once upgraded, or a file still streaming to an app that
  // stopped reading it. Either would keep Node running after the run.
  const sockets = new Set<Socket>();
  for (const server of servers) {
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
  }
  return () => {
    for (const server of servers) {
      server.close();
    }
    for (const socket of sockets) {
      socket.destroy();
    }
  };
};

const HOST_NAMES = {
  shell: "the app's own build",
  explorer: 'Lynx Explorer',
} as const;

/**
 * Layer 6: runs an already-built app on a native platform, in the app's own
 * binary from `ng build --platform` (what users ship), in Lynx Explorer (what
 * `ng serve` uses), or in both.
 *
 *   node packages/e2e/src/native/run-native.ts --platform ios --dist <app>/dist
 *   node packages/e2e/src/native/run-native.ts --platform ios --app <app> --explorer
 *
 * CI's native jobs run this script with the app folder the Linux build-app
 * job made: the Android job with the APK built there (`--prebuilt`), the iOS
 * job with the native builder to build the app from its bundle (`--native`).
 * run.ts --ios --shell --explorer runs it on an app it builds itself.
 */
export const runNative = async ({
  platform,
  distDir,
  appDir,
  explorer = !appDir,
  prebuilt = false,
  nativeDir,
  keptDir,
  artifactsDir,
  port,
  keepRunning = false,
  shard,
}: {
  platform: Platform;
  /** The built app's dist/, which Explorer loads. Defaults to `<appDir>/dist`. */
  distDir?: string;
  /**
   * The app's folder. When set, Layer 6 tests the app's own binary from
   * `ng build --platform`.
   */
  appDir?: string;
  /** Also (or, without `appDir`, only) test in Lynx Explorer. */
  explorer?: boolean;
  /** Use the binary already in `<appDir>/dist/<platform>` instead of building it. */
  prebuilt?: boolean;
  /**
   * An unpacked @blotch/angular-lynx-native to build the binary with from
   * `<appDir>/dist`, instead of running `ng build --platform` in the app.
   */
  nativeDir?: string;
  /**
   * With `nativeDir`, a folder that keeps the iOS shell between runs: used if
   * the one in it was built from the same things (see shellKey), and filled
   * if not.
   */
  keptDir?: string;
  artifactsDir: string;
  port: number;
  keepRunning?: boolean;
  /**
   * Run only this part of each host's flows, so CI can split them across
   * machines (see {@link Shard}).
   */
  shard?: Shard;
}) => {
  mkdirSync(artifactsDir, { recursive: true });
  const logFile = path.join(artifactsDir, `${platform}-commands.log`);
  const bundleDir = distDir ?? (appDir && path.join(appDir, 'dist'));
  // The shell first: it's what users ship, and its build is the step most
  // likely to break. A failure in one host still lets the other run, so one
  // CI run reports both.
  let hosts: ('shell' | 'explorer')[] = [
    ...(appDir ? (['shell'] as const) : []),
    ...(explorer ? (['explorer'] as const) : []),
  ];
  check(hosts.length > 0, 'Nothing to test: pass --app, --dist or both.');
  // A shard can hold none of a host's flows when there are more shards than
  // flows (Explorer has 8). Running that host would open nothing, and
  // Explorer's bundle check would then report a deep link that never opened.
  const empty = hosts.filter(
    (kind) => flowsFor(platform, { kind }, shard).length === 0,
  );
  for (const kind of empty) {
    console.log(
      `Shard ${shard!.index} of ${shard!.count} holds none of ${HOST_NAMES[kind]}'s flows; skipping it.`,
    );
  }
  hosts = hosts.filter((kind) => !empty.includes(kind));
  check(
    hosts.length > 0,
    `Shard ${shard?.index} of ${shard?.count} holds no flows: use fewer shards.`,
  );
  const requestLog = path.join(artifactsDir, `${platform}-requests.log`);
  const stopServers = await startServers(
    explorer ? bundleDir : undefined,
    port,
    requestLog,
  );
  const failures: string[] = [];
  try {
    for (const [index, kind] of hosts.entries()) {
      const options = {
        artifactsDir,
        logFile,
        requestLog,
        port,
        // The next host reuses the booted simulator instead of booting it again.
        keepRunning: keepRunning || index < hosts.length - 1,
        shard,
      };
      try {
        const hostFailures =
          kind === 'shell'
            ? await runFlows(
                platform,
                await shellHost(
                  platform,
                  appDir!,
                  logFile,
                  prebuilt,
                  nativeDir,
                  keptDir,
                ),
                options,
              )
            : await runInExplorer(platform, requestLog, options);
        failures.push(
          ...hostFailures.map((failure) => `${HOST_NAMES[kind]}: ${failure}`),
        );
      } catch (error) {
        if (!(error instanceof CheckError)) {
          throw error;
        }
        failures.push(`${HOST_NAMES[kind]}: ${error.message}`);
      }
    }
  } finally {
    stopServers();
  }
  const tested = `${hosts.map((kind) => HOST_NAMES[kind]).join(' and ')}${shard ? `, shard ${shard.index} of ${shard.count}` : ''}`;
  check(
    failures.length === 0,
    `Layer 6 (${platform}, ${tested}) failed:\n  - ${failures.join('\n  - ')}\nScreenshots and logs are in ${artifactsDir}.`,
  );
  console.log(`✓ Layer 6 (${platform}, ${tested}) passed`);
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      // Test in Lynx Explorer, which loads this dist/ from a local server.
      dist: { type: 'string' },
      // Test the app's own binary (ng build --platform).
      app: { type: 'string' },
      // With --app, also test in Explorer, with the app's dist/.
      explorer: { type: 'boolean', default: false },
      // With --app, use the binary ng build --platform already wrote.
      prebuilt: { type: 'boolean', default: false },
      // With --app, build the binary from the app's dist/ with this unpacked
      // @blotch/angular-lynx-native, for an app without node_modules.
      native: { type: 'string' },
      // With --native, use the iOS shell kept in this folder, or keep the one
      // it builds there. CI caches it under kept-shell.ts's key.
      'kept-shell': { type: 'string' },
      'artifacts-dir': { type: 'string' },
      port: { type: 'string', default: '3210' },
      // Start the simulator booting and download Explorer, then exit. A later
      // run with --dist finds the simulator booted or booting.
      prepare: { type: 'boolean', default: false },
      // Run only <index>/<count> of each host's flows, such as 1/2: CI runs
      // each part on its own machine.
      shard: { type: 'string' },
      // Leave the simulator booted for what runs on it next.
      'keep-running': { type: 'boolean', default: false },
    },
  });
  try {
    check(
      values.platform === 'ios' || values.platform === 'android',
      '--platform must be ios or android',
    );
    const artifactsDir =
      values['artifacts-dir'] ??
      path.join(import.meta.dirname, '../../artifacts');
    if (values.prepare) {
      check(
        values.platform === 'ios',
        '--prepare only applies to --platform ios',
      );
      mkdirSync(artifactsDir, { recursive: true });
      await prepareIos(path.join(artifactsDir, 'ios-commands.log'));
    } else {
      check(
        values.dist || values.app,
        "--dist must point at the built app's dist/ folder, or --app at the app",
      );
      check(
        !values.prebuilt || values.app,
        '--prebuilt needs --app, the folder holding the built app',
      );
      check(
        !values.native || values.app,
        '--native needs --app, the folder holding the built app',
      );
      check(
        !values.native || !values.prebuilt,
        '--native builds the app; --prebuilt uses one already built. Pass one.',
      );
      check(
        !values['kept-shell'] || (values.native && values.platform === 'ios'),
        '--kept-shell needs --platform ios and --native, whose build it keeps',
      );
      const shard = values.shard && parseShard(values.shard);
      check(
        values.shard === undefined || shard,
        `--shard must be <index>/<count>, such as 1/2, with the index from 1 to the count; got ${values.shard}`,
      );
      await runNative({
        platform: values.platform,
        distDir: values.dist,
        appDir: values.app,
        explorer: !values.app || values.explorer || !!values.dist,
        prebuilt: values.prebuilt,
        nativeDir: values.native,
        keptDir: values['kept-shell'],
        artifactsDir,
        port: Number(values.port),
        keepRunning: values['keep-running'],
        shard: shard || undefined,
      });
      // A minute for anything still closing, then the run ends: something
      // left open once kept a passing run going until CI's limit failed it.
      exitWhenDone(0, 60_000);
    }
  } catch (error) {
    console.error(
      `\n✗ ${error instanceof CheckError ? error.message : (error as Error).stack}`,
    );
    process.exit(1);
  }
}
