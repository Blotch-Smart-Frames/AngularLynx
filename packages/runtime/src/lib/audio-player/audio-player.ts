import {
  DestroyRef,
  ErrorHandler,
  inject,
  Injectable,
  type Injector,
  type Signal,
  signal,
} from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { callOnBackground } from '../background-call';
import { completeSubscribers } from '../complete-subscribers';
import { LynxNativeModule } from '../native-module/native-module';
import { webPlayerHost } from './web-player';

/**
 * The native module every app `ng build --platform` makes has
 * (`AudioPlayerModule.swift` and `AudioPlayerModule.kt` in
 * `packages/native/templates`). Playing needs no permission, so unlike most
 * modules it isn't behind an angular.json option: `backgroundAudio` only
 * lets it play on once the app leaves the screen.
 */
const AUDIO_PLAYER_MODULE = 'AngularLynxAudioPlayer';

/**
 * The global event those apps send for what playback does on its own: its
 * state and position changing (`status`), failing (`error`), and a button
 * outside the app the app takes itself (`remote`). A status and an error
 * carry the `track` id `load` was given, and a status a `seq` that only
 * grows, so the runtime keeps the newest when an answer and an event cross.
 */
const AUDIO_PLAYER_EVENT = 'angularLynxAudioPlayer';

/** A track {@link LynxAudioPlayer.load} plays, and what the phone shows of it. */
export type AudioTrack = {
  /**
   * Where the audio is: an `https:` URL, a file the app bundles (importing an
   * `.mp3` gives its URL, such as `/static/media/rain.mp3`), or a `file://`
   * URL, such as a `LynxAudioRecorder` clip's `uri`. Any format the platform
   * plays: MP3, AAC (`.m4a`), WAV, and HLS streams (`.m3u8`) on both phones.
   */
  readonly url: string;
  /**
   * The name the lock screen, Control Center and Android's media
   * notification show.
   */
  readonly title: string;
  /** Who made it, shown under the title. */
  readonly artist?: string;
  /** The album, or the podcast or book it's from. */
  readonly album?: string;
  /**
   * An image's URL (`https:`, or a file the app bundles), shown beside the
   * title. Square images look best.
   */
  readonly artwork?: string;
  /**
   * How long it plays, in seconds, which {@link LynxAudioPlayer.duration}
   * reports until the file says. Leave it out to wait for the file.
   */
  readonly duration?: number;
};

/**
 * Where playback is:
 * - `idle`: nothing is loaded, before the first {@link LynxAudioPlayer.load}
 *   and after {@link LynxAudioPlayer.stop}.
 * - `loading`: fetching the track, after `load()` and whenever playback
 *   waits for more of it.
 * - `playing`: making sound.
 * - `paused`: by {@link LynxAudioPlayer.pause}, by the system (a phone call,
 *   another app taking the audio, headphones unplugged), or ready to play
 *   once `load()` resolves. Without angular.json's `backgroundAudio`, also
 *   when the app leaves the screen.
 * - `ended`: played to the end. {@link LynxAudioPlayer.play} starts it over.
 * - `error`: it couldn't load or play on: {@link LynxAudioPlayer.error} says
 *   why.
 */
export type AudioPlayerState =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error';

/**
 * Why a track didn't load or play:
 * - `unavailable`: the host can't play, such as Lynx Explorer.
 * - `network`: the file couldn't be fetched.
 * - `unsupported-format`: the platform can't play what it fetched.
 * - `aborted`: a newer {@link LynxAudioPlayer.load} or
 *   {@link LynxAudioPlayer.stop} replaced the track before it was ready.
 * - `failed`: anything else; the message has the platform's reason.
 */
export type AudioPlayerErrorCode =
  | 'unavailable'
  | 'network'
  | 'unsupported-format'
  | 'aborted'
  | 'failed';

/** The error {@link LynxAudioPlayer} rejects with and reports. */
export class AudioPlayerError extends Error {
  constructor(
    readonly code: AudioPlayerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AudioPlayerError';
  }
}

