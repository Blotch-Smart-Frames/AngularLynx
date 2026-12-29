import type {
  NowPlayingItem,
  NowPlayingPermission,
} from '@blotch/angular-lynx';
import { toBase64 } from './apple-music.js';
import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxNowPlaying` calls, named as the shells name their module. */
const MODULE = 'AngularLynxNowPlaying';

/**
 * Whether the fake phone lets the app read what's playing, as
 * `@blotch/angular-lynx`'s `NowPlayingPermission` names it.
 */
export type FakeNowPlayingPermission = NowPlayingPermission;

/**
 * What plays, for {@link setNowPlayingItem}: its title, and whatever else the
 * spec needs. Unless it says, its `id` is its title, and it's playing from the
 * start of 180 seconds in an app called Example Music. `duration` and
 * `position` can be `undefined`, as an app that doesn't say them leaves them.
 */
export type FakeNowPlayingItem = Partial<NowPlayingItem> & {
  readonly title: string;
  /**
   * What `artwork()`'s Blob holds: text, or bytes. Without it, it has no
   * artwork.
   */
  readonly artwork?: string | Uint8Array;
};

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type FakeNowPlayingModule = FakeWatches & {
  /** Whether the app may read what's playing. */
  access: FakeNowPlayingPermission;
  /** What plays, if anything. */
  item: FakeNowPlayingItem | undefined;
  permission(done: Done): void;
  requestPermission(done: Done): void;
  nowPlaying(done: Done): void;
  artwork(
    options: { readonly id: string; readonly maxDimension: number },
    done: Done,
  ): void;
};

const idOf = (item: FakeNowPlayingItem): string => item.id ?? item.title;

/**
 * What plays, as the shells send it.
 */
const toNative = (item: FakeNowPlayingItem): Record<string, unknown> => {
  const {
    artwork: _artwork,
    playing,
    position,
    app,
    ...track
  } = {
    duration: 180,
    playing: true,
    position: 0,
    app: { id: 'com.example.music', name: 'Example Music' },
    ...item,
    id: idOf(item),
  };
  return { track, playing, position, app };
};

/**
 * Gives the environment's background thread an `AngularLynxNowPlaying`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `permissions.nowPlaying` have. `LynxNowPlaying` reaches it through the
 * background thread, as it reaches the shells' modules, so specs see the
 * runtime's own behavior. The runtime reads only once the app may, so the
 * reads here don't check.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with nothing playing and nobody asked.
 */
export const installNowPlayingModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeNowPlayingModule = {
    ...fakeWatches(),
    access: 'undetermined',
    item: undefined,
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    nowPlaying(done) {
      done({
        permission: this.access,
        ...(this.item && toNative(this.item)),
      });
    },
    artwork({ id, maxDimension }, done) {
      const { item } = this;
      const content = item && idOf(item) === id ? item.artwork : undefined;
      done({
        permission: this.access,
        ...(content !== undefined && {
          base64: toBase64(content),
          width: maxDimension,
          height: maxDimension,
        }),
      });
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/** The part of the testing library's environment this reads. */
type TestingEnvironment = {
  readonly backgroundThread: {
    readonly globalThis: {
      readonly NativeModules?: Readonly<
        Record<string, FakeNowPlayingModule | undefined>
      >;
    };
  };
};

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (name: string): FakeNowPlayingModule => {
  const { lynxTestingEnv } = globalThis as unknown as {
    lynxTestingEnv?: TestingEnvironment;
  };
  const module =
    lynxTestingEnv?.backgroundThread.globalThis.NativeModules?.[MODULE];
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the app may read what's playing, as if the person had answered
 * iOS's prompt or changed Android's switch in Settings:
 * `LynxNowPlaying.permission`, and what its calls find. Each test starts
 * `undetermined`, where the person allows it once the app asks with
 * `requestPermission()`. `unsupported` is a host that can't read it: the calls
 * reject with `unavailable`.
 *
 * `LynxNowPlaying` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setNowPlayingPermission('denied');
 * await render(SongCard);
 *
 * expect(screen.getByText('Allow it in Settings')).toBeInTheDocument();
 * ```
 */
export const setNowPlayingPermission = (
  permission: FakeNowPlayingPermission,
): void => {
  fakeModule('setNowPlayingPermission').access = permission;
};

/**
 * Has an app on the phone play `item`, or nothing with `null`, for
 * `LynxNowPlaying.current()`, and tells its `changes`. Each test starts with
 * nothing playing. `LynxAppleMusic` has its own, `setNowPlaying()`.
 *
 * @example
 * ```ts
 * setNowPlayingPermission('granted');
 * setNowPlayingItem({
 *   title: 'Clair de Lune',
 *   artist: 'Debussy',
 *   app: { id: 'com.spotify.music', name: 'Spotify' },
 * });
 * await render(SongCard);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Clair de Lune')).toBeInTheDocument();
 * ```
 */
export const setNowPlayingItem = (item: FakeNowPlayingItem | null): void => {
  const module = fakeModule('setNowPlayingItem');
  module.item = item ?? undefined;
  tellWatches(MODULE, module);
};
