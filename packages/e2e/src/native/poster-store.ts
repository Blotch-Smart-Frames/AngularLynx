import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

/**
 * Where PosterBoard, the iOS process that draws the Lock Screen's and
 * StandBy's posters, keeps them in a simulator's data folder. Inside it, a
 * folder per store version holds `Extensions/<poster extension>/
 * configurations/<UUID>/`, one folder per poster in use.
 */
const POSTER_STORE = 'Library/Application Support/PRBPosterExtensionDataStore';

/** The role iOS gives StandBy's posters ("ambient" is StandBy's name in iOS). */
const STANDBY_ROLE = 'PRPosterRoleAmbient';

/** The file in a configuration's folder that names its role. */
const ROLE_FILE = 'com.apple.posterkit.role.identifier';

/**
 * The file in a configuration's folder that names the descriptor (the face,
 * such as the Clock's `analog` or `solar`) it was made from.
 */
const DESCRIPTOR_FILE = 'com.apple.posterkit.provider.descriptor.identifier';

/**
 * The folders in `dir`, or none when `dir` doesn't exist, as in a simulator
 * that has never booted.
 */
const folders = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(dir, entry.name))
    : [];

/**
 * The StandBy posters in a simulator's PosterBoard store that don't name the
 * descriptor they were made from, as paths from the store. PosterBoard
 * crashes on every start while it has one (see {@link repairPosterStore}).
 *
 * @param dataDir The simulator's data folder,
 *   `~/Library/Developer/CoreSimulator/Devices/<UDID>/data`.
 */
export const brokenStandByPosters = (dataDir: string): string[] => {
  const store = path.join(dataDir, POSTER_STORE);
  const broken: string[] = [];
  for (const version of folders(store)) {
    for (const extension of folders(path.join(version, 'Extensions'))) {
      for (const poster of folders(path.join(extension, 'configurations'))) {
        const roleFile = path.join(poster, ROLE_FILE);
        if (
          existsSync(roleFile) &&
          readFileSync(roleFile, 'utf8').trim() === STANDBY_ROLE &&
          !existsSync(path.join(poster, DESCRIPTOR_FILE))
        ) {
          broken.push(path.relative(store, poster));
        }
      }
    }
  }
  return broken;
};

/**
 * Removes a shut-down simulator's PosterBoard store when StandBy's posters in
 * it are broken, so PosterBoard builds a new one on the next boot. Returns
 * the broken posters it found, as {@link brokenStandByPosters} names them.
 *
 * A Mac showed "PosterBoard quit unexpectedly" 31 times from 2026-12-09 to
 * 2026-12-12, a few times on every boot of the E2E simulator. On
 * 2026-11-28 the Clock poster's descriptors folder had been emptied and never
 * filled again, which left StandBy's five Clock posters naming no
 * descriptor. PosterBoard's start-up check for bad StandBy posters then
 * failed an assertion on the first of them ("descriptors must have
 * descriptorIdentifiers") and crashed, every time something started it.
 * Why the folder was emptied is unknown: the simulator's own log only went
 * back to 2026-12-05. A boot after removing the store rebuilt it, with the
 * descriptors, and PosterBoard ran without crashing.
 *
 * It only happens locally, since a CI runner makes a new simulator for each
 * job, while a local run reuses the same one for weeks. The store's layout is
 * private to iOS: if a later iOS changes it, this finds nothing to remove and
 * the boot goes on as before.
 */
export const repairPosterStore = (dataDir: string): string[] => {
  const broken = brokenStandByPosters(dataDir);
  if (broken.length > 0) {
    rmSync(path.join(dataDir, POSTER_STORE), { recursive: true, force: true });
  }
  return broken;
};
