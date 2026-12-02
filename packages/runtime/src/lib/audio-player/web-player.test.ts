// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAudioPlayer, type PlaybackStatus } from './audio-player';
import { browserHost, webPlayerHost } from './web-player';

type Handler = ((details: { seekTime?: number }) => void) | null;

/**
 * Stands in for the page's `<audio>` element.
 */
class FakeAudio {
  src = '';
  preload = '';
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  readyState = 0;
  error: { code: number; message?: string } | null = null;
  loads = 0;
  removed: string[] = [];
  readonly listeners = new Map<string, (() => void)[]>();
  playResult: () => Promise<void> = () => Promise.resolve();

  play(): Promise<void> {
    return this.playResult().then(() => {
      this.paused = false;
      this.ended = false;
      this.emit('playing');
    });
  }
  pause(): void {
    this.paused = true;
    this.emit('pause');
  }
  load(): void {
    this.loads++;
  }
  removeAttribute(name: string): void {
    this.removed.push(name);
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  /**
   * What the browser does once it has the file's metadata.
   */
  ready(duration: number): void {
    this.duration = duration;
    this.readyState = 4;
    this.emit('durationchange');
    this.emit('loadedmetadata');
  }
  fail(code: number, message?: string): void {
    this.error = { code, ...(message !== undefined && { message }) };
    this.emit('error');
  }
}

let audios: FakeAudio[];

class FakeMediaMetadata {
  constructor(readonly init: object) {}
}

const fakeSession = (refusing: readonly string[] = []) => {
  const handlers = new Map<string, Handler>();
  return {
    metadata: undefined as unknown,
    playbackState: 'none' as string,
    handlers,
    positions: [] as object[],
    setActionHandler(action: string, handler: Handler) {
      if (refusing.includes(action)) throw new TypeError(`No ${action}`);
      handlers.set(action, handler);
    },
    setPositionState(state: { position: number; duration: number }) {
      if (state.position > 100) throw new TypeError('Too far');
      this.positions.push(state);
    },
  };
};

const fakeWindow = (
  options: {
    session?: ReturnType<typeof fakeSession> | null;
    noMetadata?: boolean;
  } = {},
) => ({
  Audio: class extends FakeAudio {
    constructor() {
      super();
      audios.push(this);
    }
  },
  ...(!options.noMetadata && { MediaMetadata: FakeMediaMetadata }),
  navigator:
    options.session === null
      ? {}
      : { mediaSession: options.session ?? fakeSession() },
});

const sink = () => {
  const statuses: PlaybackStatus[] = [];
  const errors: { code: string; message: string }[] = [];
  return {
    statuses,
    errors,
    sink: {
      status: (status: PlaybackStatus) => statuses.push(status),
      failed: (error: { code: string; message: string }) => errors.push(error),
    },
  };
};

const TRACK = { url: '/static/media/rain.mp3', title: 'Rain' };

beforeEach(() => {
  audios = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('webPlayerHost', () => {
  it('is only for the web preview', () => {
    expect(webPlayerHost(() => {})).toBeUndefined();
    vi.stubGlobal('SystemInfo', { platform: 'iOS' });
    expect(webPlayerHost(() => {})).toBeUndefined();
  });

  it("plays in the page's window, through the iframe's frameElement", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('frameElement', {
      ownerDocument: { defaultView: fakeWindow() },
    });
    expect(webPlayerHost(() => {})).toBeDefined();
  });

  it("falls back on the iframe's own window", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('frameElement', null);
    vi.stubGlobal('document', { defaultView: fakeWindow() });
    expect(webPlayerHost(() => {})).toBeDefined();
    vi.stubGlobal('document', { defaultView: null });
    expect(webPlayerHost(() => {})).toBeUndefined();
  });

  it("falls back on the iframe's own window for a page of another origin", () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    Object.defineProperty(globalThis, 'frameElement', {
      configurable: true,
      get: () => {
        throw new Error('cross-origin');
      },
    });
    try {
      vi.stubGlobal('document', { defaultView: fakeWindow() });
      expect(webPlayerHost(() => {})).toBeDefined();
      vi.stubGlobal('document', undefined);
      expect(webPlayerHost(() => {})).toBeUndefined();
    } finally {
      delete (globalThis as { frameElement?: unknown }).frameElement;
    }
  });
});

describe('LynxAudioPlayer in the web preview', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it("plays through the page's <audio>", async () => {
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('frameElement', {
      ownerDocument: { defaultView: fakeWindow() },
    });
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const player = TestBed.inject(LynxAudioPlayer);
    const loaded = player.load(TRACK);
    audios[0]!.ready(30);
    await loaded;
    expect(player.state()).toBe('paused');
    expect(player.duration()).toBe(30);
  });
});

