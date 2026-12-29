import type {
  PhotoAlbumKind,
  PhotoAlbumsPermission,
} from '@blotch/angular-lynx';
import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxPhotoAlbums` calls, named as the shell names its module. */
const MODULE = 'AngularLynxPhotoAlbums';

/**
 * Whether the fake phone lets the app read the photos, as
 * `@blotch/angular-lynx`'s `PhotoAlbumsPermission` names it.
 */
export type FakePhotoAlbumsPermission = PhotoAlbumsPermission;

/**
 * A photo in a {@link FakePhotoAlbum}: whatever the spec needs. Without an
 * `id`, it gets one, `photo-1` for the first in the first album and so on.
 * Two albums can have the same photo, by its `id`: give its details in one, and
 * only the `id` in the others.
 */
export type FakeAlbumPhoto = {
  readonly id?: string;
  readonly taken?: Date;
  /** Its width in pixels. 4032 by default, as an iPhone's camera takes. */
  readonly width?: number;
  /** Its height in pixels. 3024 by default. */
  readonly height?: number;
  readonly favorite?: boolean;
  readonly screenshot?: boolean;
  /**
   * What `load()`'s Blob holds: text, or bytes. Empty bytes have `load()`
   * reject with `failed`, as for a photo that couldn't be downloaded.
   * Defaults to the photo's id.
   */
  readonly content?: string | Uint8Array;
};

/**
 * An album for {@link setPhotoAlbums}: its title, and whatever else the spec
 * needs. Without an `id`, it gets one, `album-1` for the first and so on, and
 * without a `kind`, it's an `album` of the person's own.
 */
export type FakePhotoAlbum = {
  readonly id?: string;
  readonly title: string;
  readonly kind?: PhotoAlbumKind;
  readonly photos?: readonly FakeAlbumPhoto[];
};

type HeldPhoto = FakeAlbumPhoto & { readonly id: string };

type HeldAlbum = {
  readonly id: string;
  readonly title: string;
  readonly kind: PhotoAlbumKind;
  readonly photos: readonly HeldPhoto[];
};

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type FakePhotoAlbumsModule = FakeWatches & {
  /** Whether the app may read the photos. */
  access: FakePhotoAlbumsPermission;
  /** The person's albums, besides the whole library. */
  held: readonly HeldAlbum[];
  permission(done: Done): void;
  requestPermission(done: Done): void;
  changeSelection(done: Done): void;
  albums(done: Done): void;
  photos(
    options: {
      readonly album?: string;
      readonly limit: number;
      readonly skip: number;
    },
    done: Done,
  ): void;
  load(
    options: { readonly id: string; readonly maxDimension: number },
    done: Done,
  ): void;
};

/** The order the shell reads the albums in. */
const KINDS: readonly PhotoAlbumKind[] = [
  'recents',
  'favorites',
  'album',
  'shared',
];

/** The whole library's id. */
const RECENTS = 'recents';

/**
 * Answers `done` with the refusal a read finds, or returns true when the app
 * may read. The person allows an app that asks, as the fake's prompt does.
 */
const allowed = (module: FakePhotoAlbumsModule, done: Done): boolean => {
  if (module.access === 'undetermined') module.access = 'granted';
  if (module.access === 'granted' || module.access === 'limited') return true;
  done(
    module.access === 'denied'
      ? {
          error: 'permission-denied',
          message: "The person didn't allow the app to read their photos.",
        }
      : {
          error: 'unavailable',
          message:
            "The fake photo albums are set to 'unsupported', as in an app without permissions.photos, or without its android on Android.",
        },
  );
  return false;
};

/**
 * Makes the ids `<prefix>-1`, `<prefix>-2` and so on, skipping any in
 * `taken`.
 */
const idMaker = (
  prefix: string,
  taken: ReadonlySet<string | undefined>,
): (() => string) => {
  let count = 0;
  return () => {
    let id: string;
    do id = `${prefix}-${++count}`;
    while (taken.has(id));
    return id;
  };
};

/**
 * The albums the app may read. With limited access, iOS leaves out the
 * person's own and the shared ones.
 */
const readable = ({ access, held }: FakePhotoAlbumsModule) =>
  access === 'limited'
    ? held.filter(({ kind }) => kind === 'recents' || kind === 'favorites')
    : held;

/**
 * When a photo was taken, in milliseconds, or before any `Date` for one that
 * doesn't say.
 */
const takenAt = ({ taken }: HeldPhoto): number =>
  taken?.getTime() ?? Number.MIN_SAFE_INTEGER;

/**
 * The photos in `albums`, each once, newest first and those without a date
 * last, as iOS sorts them.
 */
const newestFirst = (albums: readonly HeldAlbum[]): HeldPhoto[] =>
  [
    ...new Map(
      albums.flatMap(({ photos }) => photos.map((photo) => [photo.id, photo])),
    ).values(),
  ].sort((a, b) => takenAt(b) - takenAt(a));

/**
 * The photos in the whole library: every album's but the shared ones', which
 * iOS keeps apart from it.
 */
const inLibrary = ({ held }: FakePhotoAlbumsModule): HeldPhoto[] =>
  newestFirst(held.filter(({ kind }) => kind !== 'shared'));

/**
 * A photo's size, which an iPhone's camera's is unless the spec says.
 */
const sizeOf = ({ width = 4032, height = 3024 }: HeldPhoto) => ({
  width,
  height,
});

const toBase64 = (content: string | Uint8Array): string => {
  const bytes =
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
};

/**
 * Gives the environment's background thread an `AngularLynxPhotoAlbums`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `permissions.photos` have. `LynxPhotoAlbums` reaches it through the
 * background thread, as it reaches the shell's module, so specs see the
 * runtime's own behavior. Its albums are an iPhone's, which has every kind.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with an empty library and nobody asked.
 */
export const installPhotoAlbumsModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakePhotoAlbumsModule = {
    ...fakeWatches(),
    access: 'undetermined',
    held: [],
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    // The person closes the phone's screen, with what the spec has set.
    changeSelection(done) {
      done({ permission: this.access });
    },
    albums(done) {
      if (!allowed(this, done)) return;
      const albums = readable(this);
      const library = albums.find(({ kind }) => kind === 'recents');
      done({
        permission: this.access,
        albums: [
          {
            id: library?.id ?? RECENTS,
            title: library?.title ?? 'Recents',
            kind: 'recents',
            count: inLibrary(this).length,
          },
          ...albums
            .filter((album) => album !== library)
            .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
            .map(({ id, title, kind, photos }) => ({
              id,
              title,
              kind,
              count: photos.length,
            })),
        ],
      });
    },
    photos({ album, limit, skip }, done) {
      if (!allowed(this, done)) return;
      const library = this.held.find(({ kind }) => kind === 'recents');
      const everything =
        album === undefined || album === (library?.id ?? RECENTS);
      done({
        permission: this.access,
        photos: (everything
          ? inLibrary(this)
          : newestFirst(readable(this).filter(({ id }) => id === album))
        )
          .slice(skip, skip + limit)
          .map((photo) => ({
            id: photo.id,
            taken: photo.taken?.getTime(),
            ...sizeOf(photo),
            favorite: photo.favorite ?? false,
            screenshot: photo.screenshot ?? false,
          })),
      });
    },
    load({ id, maxDimension }, done) {
      if (!allowed(this, done)) return;
      const photo = [...inLibrary(this), ...newestFirst(readable(this))].find(
        (held) => held.id === id,
      );
      if (!photo) {
        done({
          error: 'not-found',
          message: `The fake library has no photo ${id}.`,
        });
        return;
      }
      const { width, height } = sizeOf(photo);
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      done({
        permission: this.access,
        base64: toBase64(photo.content ?? id),
        // At least a pixel, as the shell draws a long, thin photo.
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (name: string): FakePhotoAlbumsModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakePhotoAlbumsModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the app may read the person's photos, as if they'd answered
 * the prompt or changed it in Settings: `LynxPhotoAlbums.permission`, and
 * what its calls find. Each test starts `undetermined`, where the person
 * allows an app that asks. `limited` leaves out their own albums and the
 * shared ones, as iOS does. `unsupported` is a host that can't read albums,
 * such as an app without `permissions.photos`: the reads reject with
 * `unavailable`, and `requestPermission()` and `changeSelection()` resolve
 * with `unsupported`.
 *
 * Set it again before `LynxPhotoAlbums.changeSelection()`, to what the
 * person changes it to.
 *
 * `LynxPhotoAlbums` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setPhotoAlbumsPermission('denied');
 * await render(Slideshow);
 *
 * expect(screen.getByText('Allow Photos in Settings')).toBeInTheDocument();
 * ```
 */
