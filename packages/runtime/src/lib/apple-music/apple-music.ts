import { Injectable, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import { base64ToBytes } from '../network/base64';
import { installBlob } from '../network/index';
import {
  checkWhole,
  type DataFields,
  number,
  PersonalData,
  readAll,
  text,
} from '../personal-data/personal-data';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.appleMusic` (`AppleMusicModule.swift` in
 * `packages/native/templates`).
 */
const APPLE_MUSIC_MODULE = 'AngularLynxAppleMusic';

/** A song in the person's Music app. */
export type MusicTrack = {
  /** The phone's id for the song, for {@link LynxAppleMusic.artwork}. */
  readonly id: string;
  /** Its name. */
  readonly title: string;
  /** Who plays it. */
  readonly artist?: string;
  /** The album it's on. */
  readonly album?: string;
  /** How long it plays, in seconds. */
  readonly duration: number;
  /**
   * Its id in Apple Music's catalog, for a song that's there, to look up
   * what the phone doesn't have.
   */
  readonly storeId?: string;
};

/** What the Music app is playing, as {@link LynxAppleMusic.nowPlaying} reads it. */
export type NowPlaying = {
  /** The song. */
  readonly track: MusicTrack;
  /** Whether it's playing, rather than paused. */
  readonly playing: boolean;
  /** How far into the song it was, in seconds, as it was read. */
  readonly position: number;
};

/** A song the person has played. */
export type PlayedTrack = MusicTrack & {
  /** When they last played it. */
  readonly lastPlayed: Date;
  /** How many times they played it. */
  readonly playCount: number;
};

/** What {@link LynxAppleMusic.recentlyPlayed} reads. */
export type RecentlyPlayedOptions = {
  /** The most songs to read. 25 by default. */
  readonly limit?: number;
};

/** What {@link LynxAppleMusic.artwork} makes. */
export type MusicArtworkOptions = {
  /** The longest side of the image, in pixels. 600 by default. */
  readonly maxDimension?: number;
  /** The JPEG's quality, from 0 to 1. Defaults to 0.85. */
  readonly quality?: number;
};

/** A song's artwork, as {@link LynxAppleMusic.artwork} resolves with it. */
export type MusicArtwork = {
  /** The image, a JPEG. */
  readonly blob: Blob;
  /** The image's width in pixels. */
  readonly width: number;
  /** The image's height in pixels. */
  readonly height: number;
};

/**
 * Whether the app may read the person's music:
 * - `granted`: it may.
 * - `denied`: the person refused, or the phone doesn't let them choose
 *   (parental controls). Only Settings can change it now.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read it: Android, Lynx Explorer, the web
 *   preview, or an iOS app without angular.json's `permissions.appleMusic`.
 */
export type AppleMusicPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxAppleMusic} call failed:
 * - `unavailable`: the host can't read the music, as for the `unsupported`
 *   {@link AppleMusicPermission}.
 * - `permission-denied`: the person refused.
 * - `failed`: anything else. The message says why.
 */
export type AppleMusicErrorCode =
  | 'unavailable'
  | 'permission-denied'
  | 'failed';

/** The error {@link LynxAppleMusic}'s calls reject with. */
export class AppleMusicError extends Error {
  constructor(
    readonly code: AppleMusicErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AppleMusicError';
  }
}

const MESSAGES: Record<AppleMusicErrorCode, string> = {
  unavailable:
    "This host can't read the Music app. Only the iOS apps `ng build --platform ios` makes with angular.json's `permissions.appleMusic` can.",
  'permission-denied': "The person didn't allow the app their music.",
  failed: "The music couldn't be read.",
};

/**
 * A song the shell read, or undefined for one without an id.
 */
const trackFromNative = (track: DataFields): MusicTrack | undefined => {
  const id = text(track['id']);
  if (id === undefined) return undefined;
  const artist = text(track['artist']);
  const album = text(track['album']);
  const storeId = text(track['storeId']);
  return {
    id,
    title: text(track['title']) ?? '',
    ...(artist !== undefined && { artist }),
    ...(album !== undefined && { album }),
    duration: number(track['duration']),
    ...(storeId !== undefined && { storeId }),
  };
};

/**
 * A song the person played, with when in milliseconds, or undefined for one
 * that doesn't say.
 */
const playedFromNative = (played: DataFields): PlayedTrack | undefined => {
  const track = trackFromNative(played);
  const lastPlayed = played['lastPlayed'];
  if (!track || typeof lastPlayed !== 'number') return undefined;
  return {
    ...track,
    lastPlayed: new Date(lastPlayed),
    playCount: number(played['playCount']),
  };
};

/**
 * Reads what the person is playing in Apple's Music app, and what they
 * played last, on iOS, with their permission: to show the song on a display,
 * say. It only reads: it can't play, pause or skip.
 *
 * It sees the Music app alone. iOS doesn't tell an app what others play,
 * such as Spotify, whose own web API does. To play the app's own audio, use
 * `LynxAudioPlayer`.
 *
 * It needs angular.json's `permissions.appleMusic`, with the reason iOS shows
 * as it asks, and no Apple Music subscription or developer token. Everywhere
 * else its {@link permission} is `unsupported` and every call rejects with
 * `unavailable`: Android has no Music app of the system's own. The testing
 * library's `setNowPlaying()`, `setPlayedTracks()` and
 * `setAppleMusicPermission()` steer it in specs.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "appleMusic": "Shows the song you are playing" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #music = inject(LynxAppleMusic);
 *
 * async refresh() {
 *   const now = await this.#music.nowPlaying();
 *   this.song.set(now ? `${now.track.title}, ${now.track.artist}` : 'Nothing');
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxAppleMusic {
  readonly #data = new PersonalData<AppleMusicPermission, AppleMusicErrorCode>({
    module: APPLE_MUSIC_MODULE,
    permissions: ['granted', 'denied', 'undetermined', 'unsupported'],
    messages: MESSAGES,
    error: (code, message) => new AppleMusicError(code, message),
  });
  /**
   * Whether the app may read the person's music, kept up to date each time
   * the app comes back to the foreground, since the person can change it in
   * Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<AppleMusicPermission> = this.#data.permission;
  /**
   * Emits after another song starts, or one is paused or goes on, once for several close
   * together, so the app can read again. It doesn't say what changed.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. iOS doesn't run the app in the background for this, so read again as
   * the app comes back too. It never errors, and completes when the app is
   * destroyed: subscribe with `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = this.#data.changes;

  /**
   * Asks the person to let the app read their music, if they haven't been
   * asked, and resolves with the {@link permission} after they answer. iOS
   * asks only once: after that it resolves with the answer they gave.
   *
   * The other calls ask by themselves. Call this first to ask at a moment of
   * the app's choosing. Resolves `unsupported` where the host can't read the
   * music at all.
   */
  requestPermission(): Promise<AppleMusicPermission> {
    return this.#data.request();
  }

  /**
   * Reads what the Music app is playing, or has paused, or `null` when it's
   * neither. Asks for permission first if the person hasn't been asked.
   *
   * Rejects with an {@link AppleMusicError}: `permission-denied` when the
   * person refused, and `unavailable` where the host can't read the music.
   */
  async nowPlaying(): Promise<NowPlaying | null> {
    const answer = await this.#data.read('nowPlaying');
    const track = trackFromNative((answer['track'] ?? {}) as DataFields);
    if (!track) return null;
    return {
      track,
      playing: answer['playing'] === true,
      position: number(answer['position']),
    };
  }

  /**
   * Reads the songs the person played last, the latest first, of the ones in
   * their library: iOS keeps no date for a song they streamed without adding
   * it. Asks for permission first if the person hasn't been asked.
   *
   * Rejects with an {@link AppleMusicError}, as {@link nowPlaying} does, and
   * with a `RangeError` for a `limit` that isn't a whole number.
   */
  async recentlyPlayed(
    options: RecentlyPlayedOptions = {},
  ): Promise<readonly PlayedTrack[]> {
    const { limit = 25 } = options;
    checkWhole('limit', limit, 1);
    const answer = await this.#data.read('recentlyPlayed', { limit });
    return readAll(answer['tracks'], playedFromNative);
  }

  /**
   * Gets a song's artwork as a JPEG no larger than `maxDimension`: of the one
   * that's playing, or of one in the person's library. Resolves with `null`
   * for a song the phone has none for, which can be one they stream without
   * having it in their library.
   *
   * Rejects with an {@link AppleMusicError}, as {@link nowPlaying} does, and
   * with a `RangeError` for options out of range.
   */
  async artwork(
    id: string,
    options: MusicArtworkOptions = {},
  ): Promise<MusicArtwork | null> {
    const { maxDimension = 600, quality = 0.85 } = options;
    checkWhole('maxDimension', maxDimension, 1);
    if (!(quality >= 0 && quality <= 1)) {
      throw new RangeError(`quality has to be from 0 to 1, not ${quality}.`);
    }
    const answer = await this.#data.read('artwork', {
      id,
      maxDimension,
      quality,
    });
    const base64 = text(answer['base64']);
    if (base64 === undefined) return null;
    // Not every app's main thread has a Blob (network/enable.ts), and an app
    // that shows artwork needn't name it, so this brings it. It's only installed
    // where it's missing.
    installBlob(globalThis as unknown as Record<string, unknown>);
    return {
      blob: new Blob([base64ToBytes(base64)], { type: 'image/jpeg' }),
      width: number(answer['width']),
      height: number(answer['height']),
    };
  }
}