describe('the web preview player', () => {
  it('loads a track into the element, and shows it in the media session', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    const { sink: s, statuses } = sink();
    const loaded = host.load(
      1,
      {
        ...TRACK,
        artist: 'Nature',
        album: 'Sleep',
        artwork: '/static/image/rain.png',
      },
      s,
    );
    const audio = audios[0]!;
    expect(audio.preload).toBe('auto');
    expect(audio.src).toBe('/static/media/rain.mp3');
    expect(audio.loads).toBe(1);
    expect((session.metadata as FakeMediaMetadata).init).toEqual({
      title: 'Rain',
      artist: 'Nature',
      album: 'Sleep',
      artwork: [{ src: '/static/image/rain.png' }],
    });
    // Nothing is reported until the element has the metadata.
    audio.emit('durationchange');
    expect(statuses).toEqual([]);
    audio.ready(30);
    await loaded;
    expect(statuses.at(-1)).toEqual({
      state: 'paused',
      position: 0,
      duration: 30,
    });
    expect(session.playbackState).toBe('paused');
    expect(session.positions.at(-1)).toEqual({
      duration: 30,
      position: 0,
      playbackRate: 1,
    });
    // A second metadata event, from the same file, changes nothing.
    audio.emit('loadedmetadata');
  });

  it('shows a track without an artist, album or artwork', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    void host.load(1, TRACK, sink().sink);
    expect((session.metadata as FakeMediaMetadata).init).toEqual({
      title: 'Rain',
      artwork: [],
    });
  });

  it('plays, waits, pauses, seeks and ends, reporting each', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    const { sink: s, statuses } = sink();
    const loaded = host.load(1, TRACK, s);
    const audio = audios[0]!;
    audio.ready(30);
    await loaded;
    await host.play();
    expect(statuses.at(-1)?.state).toBe('playing');
    expect(session.playbackState).toBe('playing');
    audio.readyState = 2;
    audio.emit('waiting');
    expect(statuses.at(-1)?.state).toBe('loading');
    expect(session.playbackState).toBe('playing');
    audio.readyState = 4;
    audio.currentTime = 12;
    audio.emit('timeupdate');
    expect(statuses.at(-1)).toEqual({
      state: 'playing',
      position: 12,
      duration: 30,
    });
    await host.seek(20);
    expect(audio.currentTime).toBe(20);
    await host.seek(99);
    expect(audio.currentTime).toBe(30);
    await host.pause();
    expect(statuses.at(-1)?.state).toBe('paused');
    audio.ended = true;
    audio.emit('ended');
    expect(statuses.at(-1)?.state).toBe('ended');
    expect(session.playbackState).toBe('paused');
  });

  it('reports a live stream as having no duration, and seeks it as asked', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    const { sink: s, statuses } = sink();
    const loaded = host.load(1, TRACK, s);
    const audio = audios[0]!;
    audio.ready(Infinity);
    await loaded;
    expect(statuses.at(-1)?.duration).toBe(0);
    expect(session.positions).toEqual([]);
    await host.seek(45);
    expect(audio.currentTime).toBe(45);
  });

  it('keeps going when the browser refuses a position state', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    const { sink: s, statuses } = sink();
    const loaded = host.load(1, TRACK, s);
    const audio = audios[0]!;
    audio.ready(500);
    await loaded;
    audio.currentTime = 200;
    audio.emit('timeupdate');
    expect(statuses.at(-1)?.position).toBe(200);
  });

  it('rejects a load with what the element says went wrong', async () => {
    const host = browserHost(fakeWindow() as never, () => {});
    const cases: [number, string | undefined, string, string][] = [
      [2, undefined, 'network', "The track couldn't be fetched."],
      [3, 'Bad frame', 'unsupported-format', 'Bad frame'],
      [
        4,
        undefined,
        'unsupported-format',
        "The browser can't play the track's format.",
      ],
      [1, undefined, 'failed', "The track couldn't be played."],
    ];
    for (const [code, message, expected, text] of cases) {
      const loaded = host.load(1, TRACK, sink().sink);
      audios[0]!.fail(code, message);
      await expect(loaded).rejects.toMatchObject({
        code: expected,
        message: text,
      });
    }
  });

  it('reports an error after the load as a failure of the track', async () => {
    const host = browserHost(fakeWindow() as never, () => {});
    const { sink: s, errors } = sink();
    const loaded = host.load(1, TRACK, s);
    const audio = audios[0]!;
    audio.ready(30);
    await loaded;
    audio.fail(2, 'Lost the connection');
    expect(errors).toEqual([
      expect.objectContaining({
        code: 'network',
        message: 'Lost the connection',
      }),
    ]);
  });

  it('reads an error without a MediaError as failed', async () => {
    const host = browserHost(fakeWindow() as never, () => {});
    const loaded = host.load(1, TRACK, sink().sink);
    audios[0]!.emit('error');
    await expect(loaded).rejects.toMatchObject({ code: 'failed' });
  });

  it('rejects a load a newer one or a stop replaced', async () => {
    const host = browserHost(fakeWindow() as never, () => {});
    const first = host.load(1, TRACK, sink().sink);
    const second = host.load(2, { ...TRACK, url: '/b.mp3' }, sink().sink);
    await expect(first).rejects.toMatchObject({ code: 'aborted' });
    await host.stop();
    await expect(second).rejects.toMatchObject({ code: 'aborted' });
  });

  it('stops: empties the element and the media session', async () => {
    const session = fakeSession();
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    const { sink: s, statuses, errors } = sink();
    const loaded = host.load(1, TRACK, s);
    const audio = audios[0]!;
    audio.ready(30);
    await loaded;
    await host.play();
    const reported = statuses.length;
    await host.stop();
    expect(audio.paused).toBe(true);
    expect(audio.removed).toEqual(['src']);
    expect(audio.loads).toBe(2);
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
    // The pause the stop caused isn't the stopped track's to report, nor an
    // error after it.
    expect(statuses.length).toBe(reported);
    audio.fail(2);
    expect(errors).toEqual([]);
    expect(statuses.length).toBe(reported);
  });

  it('stops before anything loaded, without a media session', async () => {
    const host = browserHost(fakeWindow({ session: null }) as never, () => {});
    await host.stop();
    expect(audios).toEqual([]);
  });

  it('plays without a media session, or without MediaMetadata', async () => {
    for (const window of [
      fakeWindow({ session: null }),
      fakeWindow({ noMetadata: true }),
    ]) {
      audios = [];
      const host = browserHost(window as never, () => {});
      const { sink: s, statuses } = sink();
      const loaded = host.load(1, TRACK, s);
      audios[0]!.ready(30);
      await loaded;
      await host.play();
      await host.remoteCommands(['next']);
      expect(statuses.at(-1)?.state).toBe('playing');
    }
  });

  it("rejects a play the browser refuses, with the browser's reason", async () => {
    const host = browserHost(fakeWindow() as never, () => {});
    void host.load(1, TRACK, sink().sink);
    audios[0]!.playResult = () =>
      Promise.reject({ name: 'NotAllowedError', message: 'Interact first' });
    await expect(host.play()).rejects.toMatchObject({
      code: 'failed',
      message: "The browser didn't play the track: Interact first",
    });
    audios[0]!.playResult = () => Promise.reject(undefined);
    await expect(host.play()).rejects.toMatchObject({
      message: "The browser didn't play the track: undefined",
    });
  });

  it("sends the media session's play, pause and slider to the runtime", async () => {
    const session = fakeSession();
    const remote = vi.fn();
    const host = browserHost(fakeWindow({ session }) as never, remote);
    session.handlers.get('play')!({});
    expect(remote).toHaveBeenLastCalledWith('play', 0);
    const loaded = host.load(1, TRACK, sink().sink);
    const audio = audios[0]!;
    audio.ready(30);
    await loaded;
    audio.currentTime = 7;
    session.handlers.get('pause')!({});
    expect(remote).toHaveBeenLastCalledWith('pause', 7);
    session.handlers.get('seekto')!({ seekTime: 18 });
    expect(remote).toHaveBeenLastCalledWith('seek', 18);
    session.handlers.get('seekto')!({});
    expect(remote).toHaveBeenLastCalledWith('seek', 7);
  });

  it('shows next and previous only while the app takes them', async () => {
    const session = fakeSession();
    const remote = vi.fn();
    const host = browserHost(fakeWindow({ session }) as never, remote);
    await host.remoteCommands(['next', 'previous']);
    session.handlers.get('nexttrack')!({});
    expect(remote).toHaveBeenLastCalledWith('next', 0);
    session.handlers.get('previoustrack')!({});
    expect(remote).toHaveBeenLastCalledWith('previous', 0);
    await host.remoteCommands(['previous']);
    expect(session.handlers.get('nexttrack')).toBeNull();
  });

  it("leaves out an action the browser doesn't have", async () => {
    const session = fakeSession(['seekto', 'previoustrack']);
    const host = browserHost(fakeWindow({ session }) as never, () => {});
    await host.remoteCommands(['next', 'previous']);
    expect(session.handlers.has('seekto')).toBe(false);
    expect(session.handlers.has('previoustrack')).toBe(false);
    expect(session.handlers.has('nexttrack')).toBe(true);
  });
});
