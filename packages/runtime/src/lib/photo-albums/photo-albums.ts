import {
  effect,
  inject,
  Injectable,
  type Signal,
  signal,
  untracked,
} from '@angular/core';
import { LynxAppState } from '../app-state/app-state';
import { callOnBackground } from '../background-call';
import { base64ToBytes } from '../network/base64';
import { installBlob } from '../network/index';
import { pageWindow } from '../share/share';

/**
 * The native module of the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.photos` (`PhotoAlbumsModule.swift` in
 * `packages/native/templates`).
 */
const PHOTO_ALBUMS_MODULE = 'AngularLynxPhotoAlbums';

/**
 * What an album is:
 * - `recents`: every photo in the library, which Photos calls "Recents" or
 *   "Library".
 * - `favorites`: the ones the person marked as a favorite.
 * - `album`: one the person or an app made.
 * - `shared`: an iCloud shared album, whose photos other people may have
 *   added. They aren't in the whole library.
 */
export type PhotoAlbumKind = 'recents' | 'favorites' | 'album' | 'shared';

const KINDS: ReadonlySet<unknown> = new Set<PhotoAlbumKind>([
  'recents',
  'favorites',
  'album',
  'shared',
]);

/** An album in the person's Photos app. */
export type PhotoAlbum = {
  /** The phone's id for the album, for {@link GetPhotosOptions.album}. */
  readonly id: string;
  /** Its name, in the phone's language for the ones Photos makes. */
  readonly title: string;
  /** What it is. */
  readonly kind: PhotoAlbumKind;
  /** How many photos it has, without its videos. */
  readonly count: number;
};

/** A photo, as {@link LynxPhotoAlbums.photos} lists it, without its image. */
export type AlbumPhoto = {
  /** The phone's id for the photo, for {@link LynxPhotoAlbums.load}. */
  readonly id: string;
  /** When it was taken, for a photo that says. */
  readonly taken?: Date;
  /** Its full width in pixels, as Photos shows it: upright. */
  readonly width: number;
  /** Its full height in pixels. */
  readonly height: number;
  /** Whether the person marked it as a favorite. */
  readonly favorite: boolean;
  /**
   * Whether it's a screenshot, which a photo frame or a slideshow may want
   * to leave out.
   */
  readonly screenshot: boolean;
};

/** What {@link LynxPhotoAlbums.photos} reads. */
export type GetPhotosOptions = {
  /**
   * The {@link PhotoAlbum.id} to read. The whole library by default. An
   * album that's gone, as the person deleted it, has no photos.
   */
  readonly album?: string;
  /** The most photos to read, 100 by default: a library can have many thousands. */
  readonly limit?: number;
  /** How many of the newest to skip, to read the next ones. None by default. */
  readonly skip?: number;
};

/** What {@link LynxPhotoAlbums.load} makes. */
export type LoadPhotoOptions = {
  /**
   * The longest side of the image, in pixels, 2048 by default. A smaller
   * photo keeps its size. Ask for what you show: the image travels to
   * Angular through the background thread.
   */
  readonly maxDimension?: number;
  /** The JPEG's quality, from 0 to 1. Defaults to 0.85. */
  readonly quality?: number;
};

/** A photo's image, as {@link LynxPhotoAlbums.load} resolves with it. */
export type LoadedPhoto = {
  /** The image, a JPEG, whichever format the photo is kept in. */
  readonly blob: Blob;
  /** The image's width in pixels. */
  readonly width: number;
  /** The image's height in pixels. */
  readonly height: number;
};

/**
 * Whether the app may read the person's photos:
 * - `granted`: it may read them all.
 * - `limited`: the person chose which photos it may read. The library then
 *   has only those, and iOS leaves out the person's own albums.
 * - `denied`: the person refused, or the phone doesn't let them choose
 *   (parental controls). Only Settings can change it now.
 * - `undetermined`: they haven't been asked.
 * - `unsupported`: the host can't read albums: Android, Lynx Explorer, the
 *   web preview, or an iOS app without angular.json's `permissions.photos`.
 */
export type PhotoAlbumsPermission =
  | 'granted'
  | 'limited'
  | 'denied'
  | 'undetermined'
  | 'unsupported';