const DEFAULT_MESSAGES: Record<AudioPlayerErrorCode, string> = {
  unavailable:
    "This host can't play audio. The apps `ng build --platform` makes and the web preview can.",
  network: "The track couldn't be fetched.",
  'unsupported-format': "The track's format can't be played here.",
  aborted: 'A newer load() or stop() replaced the track before it was ready.',
  failed: "The track couldn't be played.",
};

/**
 * The codes the shells send. One a newer shell sends that this runtime
 * doesn't know reads as `failed`, so an app's `switch` on the code stays
 * complete.
 */
const CODES: ReadonlySet<string> = new Set<AudioPlayerErrorCode>([
  'unavailable',
  'network',
  'unsupported-format',
  'aborted',
  'failed',
]);

/** Builds the error for a code the host sent, with its message if any. */
export const toPlayerError = (
  code: unknown,
  message?: string,
): AudioPlayerError => {
  const known = (
    CODES.has(code as string) ? code : 'failed'
  ) as AudioPlayerErrorCode;
  return new AudioPlayerError(known, message || DEFAULT_MESSAGES[known]);
};

const aborted = (): AudioPlayerError =>
  new AudioPlayerError('aborted', DEFAULT_MESSAGES.aborted);

/**
 * The buttons outside the app: the lock screen's, Control Center's and
 * Android's media notification's, and those on headphones, a watch or a car.
 * `seek` is the lock screen's slider.
 */
export type AudioRemoteCommand =
  | 'play'
  | 'pause'
  | 'next'
  | 'previous'
  | 'seek';

/**
 * What {@link LynxAudioPlayer.remoteCommands} emits for each command: the
 * position the person moved the slider to, in seconds, for `seek`, and
 * nothing for the buttons.
 */
export type AudioRemoteCommandEvents = {
  readonly play: void;
  readonly pause: void;
  readonly next: void;
  readonly previous: void;
  readonly seek: number;
};

/**
 * What {@link LynxAudioPlayer.onRemoteCommand} calls for each command.
 *
 * @deprecated Subscribe to {@link LynxAudioPlayer.remoteCommands} instead.
 */
export type AudioRemoteCommandHandlers = {
  readonly play: () => void;
  readonly pause: () => void;
  readonly next: () => void;
  readonly previous: () => void;
  /** Called with the position the person moved the slider to, in seconds. */
  readonly seek: (position: number) => void;
};

/**
 * What {@link LynxAudioPlayer.onRemoteCommand} takes besides its handler.
 *
 * @deprecated Subscribe to {@link LynxAudioPlayer.remoteCommands} instead,
 * which needs no injector: end the subscription with `takeUntilDestroyed()`.
 */
export type AudioRemoteCommandOptions = {
  /**
   * The injector whose destruction removes the handler, for a call outside
   * an injection context. Inside one, such as a constructor, the handler
   * goes with the component or service by itself.
   */
  readonly injector?: Injector;
};

const REMOTE_COMMANDS: readonly AudioRemoteCommand[] = [
  'play',
  'pause',
  'next',
  'previous',
  'seek',
];

/** What the host reports of playback: a state, and seconds. */
export type PlaybackStatus = {
  readonly state: 'loading' | 'playing' | 'paused' | 'ended';
  readonly position: number;
  readonly duration: number;
};

/** What a loaded track hears from the host as it plays. */
export type PlaybackSink = {
  status(status: PlaybackStatus): void;
  /** It stopped with an error after its load() resolved. */
  failed(error: AudioPlayerError): void;
};

/**
 * Where tracks play: the shells' module, or the browser in the web preview.
 * Each call rejects with an {@link AudioPlayerError}. A host plays one track
 * at a time, the one its latest `load` was given, and its sink hears only
 * about that one, until a `stop`.
 */
