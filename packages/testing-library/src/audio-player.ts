import type {
  AudioPlayerErrorCode,
  AudioRemoteCommand,
} from '@blotch/angular-lynx';

/** What `LynxAudioPlayer` calls and hears, named as the shells name them. */
const MODULE = 'AngularLynxAudioPlayer';
const EVENT = 'angularLynxAudioPlayer';

/** How often the shells send a playing track's position, in milliseconds. */
const TICK = 250;

/** How long a track plays when neither the spec nor the track says, in seconds. */
const DEFAULT_DURATION = 60;

/** What the fake phone finds at a URL, which {@link setAudioFile} sets. */
export type FakeAudioFile = {
  /** How long it plays, in seconds. A minute when left out. */
  readonly duration?: number;
  /**
   * Why it won't load, as `LynxAudioPlayer`'s `load()` then rejects:
   * `network` for a file that can't be fetched, `unsupported-format` for one
   * the phone can't play, `failed` for anything else.
   */
  readonly error?: Exclude<AudioPlayerErrorCode, 'unavailable' | 'aborted'>;
};

/** The track the app has loaded, as {@link audioPlayback} reports it. */
export type FakeAudioPlaybackInfo = {
  readonly state: 'playing' | 'paused' | 'ended';
  /** How far in it is, in seconds, by the clock `vi.useFakeTimers()` moves. */
  readonly position: number;
  readonly duration: number;
  /** What the app passed to `load()`: what the lock screen shows. */
  readonly track: {
    readonly url: string;
    readonly title: string;
    readonly artist?: string;
    readonly album?: string;
    readonly artwork?: string;
  };
  /**
   * The commands the app takes itself, with `onRemoteCommand()`: `next` and
   * `previous` show on the lock screen only when they're here.
   */
  readonly remoteCommands: readonly AudioRemoteCommand[];
};

type Done = (answer: object) => void;

type Loaded = {
  readonly id: number;
  readonly track: FakeAudioPlaybackInfo['track'];
  readonly duration: number;
  /** Where it was at `since`, or where it is while it isn't playing. */
  position: number;
  /** When it last started playing, by the clock, or undefined while it isn't. */
  since: number | undefined;
  ended: boolean;
  /**
   * Why it stopped, after {@link failAudioPlayback}: as on a phone, it
   * won't play again, and sends no status, until a new load.
   */
  failure?: { readonly error: string; readonly message: string };
};

type FakeAudioPlayerModule = {
  files: Map<string, FakeAudioFile>;
  loaded: Loaded | undefined;
  taken: readonly AudioRemoteCommand[];
  seq: number;
  timer: ReturnType<typeof setInterval> | undefined;
  load(options: Record<string, unknown>, done: Done): void;
  play(done: Done): void;
  pause(done: Done): void;
  seek(options: { position?: number }, done: Done): void;
  stop(done: Done): void;
  setRemoteCommands(options: { commands?: unknown }, done: Done): void;
};

type Emitter = { emit(name: string, args: unknown[]): void };

type BackgroundGlobals = {
  NativeModules?: Record<string, unknown>;
  lynx?: { getJSModule(name: string): Emitter | undefined };
};

/** The part of `@lynx-js/testing-environment`'s environment this uses. */
type TestingEnvironment = {
  readonly backgroundThread: { readonly globalThis: BackgroundGlobals };
  switchToBackgroundThread(): void;
  switchToMainThread(): void;
};

const environment = (): TestingEnvironment | undefined =>
  (globalThis as any).lynxTestingEnv;

const installed = (): FakeAudioPlayerModule | undefined =>
  environment()?.backgroundThread.globalThis.NativeModules?.[MODULE] as
    | FakeAudioPlayerModule
    | undefined;

/**
 * Sends one of the shells' global events from the background thread, where
 * they arrive, and comes back to the main thread, where specs run.
 */
const emit = (payload: object): void => {
  const env = environment()!;
  env.switchToBackgroundThread();
  try {
    env.backgroundThread.globalThis
      .lynx!.getJSModule('GlobalEventEmitter')!
      .emit(EVENT, [payload]);
  } finally {
    env.switchToMainThread();
  }
};

