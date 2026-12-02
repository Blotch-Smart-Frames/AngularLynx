import type { PlatformType } from '../system-info/system-info';
import {
  AudioPlayerError,
  type AudioTrack,
  type PlaybackSink,
  type PlaybackStatus,
  type PlayerHost,
  type RemoteListener,
} from './audio-player';

/**
 * The parts of the browser the web preview's player uses. The runtime
 * builds without the DOM's types, since Lynx has no DOM.
 */
type WebAudio = {
  src: string;
  preload: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  readonly error: { readonly code: number; readonly message?: string } | null;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
};

type ActionHandler = (details: { readonly seekTime?: number }) => void;

type WebMediaSession = {
  metadata: unknown;
  playbackState: 'none' | 'paused' | 'playing';
  setActionHandler(action: string, handler: ActionHandler | null): void;
  setPositionState?(state: {
    duration: number;
    position: number;
    playbackRate: number;
  }): void;
};

type WebWindow = {
  readonly Audio: new () => WebAudio;
  readonly MediaMetadata?: new (init: {
    title: string;
    artist?: string;
    album?: string;
    artwork?: readonly { src: string }[];
  }) => unknown;
  readonly navigator: { readonly mediaSession?: WebMediaSession };
};

type WebGlobal = {
  readonly frameElement?: {
    readonly ownerDocument: { readonly defaultView: WebWindow | null };
  } | null;
  readonly document?: { readonly defaultView: WebWindow | null };
};

/**
 * HTMLMediaElement's `readyState` from which it can play on
 * (`HAVE_FUTURE_DATA`): below it, a playing element waits for data.
 */
const HAVE_FUTURE_DATA = 3;

/** The element's events that change what a status says. */
const STATUS_EVENTS = [
  'playing',
  'pause',
  'waiting',
  'ended',
  'seeked',
  'timeupdate',
  'durationchange',
] as const;

/**
 * The window of the page showing the app in Lynx for Web, or undefined
 * elsewhere.
 *
 * Web-core runs the main thread, where Angular runs, in a hidden iframe of
 * the page's origin. The audio belongs to the page the person sees, whose
 * media controls (the browser's, the keyboard's media keys, the phone's lock
 * screen for a page on a phone) follow it, so it plays there, as the
 * recorder records there. Elsewhere it's left alone even where a document
 * exists, such as in unit tests under jsdom, which stand in for a native
 * host.
 */
const webWindow = (): WebWindow | undefined => {
  if (
    typeof SystemInfo === 'undefined' ||
    // `@lynx-js/types`' PlatformType leaves out the 'web' web-core reports.
    (SystemInfo.platform as PlatformType) !== 'web'
  ) {
    return undefined;
  }
  const web = globalThis as unknown as WebGlobal;
  try {
    return (
      web.frameElement?.ownerDocument.defaultView ??
      web.document?.defaultView ??
      undefined
    );
  } catch {
    // A page of another origin, which the iframe can't reach.
    return web.document?.defaultView ?? undefined;
  }
};

/** The web preview's player, or undefined outside the web preview. */
export const webPlayerHost = (
  remote: RemoteListener,
): PlayerHost | undefined => {
  const web = webWindow();
  return web ? browserHost(web, remote) : undefined;
};

/**
 * What an `<audio>` element's MediaError means for the app.
 */
const mediaError = (error: WebAudio['error']): AudioPlayerError => {
  const message = error?.message;
  switch (error?.code) {
    // MEDIA_ERR_NETWORK
    case 2:
      return new AudioPlayerError(
        'network',
        message || "The track couldn't be fetched.",
      );
    // MEDIA_ERR_DECODE and MEDIA_ERR_SRC_NOT_SUPPORTED, which Chrome also
    // reports for a URL that answers 404.
    case 3:
    case 4:
      return new AudioPlayerError(
        'unsupported-format',
        message || "The browser can't play the track's format.",
      );
    default:
      return new AudioPlayerError(
        'failed',
        message || "The track couldn't be played.",
      );
  }
};

