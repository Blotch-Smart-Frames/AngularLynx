import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { brokenStandByPosters, repairPosterStore } from './poster-store.ts';

const STORE = 'Library/Application Support/PRBPosterExtensionDataStore';
const CLOCK = 'com.apple.ClockPoster.ClockPosterExtension';

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'poster-store-'));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

/**
 * Writes a poster's folder the way PosterBoard lays it out, in store version
 * 61 (iOS 27.0's), with the descriptor file only when `descriptor` is given.
 */
const poster = (
  extension: string,
  uuid: string,
  role: string,
  descriptor?: string,
) => {
  const folder = path.join(
    dataDir,
    STORE,
    '61/Extensions',
    extension,
    'configurations',
    uuid,
  );
  mkdirSync(path.join(folder, 'versions/0'), { recursive: true });
  // PosterBoard writes the identifiers without a trailing newline.
  writeFileSync(path.join(folder, 'com.apple.posterkit.role.identifier'), role);
  if (descriptor !== undefined) {
    writeFileSync(
      path.join(folder, 'com.apple.posterkit.provider.descriptor.identifier'),
      descriptor,
    );
  }
};

describe('brokenStandByPosters', () => {
  it('finds the StandBy posters that name no descriptor', () => {
    // What the E2E simulator's store held on 2026-12-13.
    poster(CLOCK, 'D28DE2F1', 'PRPosterRoleAmbient');
    poster(CLOCK, 'C84F6149', 'PRPosterRoleAmbient');
    poster(
      'com.apple.PhotosUIPrivate.PhotosAmbientPosterProvider',
      'C533CEA5',
      'PRPosterRoleAmbient',
      'featured',
    );
    expect(brokenStandByPosters(dataDir).sort()).toEqual([
      `61/Extensions/${CLOCK}/configurations/C84F6149`,
      `61/Extensions/${CLOCK}/configurations/D28DE2F1`,
    ]);
  });

  it('finds nothing in a store whose StandBy posters all name a descriptor', () => {
    poster(CLOCK, '5EA9C59E', 'PRPosterRoleAmbient', 'analog');
    poster(CLOCK, '043D3729', 'PRPosterRoleAmbient', 'solar');
    // A Lock Screen poster isn't checked: PosterBoard's start-up check that
    // crashed reads only StandBy's.
    poster('com.apple.MercuryPoster', '460D8B51', 'PRPosterRoleLockScreen');
    expect(brokenStandByPosters(dataDir)).toEqual([]);
  });

  it('finds nothing in a simulator that has never booted', () => {
    expect(brokenStandByPosters(dataDir)).toEqual([]);
  });
});

describe('repairPosterStore', () => {
  it('removes the store when a StandBy poster names no descriptor', () => {
    poster(CLOCK, 'D28DE2F1', 'PRPosterRoleAmbient');
    poster(CLOCK, '5EA9C59E', 'PRPosterRoleAmbient', 'analog');
    expect(repairPosterStore(dataDir)).toEqual([
      `61/Extensions/${CLOCK}/configurations/D28DE2F1`,
    ]);
    expect(existsSync(path.join(dataDir, STORE))).toBe(false);
    // Only the store: the rest of the simulator's data stays.
    expect(existsSync(path.join(dataDir, 'Library'))).toBe(true);
  });

  it('leaves a sound store alone', () => {
    poster(CLOCK, '5EA9C59E', 'PRPosterRoleAmbient', 'analog');
    expect(repairPosterStore(dataDir)).toEqual([]);
    expect(existsSync(path.join(dataDir, STORE))).toBe(true);
  });
});