const positionOf = (loaded: Loaded): number =>
  Math.min(
    loaded.duration,
    loaded.position +
      (loaded.since === undefined ? 0 : (Date.now() - loaded.since) / 1000),
  );

const stateOf = (loaded: Loaded): FakeAudioPlaybackInfo['state'] =>
  loaded.ended ? 'ended' : loaded.since === undefined ? 'paused' : 'playing';

/**
 * The loaded track's status, counted as the shells count each one.
 */
const statusOf = (module: FakeAudioPlayerModule, loaded: Loaded) => {
  module.seq++;
  return {
    track: loaded.id,
    seq: module.seq,
    state: stateOf(loaded),
    position: positionOf(loaded),
    duration: loaded.duration,
  };
};

/**
 * Sends the loaded track's status, as the shells do when it changes.
 */
const sendStatus = (module: FakeAudioPlayerModule, loaded: Loaded): void => {
  if (loaded.failure) return;
  emit({ type: 'status', ...statusOf(module, loaded) });
};

/**
 * Gives the environment's background thread an `AngularLynxAudioPlayer`
 * module, as every app `ng build --platform` makes has. A track loads at
 * once, a minute long unless the track or {@link setAudioFile} says, and
 * plays by the clock: its position moves with `vi.useFakeTimers()`, and the
 * module sends it four times a second, as the shells do, until it ends.
 * `LynxAudioPlayer` reaches it through the background thread, as it reaches
 * the shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's globals:
 * when it's created, and on the reset after each test, so each test starts
 * afresh. Only `NativeModules.AngularLynxAudioPlayer` is added.
 */