/** The page's player for `web`, exported for its tests. */
export const browserHost = (
  web: WebWindow,
  remote: RemoteListener,
): PlayerHost => {
  const session = web.navigator.mediaSession;
  let audio: WebAudio | undefined;
  /** The loaded track, and its load() until the element has its metadata. */
  let current:
    | {
        readonly sink: PlaybackSink;
        pending?: { resolve(): void; reject(error: AudioPlayerError): void };
      }
    | undefined;

  const statusOf = (media: WebAudio): PlaybackStatus => ({
    state: media.ended
      ? 'ended'
      : media.paused
        ? 'paused'
        : media.readyState < HAVE_FUTURE_DATA
          ? 'loading'
          : 'playing',
    position: media.currentTime,
    // NaN before the metadata, and Infinity for a live stream.
    duration: Number.isFinite(media.duration) ? media.duration : 0,
  });

  const report = (): void => {
    if (!current || current.pending || !audio) return;
    const status = statusOf(audio);
    current.sink.status(status);
    if (!session) return;
    session.playbackState =
      status.state === 'paused' || status.state === 'ended'
        ? 'paused'
        : 'playing';
    if (status.duration > 0) {
      try {
        session.setPositionState?.({
          duration: status.duration,
          position: Math.min(status.position, status.duration),
          playbackRate: 1,
        });
      } catch {
        // A browser that refuses the state keeps its own estimate.
      }
    }
  };

  const ready = (): void => {
    const pending = current?.pending;
    if (!pending) return;
    current!.pending = undefined;
    pending.resolve();
    report();
  };

  const failed = (): void => {
    if (!current || !audio) return;
    const error = mediaError(audio.error);
    const pending = current.pending;
    if (pending) {
      current.pending = undefined;
      pending.reject(error);
    } else {
      current.sink.failed(error);
    }
  };

  const element = (): WebAudio => {
    if (audio) return audio;
    const media = new web.Audio();
    media.preload = 'auto';
    for (const type of STATUS_EVENTS) media.addEventListener(type, report);
    media.addEventListener('loadedmetadata', ready);
    media.addEventListener('error', failed);
    audio = media;
    return media;
  };

  /**
   * Sets one of the media session's actions. A browser throws for an action
   * it doesn't have, which then just doesn't show.
   */
  const handle = (action: string, handler: ActionHandler | null): void => {
    try {
      session!.setActionHandler(action, handler);
    } catch {
      // Not an action this browser has.
    }
  };

  const position = (): number => audio?.currentTime ?? 0;

  // Play, pause and the slider go to the runtime, which hands each to the
  // app's handler or, without one, back to this player. Next and previous
  // show only while the app takes them (remoteCommands).
  if (session) {
    handle('play', () => remote('play', position()));
    handle('pause', () => remote('pause', position()));
    handle('seekto', (details) =>
      remote('seek', details.seekTime ?? position()),
    );
  }

  const showTrack = (track: AudioTrack): void => {
    if (!session || !web.MediaMetadata) return;
    session.metadata = new web.MediaMetadata({
      title: track.title,
      ...(track.artist !== undefined && { artist: track.artist }),
      ...(track.album !== undefined && { album: track.album }),
      artwork: track.artwork === undefined ? [] : [{ src: track.artwork }],
    });
  };

  const abortPending = (): void => {
    current?.pending?.reject(
      new AudioPlayerError(
        'aborted',
        'A newer load() or stop() replaced the track before it was ready.',
      ),
    );
  };

  return {
    load: (_id, track, sink) => {
      const media = element();
      abortPending();
      return new Promise<void>((resolve, reject) => {
        current = { sink, pending: { resolve, reject } };
        media.src = track.url;
        media.load();
        showTrack(track);
      });
    },
    play: async () => {
      try {
        await element().play();
      } catch (error) {
        // Most often NotAllowedError: the browser plays only after the
        // person has interacted with the page. It's the page's own
        // DOMException, which isn't an Error of this frame's.
        throw new AudioPlayerError(
          'failed',
          `The browser didn't play the track: ${(error as { message?: string } | undefined)?.message ?? String(error)}`,
        );
      }
    },
    pause: async () => {
      element().pause();
    },
    seek: async (seconds) => {
      const media = element();
      media.currentTime = Number.isFinite(media.duration)
        ? Math.min(seconds, media.duration)
        : seconds;
    },
    stop: async () => {
      abortPending();
      current = undefined;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      if (session) {
        session.metadata = null;
        session.playbackState = 'none';
      }
    },
    remoteCommands: async (commands) => {
      if (!session) return;
      for (const command of ['next', 'previous'] as const) {
        handle(
          command === 'next' ? 'nexttrack' : 'previoustrack',
          commands.includes(command) ? () => remote(command, position()) : null,
        );
      }
    },
  };
};