export type PlayerHost = {
  /** Resolves once the track is ready to play, paused at its start. */
  load(id: number, track: AudioTrack, sink: PlaybackSink): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(position: number): Promise<void>;
  /** Lets go of the track, and takes it off the lock screen. */
  stop(): Promise<void>;
  /**
   * The commands the app takes itself: the host sends those to the
   * listener rather than acting on them, and shows `next` and `previous`
   * only while they're taken.
   */
  remoteCommands(commands: readonly AudioRemoteCommand[]): Promise<void>;
};

/** Who hears the commands the app takes, which each host is made with. */
export type RemoteListener = (
  command: AudioRemoteCommand,
  position: number,
) => void;

const STATES: ReadonlySet<string> = new Set<PlaybackStatus['state']>([
  'loading',
  'playing',
  'paused',
  'ended',
]);

/**
 * A number of seconds the host sent, or 0 for anything else.
 */
const seconds = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

/** What the shells' module answers with: its result, or `{ error, message }`. */
type Answer = {
  readonly status?: NativeStatus;
  readonly error?: string;
  readonly message?: string;
};

type NativeStatus = {
  readonly track?: number;
  readonly seq?: number;
  readonly state?: string;
  readonly position?: number;
  readonly duration?: number;
};

type NativeEvent =
  | ({ readonly type: 'status' } & NativeStatus)
  | {
      readonly type: 'error';
      readonly track?: number;
      readonly error?: string;
      readonly message?: string;
    }
  | {
      readonly type: 'remote';
      readonly command?: string;
      readonly position?: number;
    };

type GlobalEventEmitter = {
  addListener(name: string, listener: (event: NativeEvent) => void): unknown;
};

/**
 * Calls the shells' module, which answers through a callback on the
 * background thread, where `NativeModules` lives (callNativeModuleAsync in
 * background-call.ts keeps the callback there).
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      AUDIO_PLAYER_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    throw new AudioPlayerError('unavailable', DEFAULT_MESSAGES.unavailable);
  }
  if (answer?.error !== undefined) {
    throw toPlayerError(answer.error, answer.message);
  }
  return answer ?? {};
};

/**
 * The shells' module, with the track its statuses are for. A status for a
 * track the runtime has let go of, or one older than a status already
 * passed on, is dropped.
 */
const nativeHost = (
  emitter: GlobalEventEmitter | undefined,
  remote: RemoteListener,
): PlayerHost => {
  let current: { id: number; sink: PlaybackSink } | undefined;
  /** The newest status passed on, by the module's count. */
  let seq = 0;

  const pass = (status: NativeStatus | undefined): void => {
    if (!status || !current || status.track !== current.id) return;
    if (!STATES.has(status.state as string)) return;
    // A status without a count is passed on: there's nothing to order it by.
    const count = Number(status.seq);
    if (Number.isFinite(count)) {
      if (count <= seq) return;
      seq = count;
    }
    current.sink.status({
      state: status.state as PlaybackStatus['state'],
      position: seconds(status.position),
      duration: seconds(status.duration),
    });
  };

  // Listening first means a status that comes while load() waits for its
  // answer still reaches the track.
  void Promise.resolve()
    .then(() =>
      emitter?.addListener(AUDIO_PLAYER_EVENT, (event) => {
        if (event?.type === 'remote') {
          const command = event.command as AudioRemoteCommand;
          if (REMOTE_COMMANDS.includes(command)) {
            remote(command, seconds(event.position));
          }
        } else if (event?.type === 'status') {
          pass(event);
        } else if (
          event?.type === 'error' &&
          current &&
          event.track === current.id
        ) {
          current.sink.failed(toPlayerError(event.error, event.message));
        }
      }),
    )
    .catch(() => {
      // Without a background thread there are no global events to hear.
    });

  const call = async (method: string, args: readonly unknown[] = []) =>
    pass((await callModule(method, args)).status);

  return {
    load: async (id, track, sink) => {
      current = { id, sink };
      await call('load', [{ ...track, track: id }]);
    },
    play: () => call('play'),
    pause: () => call('pause'),
    seek: (position) => call('seek', [{ position }]),
    stop: async () => {
      current = undefined;
      await callModule('stop', []);
    },
    remoteCommands: async (commands) => {
      await callModule('setRemoteCommands', [{ commands: [...commands] }]);
    },
  };
};

