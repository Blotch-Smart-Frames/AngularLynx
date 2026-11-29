import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { run, runAllowFailure } from '../process.ts';

/**
 * A copy of the E2E simulator taken after its first boot, which CI keeps in
 * its Actions cache so later iOS jobs boot a device that has done its first
 * boot's work already.
 *
 * A new device's first boot starves GitHub's 3-core macOS runner for 7 to 15
 * minutes: it sets up its data container, downloads its MobileAssets (about
 * 1.3 of the 1.9 GB a booted device holds are Siri voices and other assets
 * the simulator fetches on that boot) and indexes its photo library. The
 * shell's xcodebuild, which runs beside it, took 8 minutes on a shard whose
 * boot hadn't finished and 1 on one whose had. A device that has booted once
 * boots again in seconds.
 *
 * Bump this when what a captured device holds changes in a way the cache key
 * can't see (it hashes this file, library-photo.ts and the library photo), so
 * jobs stop restoring devices captured the old way.
 */
export const WARM_SIMULATOR_VERSION = 1;

/** Where CoreSimulator keeps the default device set's devices. */
const DEVICES_DIR = path.join(
  homedir(),
  'Library/Developer/CoreSimulator/Devices',
);

/** What a captured device comes with, written next to its folder. */
type Manifest = {
  readonly version: number;
  readonly udid: string;
  /** The library photo photo.yaml picks is in its library already. */
  readonly libraryPhoto: boolean;
};

const manifestFile = (dir: string) => path.join(dir, 'warm-simulator.json');

const readManifest = (dir: string): Manifest | undefined => {
  try {
    const manifest = JSON.parse(
      readFileSync(manifestFile(dir), 'utf8'),
    ) as Manifest;
    return manifest.version === WARM_SIMULATOR_VERSION ? manifest : undefined;
  } catch {
    // No cache entry restored, so no copy.
    return undefined;
  }
};

const listsDevice = async (udid: string, logFile: string) => {
  const { output } = await run('xcrun', ['simctl', 'list', 'devices', '-j'], {
    cwd: process.cwd(),
    logFile,
    echo: false,
  });
  return output.includes(udid);
};

/**
 * Puts the device `dir` holds back in the default device set, under its own
 * UDID, and returns what it comes with, or undefined when there's no usable
 * copy (the cache missed). Layer 6 then finds it by its name, as it finds a
 * device it created itself.
 *
 * The folder is renamed into place rather than copied, which is instant on
 * the same volume. CoreSimulatorService reads the device set when it starts
 * and doesn't notice a folder that appears later (tried on macOS 27: a device
 * folder copied in under a new UDID stayed unlisted). A runner's service
 * may already be up, so when the device isn't listed this restarts it; launchd
 * starts it again for the next simctl command, and no simulator is booted
 * yet to lose.
 */
export const restoreWarmSimulator = async (
  dir: string,
  logFile: string,
): Promise<Manifest | undefined> => {
  const manifest = readManifest(dir);
  if (!manifest || !existsSync(path.join(dir, manifest.udid))) {
    console.log('No warm simulator to restore; booting a new one.');
    return undefined;
  }
  const target = path.join(DEVICES_DIR, manifest.udid);
  mkdirSync(DEVICES_DIR, { recursive: true });
  rmSync(target, { recursive: true, force: true });
  renameSync(path.join(dir, manifest.udid), target);
  if (!(await listsDevice(manifest.udid, logFile))) {
    await runAllowFailure(
      'killall',
      ['-9', 'com.apple.CoreSimulator.CoreSimulatorService'],
      { cwd: process.cwd(), logFile, echo: false },
    );
  }
  if (!(await listsDevice(manifest.udid, logFile))) {
    console.warn(
      `CoreSimulator didn't list the restored simulator ${manifest.udid}; booting a new one.`,
    );
    rmSync(target, { recursive: true, force: true });
    return undefined;
  }
  console.log(`Restored the warm simulator ${manifest.udid}.`);
  return manifest;
};

/**
 * Copies the shut-down device `udid` into `dir`, for CI to save to its cache.
 * `cp -c` clones the files on macOS's file system, so the copy takes no time
 * or space until the device, booted again for this job's flows, changes them.
 */
export const captureWarmSimulator = async (
  udid: string,
  dir: string,
  logFile: string,
) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await run('cp', ['-c', '-R', path.join(DEVICES_DIR, udid), dir], {
    cwd: process.cwd(),
    logFile,
    echo: false,
  });
  const manifest: Manifest = {
    version: WARM_SIMULATOR_VERSION,
    udid,
    libraryPhoto: true,
  };
  writeFileSync(manifestFile(dir), JSON.stringify(manifest));
  console.log(`Captured the warm simulator ${udid} in ${dir}.`);
};
