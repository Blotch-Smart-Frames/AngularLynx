import { Injectable, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  MusicArtwork,
  MusicArtworkOptions,
} from '../apple-music/apple-music';
import { jpegFromNative, jpegOptions } from '../personal-data/jpeg';
import {
  type DataAnswer,
  type DataFields,
  number,
  PersonalData,
  text,
} from '../personal-data/personal-data';

/**
 * The native module of the apps `ng build --platform` makes with angular.json's
 * `permissions.nowPlaying` (`AppleMusicModule.swift` and
 * `NowPlayingModule.kt` in `packages/native/templates`).
 */
const NOW_PLAYING_MODULE = 'AngularLynxNowPlaying';

/** The app something plays in. */
export type NowPlayingApp = {
  /**
   * What the phone knows it by: its bundle id on iOS, where it's always
   * `com.apple.Music`, and its package on Android, such as
   * `com.spotify.music`.
   */
  readonly id: string;
  /**
   * Its name as the person sees it. Missing for an Android app that doesn't
   * say it plays media for others, such as a browser.
   */
  readonly name?: string;
};

/** What's playing on the phone, as {@link LynxNowPlaying.current} reads it. */
export type NowPlayingItem = {
  /**
   * The phone's id for it, the same for as long as it's on, for
   * {@link LynxNowPlaying.artwork}. Not one to keep or look it up by.
   */
  readonly id: string;
  /** Its name. */
  readonly title: string;
  /** Who plays it. */
  readonly artist?: string;
  /** The album it's on. */
  readonly album?: string;
  /** How long it plays, in seconds. Missing for live radio, for one. */
  readonly duration?: number;
  /** Whether it's playing, rather than paused. */
  readonly playing: boolean;
  /**
   * How far into it the phone was, in seconds, as it was read. Missing when
   * the app doesn't say.
   */
  readonly position?: number;
  /** The app it plays in. */
  readonly app: NowPlayingApp;
};

/**
 * Whether the app may read what's playing:
 * - `granted`: it may.
 * - `denied`: the person refused, or came back from Android's Settings without
 *   allowing it.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read it: Lynx Explorer, the web preview, an
 *   app without angular.json's `permissions.nowPlaying` (on iOS,
 *   `permissions.appleMusic` is enough too), or an Android phone that lets no
 *   app read it (in a work profile from Android 11, or with little memory
 *   before it).
 */
export type NowPlayingPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxNowPlaying} call failed:
 * - `unavailable`: the host can't read what's playing, as for the
 *   `unsupported` {@link NowPlayingPermission}.
 * - `permission-denied`: the person hasn't allowed it, asked or not.
 * - `failed`: anything else. The message says why.
 */
export type NowPlayingErrorCode =
  | 'unavailable'
  | 'permission-denied'
  | 'failed';

/** The error {@link LynxNowPlaying}'s calls reject with. */
export class NowPlayingError extends Error {
  constructor(
    readonly code: NowPlayingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'NowPlayingError';
  }
}

const MESSAGES: Record<NowPlayingErrorCode, string> = {
  unavailable:
    "This host can't say what's playing. Only the apps `ng build --platform` makes with angular.json's `permissions.nowPlaying` can, or on iOS with `permissions.appleMusic`.",
  'permission-denied':
    "The person hasn't allowed the app to read what's playing. requestPermission() asks them.",
  failed: "What's playing couldn't be read.",
};

/**
 * What the shell read, or `null` when nothing's on.
 */
const itemFromNative = (answer: DataAnswer): NowPlayingItem | null => {
  const track = (answer['track'] ?? {}) as DataFields;
  const id = text(track['id']);
  if (id === undefined) return null;
  const app = (answer['app'] ?? {}) as DataFields;
  const artist = text(track['artist']);
  const album = text(track['album']);
  const duration = number(track['duration']);
  const position = answer['position'];
  const name = text(app['name']);
  return {
    id,
    title: text(track['title']) ?? '',
    ...(artist !== undefined && { artist }),
    ...(album !== undefined && { album }),
    // iOS has 0 for one it doesn't know.
    ...(duration > 0 && { duration }),
    playing: answer['playing'] === true,
    ...(typeof position === 'number' && { position }),
    app: {
      id: text(app['id']) ?? '',
      ...(name !== undefined && { name }),
    },
  };
};