/**
 * The DestroyRef of whatever is being constructed, or null outside an
 * injection context. Angular has no public check for one, and `inject()`
 * throws outside it.
 */
const currentDestroyRef = (): DestroyRef | null => {
  try {
    return inject(DestroyRef);
  } catch {
    return null;
  }
};

/**
 * Ignores a rejection nobody waits for, such as a pause() the host refused.
 */
const ignore = (): void => {};

/**
 * Plays audio, such as a podcast, music, an audiobook or a meditation, and
 * shows it on the lock screen, in Control Center and in Android's media
 * notification, whose buttons (and headphones', a watch's and a car's)
 * control it: {@link load} a track, then {@link play} it. {@link state},
 * {@link position} and {@link duration} follow it as it plays.
 *
 * - **iOS:** `AVPlayer`, in an `AVAudioSession` of the `playback` category,
 *   so it plays with the silent switch on, with `MPNowPlayingInfoCenter` and
 *   `MPRemoteCommandCenter`.
 * - **Android:** Media3's `ExoPlayer` with a `MediaSession`, which takes
 *   audio focus and pauses when headphones are unplugged.
 * - **The web preview:** an `<audio>` element of the page, with
 *   `navigator.mediaSession`.
 * - **Elsewhere** (Lynx Explorer): {@link load} rejects with `unavailable`.
 *
 * Every app plays while it's on the screen, and pauses when it leaves.
 * angular.json's `backgroundAudio` lets it play on in the background and
 * with the phone locked: iOS's `audio` background mode, and on Android a
 * media playback foreground service, whose notification holds the controls.
 * App Review rejects an app with the `audio` mode that doesn't play audio
 * in the background (guideline 2.5.4), and Google Play asks what the
 * service is for, so turn it on only for an app that's listened to with the
 * screen off. The testing library's `audioPlayback()` and
 * `pressRemoteCommand()` drive a spec's player.
 *
 * @usageNotes
 * ```jsonc
 * // angular.json, in the build target's options
 * "backgroundAudio": true
 * ```
 *
 * ```typescript
 * import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
 *
 * // Injected in a field: a method has no injection context.
 * readonly player = inject(LynxAudioPlayer);
 *
 * constructor() {
 *   // next and previous show on the lock screen only while taken.
 *   this.player
 *     .remoteCommands('next')
 *     .pipe(takeUntilDestroyed())
 *     .subscribe(() => this.playEpisode(this.index() + 1));
 * }
 *
 * async playEpisode(index: number) {
 *   const episode = this.episodes[index];
 *   await this.player.load({
 *     url: episode.audioUrl,
 *     title: episode.title,
 *     artist: 'The Angular Show',
 *     artwork: episode.imageUrl,
 *   });
 *   await this.player.play();
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxAudioPlayer {
  readonly #host: PlayerHost;
  readonly #errorHandler = inject(ErrorHandler);

  readonly #state = signal<AudioPlayerState>('idle');
  /** Where playback is. */
  readonly state: Signal<AudioPlayerState> = this.#state.asReadonly();

  readonly #position = signal(0);
  /**
   * How far into the track playback is, in seconds, about four times a
   * second while it plays (once a second while the app is in the
   * background).
   */
  readonly position: Signal<number> = this.#position.asReadonly();

  readonly #duration = signal(0);
  /**
   * How long the track is, in seconds: the track's `duration` until the file
   * says, and 0 while neither does, such as for a live stream.
   */
  readonly duration: Signal<number> = this.#duration.asReadonly();

  readonly #track = signal<AudioTrack | undefined>(undefined);
  /** The track {@link load} was last given, until {@link stop}. */
  readonly track: Signal<AudioTrack | undefined> = this.#track.asReadonly();

  readonly #error = signal<AudioPlayerError | undefined>(undefined);
  /** Why the track couldn't load or play on, while {@link state} is `error`. */
  readonly error: Signal<AudioPlayerError | undefined> =
    this.#error.asReadonly();

  /** The latest load's id: what a newer load or a stop moves past. */
  #loads = 0;

  /** Each command's handlers, newest last: the newest one takes it. */
  readonly #handlers = new Map<
    AudioRemoteCommand,
    { run: (position: number) => void }[]
  >(REMOTE_COMMANDS.map((command) => [command, []]));

  /** The subscriptions to {@link remoteCommands}, which complete with the app. */
  readonly #subscribers = new Set<Subscriber<unknown>>();
  /** The app is gone: a new subscription completes at once. */
  #destroyed = false;

  /** The commands the host was last told the app takes, joined. */
  #taken = '';
  #syncQueued = false;

  constructor() {
    const remote: RemoteListener = (command, position) =>
      this.#remote(command, position);
    this.#host =
      webPlayerHost(remote) ??
      nativeHost(
        inject(LynxNativeModule).getJSModule<GlobalEventEmitter>(
          'GlobalEventEmitter',
        ),
        remote,
      );
    // The buttons go back to the player as each subscription ends, which
    // tells the host the app no longer takes them.
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      completeSubscribers(this.#subscribers, this.#errorHandler);
    });
  }

  /**
   * Loads a track, in place of the one before, and resolves once it's ready
   * to play: {@link state} is then `paused` at its start, and the lock
   * screen shows its title, artist and artwork once it plays. Rejects with
   * an {@link AudioPlayerError}: `network` or `unsupported-format` when the
   * file won't play, `aborted` when a newer load() or stop() came first, and
   * `unavailable` where the host can't play.
   *
   * @throws TypeError - When `url` or `title` isn't a non-empty string.
   * @throws RangeError - When `duration` isn't a positive number of seconds.
   */
  async load(track: AudioTrack): Promise<void> {
    const copy = checkTrack(track);
    const id = ++this.#loads;
    this.#track.set(copy);
    this.#error.set(undefined);
    this.#state.set('loading');
    this.#position.set(0);
    this.#duration.set(copy.duration ?? 0);
    // A host reports only on the track its latest load() was given, and
    // nothing after a stop(), so what the sink hears is this track's.
    const sink: PlaybackSink = {
      status: (status) => this.#apply(status),
      failed: (error) => this.#fail(error),
    };
    try {
      await this.#host.load(id, copy, sink);
    } catch (error) {
      if (id !== this.#loads) throw aborted();
      // Each host rejects with an AudioPlayerError.
      this.#fail(error as AudioPlayerError);
      throw error;
    }
    if (id !== this.#loads) throw aborted();
  }

  /**
   * Plays the loaded track, from where it paused, or from its start once it
   * ended. Resolves once the platform plays it, or, while it still loads,
   * once it will as soon as it can. Rejects with an
   * {@link AudioPlayerError}: `failed` with nothing loaded, or with the app
   * in the background without angular.json's `backgroundAudio`, and the
   * track's own error once it failed (until a new {@link load}).
   */
  async play(): Promise<void> {
    if (this.#track() === undefined) {
      throw new AudioPlayerError(
        'failed',
        'Nothing is loaded to play: load() a track first.',
      );
    }
    // A failed track doesn't play again until a new load(). The shells
    // answer with its error themselves, but a browser rejects play() with
    // a NotSupportedError of its own, which the code would be lost to.
    const failure = this.#error();
    if (failure) throw failure;
    await this.#host.play();
  }

  /**
   * Pauses playback. Does nothing with nothing loaded.
   */
  pause(): void {
    if (this.#track() === undefined) return;
    this.#host.pause().catch(ignore);
  }

  /**
   * Moves playback to `seconds` into the track, or its end for more than
   * its {@link duration}. {@link position} follows once the platform has
   * moved. Does nothing with nothing loaded.
   *
   * @throws RangeError - When `seconds` isn't a number of seconds from 0.
   */
  seek(seconds: number): void {
    if (!(Number.isFinite(seconds) && seconds >= 0)) {
      throw new RangeError(
        `seek() takes a number of seconds from 0, not ${seconds}.`,
      );
    }
    if (this.#track() === undefined) return;
    this.#host.seek(seconds).catch(ignore);
  }

  /**
   * Stops playback and lets go of the track: {@link state} turns `idle`,
   * and the lock screen and Android's notification no longer show it. A
   * load() that hasn't resolved rejects with `aborted`.
   */
  stop(): void {
    if (this.#track() === undefined) return;
    this.#loads++;
    this.#track.set(undefined);
    this.#error.set(undefined);
    this.#state.set('idle');
    this.#position.set(0);
    this.#duration.set(0);
    this.#host.stop().catch(ignore);
  }

  /**
   * Takes one of the buttons outside the app (see
   * {@link AudioRemoteCommand}): while something is subscribed, the button
   * emits here instead of acting on the player. Without a subscriber,
   * `play`, `pause` and `seek` act on the player, and `next` and `previous`
   * don't show, so subscribe to those for a playlist. `seek` emits the
   * position the person moved the slider to, in seconds.
   *
   * With two subscribers for the same command, the newer one takes it until
   * its subscription ends, as a screen pushed over another takes the
   * buttons from it: the lock screen has one of each.
   *
   * It never errors, and completes when the app is destroyed. Subscribe
   * with `takeUntilDestroyed()`, as for any `Observable`, so a component's
   * subscription ends with it.
   *
   * @throws TypeError - When `command` isn't one of the
   * {@link AudioRemoteCommand}s.
   *
   * @usageNotes
   * ```typescript
   * constructor() {
   *   const player = inject(LynxAudioPlayer);
   *   player
   *     .remoteCommands('next')
   *     .pipe(takeUntilDestroyed())
   *     .subscribe(() => this.skip(1));
   *   player
   *     .remoteCommands('previous')
   *     .pipe(takeUntilDestroyed())
   *     .subscribe(() => this.skip(-1));
   * }
   * ```
   */
  remoteCommands<C extends AudioRemoteCommand>(
    command: C,
  ): Observable<AudioRemoteCommandEvents[C]> {
    checkCommand(command);
    return new Observable<AudioRemoteCommandEvents[C]>((subscriber) => {
      // The service is destroyed with the app: there's nothing left to take.
      if (this.#destroyed) {
        subscriber.complete();
        return;
      }
      this.#subscribers.add(subscriber as Subscriber<unknown>);
      const remove = this.#add(command, (position) =>
        subscriber.next(
          (command === 'seek'
            ? position
            : undefined) as AudioRemoteCommandEvents[C],
        ),
      );
      return () => {
        this.#subscribers.delete(subscriber as Subscriber<unknown>);
        remove();
      };
    });
  }

  /**
   * Takes one of the buttons outside the app (see
   * {@link AudioRemoteCommand}): while a handler has it, the button calls
   * the handler instead of acting on the player. Without one, `play`,
   * `pause` and `seek` act on the player, and `next` and `previous` don't
   * show, so take those for a playlist. With two handlers for the same
   * command, the newer one takes it until it's removed.
   *
   * The handler goes when the injection context it was added in is
   * destroyed (or `options.injector`'s), or by the function this returns.
   *
   * @usageNotes
   * ```typescript
   * constructor() {
   *   const player = inject(LynxAudioPlayer);
   *   player.onRemoteCommand('next', () => this.skip(1));
   *   player.onRemoteCommand('previous', () => this.skip(-1));
   * }
   * ```
   *
   * @deprecated Subscribe to {@link remoteCommands} instead, and end the
   * subscription with `takeUntilDestroyed()`, as for any `Observable`.
   */
  onRemoteCommand<C extends AudioRemoteCommand>(
    command: C,
    handler: AudioRemoteCommandHandlers[C],
    options: AudioRemoteCommandOptions = {},
  ): () => void {
    checkCommand(command);
    const remove = this.#add(command, (position) =>
      (handler as (position: number) => void)(position),
    );
    const unregister = (
      options.injector?.get(DestroyRef) ?? currentDestroyRef()
    )?.onDestroy(remove);
    return () => {
      unregister?.();
      remove();
    };
  }

  /**
   * Takes `command` for `run`, the newest to take it, and tells the host.
   * Returns a function that gives it back, which does nothing the second
   * time.
   */
  #add(command: AudioRemoteCommand, run: (position: number) => void) {
    const handlers = this.#handlers.get(command)!;
    // An entry of its own, so adding the same function twice takes two
    // removals, as two components each adding it expect.
    const entry = { run };
    handlers.push(entry);
    this.#syncCommands();
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      handlers.splice(handlers.indexOf(entry), 1);
      this.#syncCommands();
    };
  }

  #apply(status: PlaybackStatus): void {
    this.#state.set(status.state);
    this.#position.set(status.position);
    // A track whose file hasn't said keeps the duration it was given.
    if (status.duration > 0) this.#duration.set(status.duration);
  }

  #fail(error: AudioPlayerError): void {
    this.#error.set(error);
    this.#state.set('error');
  }

  /**
   * Tells the host which commands the app takes, once the handlers added or
   * removed together have settled, and only when that changed.
   */
  #syncCommands(): void {
    if (this.#syncQueued) return;
    this.#syncQueued = true;
    void Promise.resolve().then(() => {
      this.#syncQueued = false;
      const taken = REMOTE_COMMANDS.filter(
        (command) => this.#handlers.get(command)!.length > 0,
      );
      const key = taken.join();
      if (key === this.#taken) return;
      this.#taken = key;
      this.#host.remoteCommands(taken).catch(ignore);
    });
  }

  /**
   * A command the host sent on, which the newest handler takes. One sent
   * as its handler went, before the host heard, acts on the player as the
   * host would have.
   */
  #remote(command: AudioRemoteCommand, position: number): void {
    const handlers = this.#handlers.get(command)!;
    const newest = handlers[handlers.length - 1];
    if (newest) {
      try {
        newest.run(position);
      } catch (error) {
        this.#errorHandler.handleError(error);
      }
      return;
    }
    if (command === 'play') this.play().catch(ignore);
    else if (command === 'pause') this.pause();
    else if (command === 'seek') this.seek(position);
  }
}