export const setPhotoAlbumsPermission = (
  permission: FakePhotoAlbumsPermission,
): void => {
  fakeModule('setPhotoAlbumsPermission').access = permission;
};

/**
 * Gives the person `albums`, in place of the ones they had, for
 * `LynxPhotoAlbums`. Each test starts with an empty library.
 *
 * The whole library comes first in `albums()` without being given, as
 * "Recents", whose id is `recents`, unless an album of kind `recents` has a
 * title and an id of its own. It has the photos of every album but the
 * shared ones, as on iOS, and a photo in no other album goes in one of kind
 * `recents`.
 *
 * @example
 * ```ts
 * setPhotoAlbums([
 *   { title: 'Holiday', photos: [{ taken: new Date(2026, 7, 1) }] },
 * ]);
 * await render(ChooseAlbum);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Holiday (1)')).toBeInTheDocument();
 * ```
 */
export const setPhotoAlbums = (albums: readonly FakePhotoAlbum[]): void => {
  const albumId = idMaker(
    'album',
    new Set([RECENTS, ...albums.map(({ id }) => id)]),
  );
  const photoId = idMaker(
    'photo',
    new Set(albums.flatMap(({ photos }) => photos?.map(({ id }) => id) ?? [])),
  );
  const records = new Map<string, HeldPhoto>();
  const held = albums.map(({ id, title, kind = 'album', photos = [] }) => ({
    id: id ?? (kind === 'recents' ? RECENTS : albumId()),
    title,
    kind,
    photoIds: photos.map((photo) => {
      const its = photo.id ?? photoId();
      // One record for a photo in several albums, as in the library.
      records.set(its, { ...records.get(its), ...photo, id: its });
      return its;
    }),
  }));
  const module = fakeModule('setPhotoAlbums');
  module.held = held.map(({ photoIds, ...album }) => ({
    ...album,
    photos: photoIds.map((id) => records.get(id)!),
  }));
  tellWatches(MODULE, module);
};