/**
 * Says what's playing on the phone, on iOS and Android, with the person's
 * permission: to show the song on a display, say. It only reads: it can't
 * play, pause or skip.
 *
 * What it hears of differs. Android tells it about any app that plays, such as
 * YouTube Music or Spotify, and with several on it reads the one that's
 * playing. iOS tells an app about Apple's Music app and no other. Neither
 * includes what the app itself plays, which `LynxAudioPlayer` knows.
 *
 * It needs angular.json's `permissions.nowPlaying`, with the reason the person
 * sees (on iOS, `permissions.appleMusic` is enough too). iOS asks with a prompt. On Android it's the app's notification access,
 * a switch in Settings that {@link requestPermission} opens. That's the only
 * way Android has to say what plays. The app reads no notification: Android 12
 * and later give it none, and earlier ones none it has code for.
 *
 * Everywhere else its {@link permission} is `unsupported` and every call
 * rejects with `unavailable`. The testing library's `setNowPlayingItem()` and
 * `setNowPlayingPermission()` steer it in specs.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "nowPlaying": "Shows the song you are playing" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #nowPlaying = inject(LynxNowPlaying);
 *
 * // From a button: on Android this leaves the app for Settings.
 * async allow() {
 *   if ((await this.#nowPlaying.requestPermission()) === 'granted') {
 *     await this.refresh();
 *   }
 * }
 *
 * async refresh() {
 *   const item = await this.#nowPlaying.current();
 *   this.song.set(item ? `${item.title}, ${item.artist ?? 'unknown'}` : 'Nothing');
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxNowPlaying {
  readonly #data = new PersonalData<NowPlayingPermission, NowPlayingErrorCode>({
    module: NOW_PLAYING_MODULE,
    permissions: ['granted', 'denied', 'undetermined', 'unsupported'],
    messages: MESSAGES,
    error: (code, message) => new NowPlayingError(code, message),
  });
  /**
   * Whether the app may read what's playing, kept up to date each time the app
   * comes back to the foreground, since the person can change it in Settings
   * meanwhile. Reading it never asks.
   */
  readonly permission: Signal<NowPlayingPermission> = this.#data.permission;
  /**
   * Emits after something else starts, or it's paused or goes on, once for
   * several close together, so the app can read again. It doesn't say what
   * changed, and doesn't emit as the position moves on.
   *
   * Subscribing never asks for permission: it starts to emit once the app has
   * it. Neither phone keeps an app running in the background for this, so read
   * again as the app comes back too. It never errors, and completes when the
   * app is destroyed: subscribe with `takeUntilDestroyed()`.
   */
  readonly changes: Observable<void> = this.#data.changes;

  /**
   * Asks the person to let the app read what's playing, and resolves with the
   * {@link permission} after they answer. The other calls never ask, so call
   * this from a button, with the reason beside it.
   *
   * On iOS it shows a prompt, only once: after that it resolves with the
   * answer they gave, which only the app's page in Settings changes
   * (`LynxLinking`'s `openAppSettings()`). On Android it opens the app's
   * notification access in Settings each time it isn't allowed yet, and
   * resolves once the person comes back to the app.
   *
   * Resolves `unsupported` where the host can't read it at all, and `denied`
   * or `undetermined` without asking in a background refresh on Android, which
   * has no screen to open. Rejects with a {@link NowPlayingError}, `failed`, on
   * an Android phone whose Settings has no such screen.
   */
  requestPermission(): Promise<NowPlayingPermission> {
    return this.#data.request();
  }

  /**
   * Reads what's playing, or paused, or `null` when nothing is. With several
   * apps on, that's one that's playing before one that's paused, and the one
   * that played last of those.
   *
   * Never asks. Rejects with a {@link NowPlayingError}: `permission-denied`
   * when the person hasn't allowed it, also when they haven't been asked, and
   * `unavailable` where the host can't read it.
   */
  async current(): Promise<NowPlayingItem | null> {
    return itemFromNative(await this.#read('nowPlaying'));
  }

  /**
   * Gets the artwork of what's playing, by its {@link NowPlayingItem.id}, as a
   * JPEG no larger than `maxDimension`. Resolves with `null` when the app that
   * plays it gives none, or it isn't on any more.
   *
   * Never asks. Rejects with a {@link NowPlayingError}, as {@link current}
   * does, and with a `RangeError` for options out of range.
   */
  async artwork(
    id: string,
    options: MusicArtworkOptions = {},
  ): Promise<MusicArtwork | null> {
    const image = jpegOptions(options, 600);
    return jpegFromNative(await this.#read('artwork', { id, ...image }));
  }

  /**
   * Calls a method of the module only once the person has allowed it. iOS's
   * module asks by itself, for `LynxAppleMusic`, which here would be a prompt
   * on one phone and an error on the other.
   */
  async #read(method: string, ...args: unknown[]): Promise<DataAnswer> {
    const { permission } = await this.#data.read('permission');
    if (permission !== 'granted') {
      const code =
        permission === 'unsupported' ? 'unavailable' : 'permission-denied';
      throw new NowPlayingError(code, MESSAGES[code]);
    }
    return this.#data.read(method, ...args);
  }
}