/**
 * Throws a `TypeError` for a command that isn't one of the remote commands.
 */
const checkCommand = (command: AudioRemoteCommand): void => {
  if (!REMOTE_COMMANDS.includes(command)) {
    throw new TypeError(
      `${String(command)} isn't a remote command. Use one of ${REMOTE_COMMANDS.join(', ')}.`,
    );
  }
};

/**
 * Checks a track and copies it, without the fields it leaves out, so the
 * app changing its object afterwards changes nothing.
 */
const checkTrack = (track: AudioTrack): AudioTrack => {
  const text = (name: 'url' | 'title') => {
    const value = (track as Partial<AudioTrack> | undefined)?.[name];
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(
        `load() needs the track's ${name}, as a non-empty string.`,
      );
    }
    return value;
  };
  const url = text('url');
  const title = text('title');
  const { artist, album, artwork, duration } = track;
  if (duration !== undefined && !(Number.isFinite(duration) && duration > 0)) {
    throw new RangeError(
      `A track's duration must be a positive number of seconds, not ${duration}.`,
    );
  }
  return {
    url,
    title,
    ...(artist !== undefined && { artist }),
    ...(album !== undefined && { album }),
    ...(artwork !== undefined && { artwork }),
    ...(duration !== undefined && { duration }),
  };
};
