import type {
  AppleMusicPermission,
  MusicTrack,
  PlayedTrack,
} from '@blotch/angular-lynx';
import { fakeWatches, type FakeWatches, tellWatches } from './data-watches.js';

/** What `LynxAppleMusic` calls, named as the shell names its module. */
const MODULE = 'AngularLynxAppleMusic';

/**
 * Whether the fake phone lets the app read the music, as
 * `@blotch/angular-lynx`'s `AppleMusicPermission` names it.
 */
export type FakeAppleMusicPermission = AppleMusicPermission;

/**
 * A song for {@link setNowPlaying}: its title, and whatever else the spec
 * needs. Its `id` is its title unless it has one, and it plays for 180
 * seconds unless it says.
 */
export type FakeMusicTrack = Partial<MusicTrack> & {
  readonly title: string;
  /**
   * What `artwork()`'s Blob holds: text, or bytes. A song without it has no
   * artwork.
   */
  readonly artwork?: string | Uint8Array;
};

/** A song for {@link setPlayedTracks}, with when the person played it. */
export type FakePlayedTrack = FakeMusicTrack &
  Pick<PlayedTrack, 'lastPlayed'> & {
    /** Once, unless it says. */
    readonly playCount?: number;
  };

/** How {@link setNowPlaying}'s song plays. */
export type NowPlayingOptions = {
  /** Whether it's playing, rather than paused. True by default. */
  readonly playing?: boolean;
  /** How far into the song it is, in seconds. 0 by default. */
  readonly position?: number;
};

type Done = (answer: Readonly<Record<string, unknown>>) => void;

type FakeAppleMusicModule = FakeWatches & {
  /** Whether the app may read the music. */
  access: FakeAppleMusicPermission;
  /** What the Music app plays, if anything. */
  now:
    | {
        readonly track: FakeMusicTrack;
        readonly playing: boolean;
        readonly position: number;
      }
    | undefined;
  /** The person's library, with when they played each song. */
  played: readonly FakePlayedTrack[];
  permission(done: Done): void;
  requestPermission(done: Done): void;
  nowPlaying(done: Done): void;
  recentlyPlayed(options: { readonly limit: number }, done: Done): void;
  artwork(
    options: { readonly id: string; readonly maxDimension: number },
    done: Done,
  ): void;
};

/**
 * Answers `done` with the refusal a read finds, or returns true when the app
 * may read. The person allows an app that asks, as the fake's prompt does.
 */
const allowed = (module: FakeAppleMusicModule, done: Done): boolean => {
  if (module.access === 'undetermined') module.access = 'granted';
  if (module.access === 'granted') return true;
  done(
    module.access === 'denied'
      ? {
          error: 'permission-denied',
          message: "The person didn't allow the app to read their music.",
        }
      : {
          error: 'unavailable',
          message:
            "The fake music is set to 'unsupported', as on Android or in an app without permissions.appleMusic.",
        },
  );
  return false;
};

const idOf = (track: FakeMusicTrack): string => track.id ?? track.title;

/**
 * A song as the shell sends it, without the artwork, which has a call of its
 * own.
 */
const toNative = ({
  artwork: _artwork,
  ...track
}: FakeMusicTrack): Record<string, unknown> => ({
  duration: 180,
  ...track,
  id: idOf(track),
});

export const toBase64 = (content: string | Uint8Array): string => {
  const bytes =
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
};

/**
 * Gives the environment's background thread an `AngularLynxAppleMusic`
 * module, as the iOS apps `ng build --platform ios` makes with
 * angular.json's `permissions.appleMusic` have. `LynxAppleMusic` reaches it
 * through the background thread, as it reaches the shell's module, so specs
 * see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts with nothing playing, nothing played and nobody asked.
 */
export const installAppleMusicModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const module: FakeAppleMusicModule = {
    ...fakeWatches(),
    access: 'undetermined',
    now: undefined,
    played: [],
    permission(done) {
      done({ permission: this.access });
    },
    requestPermission(done) {
      if (this.access === 'undetermined') this.access = 'granted';
      done({ permission: this.access });
    },
    nowPlaying(done) {
      if (!allowed(this, done)) return;
      done({
        permission: this.access,
        ...(this.now && { ...this.now, track: toNative(this.now.track) }),
      });
    },
    recentlyPlayed({ limit }, done) {
      if (!allowed(this, done)) return;
      done({
        permission: this.access,
        tracks: [...this.played]
          .sort((a, b) => b.lastPlayed.getTime() - a.lastPlayed.getTime())
          .slice(0, limit)
          .map((track) => ({
            playCount: 1,
            ...toNative(track),
            lastPlayed: track.lastPlayed.getTime(),
          })),
      });
    },
    artwork({ id, maxDimension }, done) {
      if (!allowed(this, done)) return;
      const content = [...(this.now ? [this.now.track] : []), ...this.played]
        .filter((track) => idOf(track) === id)
        .find(({ artwork }) => artwork !== undefined)?.artwork;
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

/**
 * The fake module, read through the environment rather than kept here:
 * under `ng test`, the setup file and the specs can load different copies of
 * this file.
 */
const fakeModule = (name: string): FakeAppleMusicModule => {
  const module = (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeAppleMusicModule | undefined;
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets whether the app may read the person's music, as if they'd answered
 * the prompt or changed it in Settings: `LynxAppleMusic.permission`, and what
 * its calls find. Each test starts `undetermined`, where the person allows an
 * app that asks. `unsupported` is a host that can't read it, such as Android:
 * the calls reject with `unavailable`.
 *
 * `LynxAppleMusic` reads it when it's created, and again when the app comes
 * back to the foreground, so set it before `render()`.
 *
 * @example
 * ```ts
 * setAppleMusicPermission('denied');
 * await render(SongCard);
 *
 * expect(screen.getByText('Allow Music in Settings')).toBeInTheDocument();
 * ```
 */
export const setAppleMusicPermission = (
  permission: FakeAppleMusicPermission,
): void => {
  fakeModule('setAppleMusicPermission').access = permission;
};

/**
 * Has the Music app play `track`, or nothing with `null`, for
 * `LynxAppleMusic.nowPlaying()`. Each test starts with nothing playing.
 *
 * @example
 * ```ts
 * setNowPlaying({ title: 'Clair de Lune', artist: 'Debussy' });
 * await render(SongCard);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Clair de Lune')).toBeInTheDocument();
 * ```
 */
export const setNowPlaying = (
  track: FakeMusicTrack | null,
  { playing = true, position = 0 }: NowPlayingOptions = {},
): void => {
  const module = fakeModule('setNowPlaying');
  module.now = track ? { track, playing, position } : undefined;
  tellWatches(MODULE, module);
};

/**
 * Fills the person's library with songs they played, in place of the ones
 * they had, for `LynxAppleMusic.recentlyPlayed()`, which reads them the
 * latest first. Each test starts with none.
 *
 * @example
 * ```ts
 * setPlayedTracks([
 *   { title: 'Moonlight Sonata', lastPlayed: new Date(2026, 11, 24) },
 * ]);
 * await render(History);
 * await waitForUpdate();
 *
 * expect(screen.getByText('Moonlight Sonata')).toBeInTheDocument();
 * ```
 */
export const setPlayedTracks = (tracks: readonly FakePlayedTrack[]): void => {
  fakeModule('setPlayedTracks').played = [...tracks];
};