/**
 * Why a {@link LynxPhotoAlbums} call failed:
 * - `unavailable`: the host can't read albums, as for the `unsupported`
 *   {@link PhotoAlbumsPermission}.
 * - `permission-denied`: the person refused.
 * - `not-found`: the photo to load is gone, or the person stopped sharing it
 *   with the app.
 * - `failed`: anything else, such as a photo that's only in iCloud while the
 *   phone is offline. The message says why.
 */
export type PhotoAlbumsErrorCode =
  | 'unavailable'
  | 'permission-denied'
  | 'not-found'
  | 'failed';

/** The error {@link LynxPhotoAlbums}'s calls reject with. */
export class PhotoAlbumsError extends Error {
  constructor(
    readonly code: PhotoAlbumsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PhotoAlbumsError';
  }
}

/** What the native module answers with. */
type Answer = {
  readonly permission?: string;
  readonly albums?: unknown;
  readonly photos?: unknown;
  readonly base64?: string;
  readonly width?: number;
  readonly height?: number;
  readonly error?: string;
  readonly message?: string;
};

/** A value with fields to check, as the native module sends each item. */
type Fields = Readonly<Record<string, unknown>>;

const PERMISSIONS: ReadonlySet<unknown> = new Set<PhotoAlbumsPermission>([
  'granted',
  'limited',
  'denied',
  'undetermined',
  'unsupported',
]);

const CODES: ReadonlySet<unknown> = new Set<PhotoAlbumsErrorCode>([
  'unavailable',
  'permission-denied',
  'not-found',
  'failed',
]);

const MESSAGES: Record<PhotoAlbumsErrorCode, string> = {
  unavailable:
    "This host can't read photo albums. Only the iOS apps `ng build --platform ios` makes with angular.json's `permissions.photos` can.",
  'permission-denied': "The person didn't allow the app their photos.",
  'not-found': "The photo isn't in the library anymore.",
  failed: "The photos couldn't be read.",
};

/** What {@link callModule} resolves with where the host has no module. */
const NO_MODULE = Symbol('no photo albums module');

/**
 * A permission the module answered with, or `denied` for one it made up.
 */
const toPermission = (value: unknown): PhotoAlbumsPermission =>
  PERMISSIONS.has(value) ? (value as PhotoAlbumsPermission) : 'denied';

/**
 * A text field, or undefined for one that's missing or empty.
 */
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * A number field, or 0 for one that's missing.
 */
const number = (value: unknown): number =>
  typeof value === 'number' ? value : 0;

/**
 * The items of an answer's array that `from` can read, without the others.
 */
const readAll = <T>(
  items: unknown,
  from: (item: Fields) => T | undefined,
): readonly T[] =>
  Array.isArray(items)
    ? (items as Fields[]).map(from).filter((item) => item !== undefined)
    : [];

/**
 * An album the shell read, or undefined for one without an id.
 */
const albumFromNative = (album: Fields): PhotoAlbum | undefined => {
  const id = text(album['id']);
  if (id === undefined) return undefined;
  const kind = album['kind'];
  return {
    id,
    title: text(album['title']) ?? '',
    kind: KINDS.has(kind) ? (kind as PhotoAlbumKind) : 'album',
    count: number(album['count']),
  };
};

/**
 * A photo the shell read, with when it was taken in milliseconds, or
 * undefined for one without an id.
 */
const photoFromNative = (photo: Fields): AlbumPhoto | undefined => {
  const id = text(photo['id']);
  if (id === undefined) return undefined;
  const taken = photo['taken'];
  return {
    id,
    ...(typeof taken === 'number' && { taken: new Date(taken) }),
    width: number(photo['width']),
    height: number(photo['height']),
    favorite: photo['favorite'] === true,
    screenshot: photo['screenshot'] === true,
  };
};

/**
 * Throws a `RangeError` for an option that isn't a whole number from `least`
 * up, which the phone would crash on or read as something else.
 */
const checkWhole = (name: string, value: number, least: number): void => {
  if (!Number.isInteger(value) || value < least) {
    throw new RangeError(
      `${name} has to be a whole number from ${least}, not ${value}.`,
    );
  }
};