export const installAudioPlayerModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const stopTimer = () => {
    clearInterval(module.timer);
    module.timer = undefined;
  };
  /**
   * Holds the track where it is, ended or paused.
   */
  const hold = (loaded: Loaded) => {
    loaded.position = positionOf(loaded);
    loaded.since = undefined;
    stopTimer();
  };
  const tick = () => {
    const loaded = module.loaded;
    // A later test's environment has a module of its own.
    if (installed() !== module || !loaded || loaded.since === undefined) {
      stopTimer();
      return;
    }
    if (positionOf(loaded) >= loaded.duration) {
      hold(loaded);
      loaded.ended = true;
    }
    sendStatus(module, loaded);
  };
  const answer = (done: Done) => {
    const loaded = module.loaded;
    done(loaded && !loaded.failure ? { status: statusOf(module, loaded) } : {});
  };
  const module: FakeAudioPlayerModule = {
    files: new Map(),
    loaded: undefined,
    taken: [],
    seq: 0,
    timer: undefined,
    load: (options, done) => {
      stopTimer();
      module.loaded = undefined;
      const url = String(options['url']);
      const file = module.files.get(url) ?? {};
      if (file.error !== undefined) {
        done({
          error: file.error,
          message: `The fake phone can't load ${url}.`,
        });
        return;
      }
      const text = (name: string) =>
        typeof options[name] === 'string'
          ? (options[name] as string)
          : undefined;
      module.loaded = {
        id: Number(options['track']),
        track: {
          url,
          // The runtime sends a title with every track.
          title: String(options['title']),
          ...(text('artist') !== undefined && { artist: text('artist') }),
          ...(text('album') !== undefined && { album: text('album') }),
          ...(text('artwork') !== undefined && { artwork: text('artwork') }),
        },
        duration:
          file.duration ??
          (typeof options['duration'] === 'number'
            ? options['duration']
            : DEFAULT_DURATION),
        position: 0,
        since: undefined,
        ended: false,
      };
      answer(done);
    },
    play: (done) => {
      const loaded = module.loaded;
      if (!loaded) {
        done({ error: 'failed', message: 'Nothing is loaded to play.' });
        return;
      }
      if (loaded.failure) {
        done(loaded.failure);
        return;
      }
      if (loaded.since === undefined) {
        if (loaded.ended) {
          loaded.ended = false;
          loaded.position = 0;
        }
        loaded.since = Date.now();
        module.timer = setInterval(tick, TICK);
      }
      answer(done);
    },
    pause: (done) => {
      if (module.loaded && !module.loaded.ended) hold(module.loaded);
      answer(done);
    },
    seek: ({ position = 0 }, done) => {
      const loaded = module.loaded;
      if (loaded) {
        loaded.position = Math.max(0, Math.min(position, loaded.duration));
        loaded.ended = false;
        if (loaded.since !== undefined) loaded.since = Date.now();
      }
      answer(done);
    },
    stop: (done) => {
      stopTimer();
      module.loaded = undefined;
      done({});
    },
    setRemoteCommands: ({ commands }, done) => {
      module.taken = Array.isArray(commands)
        ? (commands as AudioRemoteCommand[])
        : [];
      done({});
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

const fakeModule = (caller: string): FakeAudioPlayerModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const module = installed();
  if (!module) {
    throw new Error(
      `${caller}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Sets what the fake phone finds at `url` from now on: how long it plays,
 * or why it won't load.
 *
 * @example
 * ```ts
 * setAudioFile('https://example.com/episode-1.mp3', { duration: 1800 });
 * setAudioFile('https://example.com/gone.mp3', { error: 'network' });
 * ```
 */
export const setAudioFile = (url: string, file: FakeAudioFile): void => {
  fakeModule('setAudioFile').files.set(url, file);
};

/**
 * The track the app has loaded, or undefined while none is, such as before
 * `load()` and after `stop()`.
 */
export const audioPlayback = (): FakeAudioPlaybackInfo | undefined => {
  const module = fakeModule('audioPlayback');
  const loaded = module.loaded;
  if (!loaded) return undefined;
  return {
    state: stateOf(loaded),
    position: positionOf(loaded),
    duration: loaded.duration,
    track: loaded.track,
    remoteCommands: module.taken,
  };
};

/**
 * Presses one of the buttons outside the app (the lock screen's, Control
 * Center's, the media notification's, headphones'), as the shells hear it: a
 * command the app takes with `onRemoteCommand()` goes to its handler, and
 * `play`, `pause` and `seek` act on the player otherwise. `position` is
 * where the lock screen's slider was moved to, for `seek`.
 *
 * @throws Error - For `next` or `previous` while the app doesn't take them,
 *   since the lock screen doesn't show them then, and for any command with
 *   nothing loaded.
 */
export const pressRemoteCommand = (
  command: AudioRemoteCommand,
  position?: number,
): void => {
  const module = fakeModule('pressRemoteCommand');
  const loaded = module.loaded;
  if (!loaded) {
    throw new Error(
      `pressRemoteCommand('${command}') needs a loaded track: the lock screen shows nothing without one.`,
    );
  }
  if (module.taken.includes(command)) {
    emit({
      type: 'remote',
      command,
      position: position ?? positionOf(loaded),
    });
    return;
  }
  const ignore = () => {};
  if (command === 'play') module.play(ignore);
  else if (command === 'pause') module.pause(ignore);
  else if (command === 'seek') module.seek({ position: position ?? 0 }, ignore);
  else {
    throw new Error(
      `The lock screen has no ${command} button: the app doesn't take it with onRemoteCommand('${command}').`,
    );
  }
  // The shells send what the button did, as for any change they didn't
  // answer a call with.
  sendStatus(module, loaded);
};

/**
 * Pauses the loaded track as the system does for a phone call, or another
 * app taking the audio: the app's player turns `paused`. Does nothing while
 * none plays.
 */
export const interruptAudioPlayback = (): void => {
  const module = fakeModule('interruptAudioPlayback');
  const loaded = module.loaded;
  if (!loaded || loaded.since === undefined) return;
  module.pause(() => {});
  sendStatus(module, loaded);
};

/**
 * Stops the loaded track with an error, as the shells do when the network
 * drops mid-stream: the app's player turns `error`, and its `error()` holds
 * an `AudioPlayerError` with `code` and `message`. Until a new `load()`, its
 * `play()` rejects with the same error, as a phone's does. Does nothing while
 * none is loaded.
 */
export const failAudioPlayback = (
  code: Exclude<AudioPlayerErrorCode, 'unavailable' | 'aborted'> = 'network',
  message = 'The connection dropped.',
): void => {
  const module = fakeModule('failAudioPlayback');
  const loaded = module.loaded;
  if (!loaded) return;
  module.pause(() => {});
  loaded.failure = { error: code, message };
  emit({ type: 'error', track: loaded.id, error: code, message });
};