/**
 * Calls the shell's module, and resolves with {@link NO_MODULE} when there's
 * none (Android, Lynx Explorer, or an app built without
 * `permissions.photos`), which each method answers in its own way. Rejects
 * with a {@link PhotoAlbumsError} for an answer with an error.
 */
const callModule = async (
  method: string,
  args: readonly unknown[] = [],
): Promise<Answer | typeof NO_MODULE> => {
  let answer: Answer | undefined;
  try {
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      PHOTO_ALBUMS_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    return NO_MODULE;
  }
  if (answer?.error !== undefined) {
    const code = (
      CODES.has(answer.error) ? answer.error : 'failed'
    ) as PhotoAlbumsErrorCode;
    throw new PhotoAlbumsError(code, answer.message ?? MESSAGES[code]);
  }
  return answer ?? {};
};

/**
 * Reads the albums and the photos in the person's Photos app, on iOS, with
 * their permission: to show an album as a slideshow, or to keep a photo
 * frame up to date with the newest ones.
 *
 * {@link albums} reads the albums, to let them choose which the app uses,
 * {@link photos} lists what's in one, newest first, and {@link load} gets
 * one photo's image. Each asks for permission by itself the first time. It
 * only reads, and only photos: videos are left out, and so is where a photo
 * was taken.
 *
 * To have the person pick one photo, use `LynxImagePicker` instead, which
 * needs no permission and works on Android too. `LynxPhotoLibrary` saves one.
 *
 * It needs angular.json's `permissions.photos`, with the reason iOS shows as
 * it asks. Everywhere else its {@link permission} is `unsupported` and every
 * call rejects with `unavailable`. That includes Android, since Google Play
 * allows its photo permission only to apps whose main use is photos. The
 * testing library's `setPhotoAlbums()` and `setPhotoAlbumsPermission()` steer
 * it in specs.
 *
 * iOS doesn't tell an app that isn't running about a new photo. Read again
 * when the app comes back to the foreground (`LynxAppState.active()`).
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "permissions": { "photos": "Shows the album you choose" }
 * ```
 *
 * ```typescript
 * // Injected in a field: a method has no injection context.
 * readonly #albums = inject(LynxPhotoAlbums);
 *
 * async showNewest(album: PhotoAlbum) {
 *   const [newest] = await this.#albums.photos({ album: album.id, limit: 1 });
 *   if (!newest) return;
 *   const { blob } = await this.#albums.load(newest.id, { maxDimension: 1024 });
 *   URL.revokeObjectURL(this.src()); // Frees the one before.
 *   this.src.set(URL.createObjectURL(blob));
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxPhotoAlbums {
  readonly #permission = signal<PhotoAlbumsPermission>('undetermined');
  /**
   * Whether the app may read the person's photos, kept up to date each time
   * the app comes back to the foreground, since the person can change it in
   * Settings meanwhile. Reading it never asks.
   */
  readonly permission: Signal<PhotoAlbumsPermission> =
    this.#permission.asReadonly();

  /**
   * How many calls have asked the person, so a read of the permission that
   * started before one doesn't overwrite its answer.
   */
  #asked = 0;

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      if (appState.active()) untracked(() => void this.#refreshPermission());
    });
  }

  async #refreshPermission(): Promise<void> {
    const asked = this.#asked;
    let permission: PhotoAlbumsPermission = 'unsupported';
    if (!pageWindow()) {
      try {
        const answer = await callModule('permission');
        if (answer !== NO_MODULE) permission = toPermission(answer.permission);
      } catch {
        // A module that can't say has nothing to read with either.
      }
    }
    if (asked === this.#asked) this.#permission.set(permission);
  }

  /**
   * Calls the module for a method that may ask the person, and keeps the
   * permission it answers with, which asking may have just settled. Resolves
   * with {@link NO_MODULE} where the host has no module.
   */
  async #ask(
    method: string,
    args?: readonly unknown[],
  ): Promise<Answer | typeof NO_MODULE> {
    // Asking starts now: a read of the permission from before it can't
    // overwrite the answer.
    this.#asked++;
    let answer: Answer | typeof NO_MODULE;
    try {
      answer = pageWindow() ? NO_MODULE : await callModule(method, args);
    } catch (error) {
      await this.#refreshPermission();
      throw error;
    }
    this.#asked++;
    this.#permission.set(
      answer === NO_MODULE ? 'unsupported' : toPermission(answer.permission),
    );
    return answer;
  }

  /**
   * As {@link #ask}, for a method that needs the module.
   */
  async #read(method: string, args?: readonly unknown[]): Promise<Answer> {
    const answer = await this.#ask(method, args);
    if (answer === NO_MODULE) {
      throw new PhotoAlbumsError('unavailable', MESSAGES.unavailable);
    }
    return answer;
  }

  /**
   * Asks the person to let the app read their photos, if they haven't been
   * asked, and resolves with the {@link permission} after they answer. iOS
   * asks only once: after that it resolves with the answer they gave.
   *
   * The other calls ask by themselves. Call this first to ask at a moment of
   * the app's choosing, such as after a screen that says what the app does
   * with the photos. Resolves `unsupported` where the host can't read them
   * at all.
   */
  async requestPermission(): Promise<PhotoAlbumsPermission> {
    await this.#ask('requestPermission');
    return this.#permission();
  }

  /**
   * Reads the person's albums: the whole library first, then their
   * favorites, their own albums and the iCloud ones shared with them. Asks
   * for permission first if the person hasn't been asked.
   *
   * With `limited` access iOS leaves out their own albums and the shared
   * ones, so there's only the library, with the photos they chose, and the
   * favorites among them.
   *
   * Rejects with a {@link PhotoAlbumsError}: `permission-denied` when the
   * person refused, and `unavailable` where the host can't read albums.
   */
  async albums(): Promise<readonly PhotoAlbum[]> {
    const answer = await this.#read('albums');
    return readAll(answer.albums, albumFromNative);
  }

  /**
   * Lists the photos in an album, or in the whole library, newest first,
   * without their images, which {@link load} gets. Asks for permission first
   * if the person hasn't been asked.
   *
   * Rejects with a {@link PhotoAlbumsError}, as {@link albums} does, and with
   * a `RangeError` for a `limit` or a `skip` that isn't a whole number.
   */
  async photos(options: GetPhotosOptions = {}): Promise<readonly AlbumPhoto[]> {
    const { album, limit = 100, skip = 0 } = options;
    checkWhole('limit', limit, 1);
    checkWhole('skip', skip, 0);
    const answer = await this.#read('photos', [
      { limit, skip, ...(album !== undefined && { album }) },
    ]);
    return readAll(answer.photos, photoFromNative);
  }

  /**
   * Gets a photo's image, upright and with the person's edits, as a JPEG no
   * larger than `maxDimension`. One that's only in iCloud is downloaded
   * first, which can take a while. The JPEG doesn't say where or when the
   * photo was taken.
   *
   * Rejects with a {@link PhotoAlbumsError}: `not-found` for a photo that's
   * gone, and `failed` for one that can't be read or downloaded, besides
   * what {@link albums} rejects with. Rejects with a `RangeError` for options
   * out of range.
   */
  async load(id: string, options: LoadPhotoOptions = {}): Promise<LoadedPhoto> {
    const { maxDimension = 2048, quality = 0.85 } = options;
    checkWhole('maxDimension', maxDimension, 1);
    if (!(quality >= 0 && quality <= 1)) {
      throw new RangeError(`quality has to be from 0 to 1, not ${quality}.`);
    }
    const answer = await this.#read('load', [{ id, maxDimension, quality }]);
    if (text(answer.base64) === undefined) {
      throw new PhotoAlbumsError('failed', MESSAGES.failed);
    }
    // Not every app's main thread has a Blob (network/enable.ts), and an app
    // that loads photos needn't name it, so this brings it. It's only installed
    // where it's missing.
    installBlob(globalThis as unknown as Record<string, unknown>);
    return {
      blob: new Blob([base64ToBytes(answer.base64 as string)], {
        type: 'image/jpeg',
      }),
      width: number(answer.width),
      height: number(answer.height),
    };
  }
}
