// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  ErrorHandler,
  inject,
  Injector,
  provideZonelessChangeDetection,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
import { AudioPlayerError, LynxAudioPlayer } from './audio-player';

type Done = (result?: object) => void;
type Listener = (event: object | null) => void;

let listener: Listener | undefined;
/** The id the runtime gave the track it loaded last, which statuses name. */
let trackId: number | undefined;
/** The module's count of statuses, as the shells keep one. */
let seq: number;
const handleError = vi.fn();

const status = (state: string, position = 0, duration = 0) => ({
  track: trackId,
  seq: ++seq,
  state,
  position,
  duration,
});

/**
 * Stands in for the shells' AngularLynxAudioPlayer module, as the background
 * thread sees it: each method calls back once, with what `answers` holds for
 * it, or what the shells answer. Unit tests run as the background thread,
 * so the service calls it directly.
 */
const stubModule = (
  answers: Record<string, (() => object | undefined) | undefined> = {},
) => {
  const answer =
    (method: string, fallback: () => object | undefined = () => ({})) =>
    (...args: unknown[]) =>
      (args.at(-1) as Done)((answers[method] ?? fallback)());
  const module = {
    load: vi.fn((track: { track: number }, done: Done) => {
      trackId = track.track;
      answer('load', () => ({ status: status('paused', 0, 120) }))(track, done);
    }),
    play: vi.fn(answer('play', () => ({ status: status('playing') }))),
    pause: vi.fn(answer('pause', () => ({ status: status('paused') }))),
    seek: vi.fn(answer('seek')),
    stop: vi.fn(answer('stop')),
    setRemoteCommands: vi.fn(answer('setRemoteCommands')),
  };
  vi.stubGlobal('NativeModules', { AngularLynxAudioPlayer: module });
  return module;
};

const stubEmitter = (emitter?: object | null) => {
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && emitter !== null
        ? (emitter ?? {
            addListener: (event: string, fn: Listener) => {
              if (event === 'angularLynxAudioPlayer') listener = fn;
            },
          })
        : undefined,
  });
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const createPlayer = async () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: ErrorHandler, useValue: { handleError } },
    ],
  });
  const player = TestBed.inject(LynxAudioPlayer);
  await settle();
  return player;
};

const TRACK = {
  url: 'https://example.com/episode-1.mp3',
  title: 'Episode 1',
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  listener = undefined;
  trackId = undefined;
  seq = 0;
  handleError.mockReset();
  stubEmitter();
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxAudioPlayer', () => {
  it('starts idle, with nothing loaded', async () => {
    stubModule();
    const player = await createPlayer();
    expect(player.state()).toBe('idle');
    expect(player.position()).toBe(0);
    expect(player.duration()).toBe(0);
    expect(player.track()).toBeUndefined();
    expect(player.error()).toBeUndefined();
  });

  it('loads a track, and is paused at its start once it is ready', async () => {
    const module = stubModule();
    const player = await createPlayer();
    const track = {
      ...TRACK,
      artist: 'The Angular Show',
      album: 'Season 2',
      artwork: 'https://example.com/cover.jpg',
      duration: 118,
    };
    const loaded = player.load(track);
    expect(player.state()).toBe('loading');
    expect(player.duration()).toBe(118);
    expect(player.track()).toEqual(track);
    await loaded;
    expect(module.load).toHaveBeenCalledWith(
      { ...track, track: 1 },
      expect.any(Function),
    );
    expect(player.state()).toBe('paused');
    expect(player.duration()).toBe(120);
  });

  it('keeps a copy of the track, without the fields it leaves out', async () => {
    const module = stubModule();
    const player = await createPlayer();
    const track = { ...TRACK, artist: undefined };
    await player.load(track);
    track.title = 'Changed';
    expect(player.track()).toEqual(TRACK);
    expect(module.load.mock.calls[0]![0]).toEqual({ ...TRACK, track: 1 });
  });

  it("keeps the track's duration while the file doesn't say", async () => {
    stubModule({ load: () => ({ status: status('paused') }) });
    const player = await createPlayer();
    await player.load({ ...TRACK, duration: 90 });
    expect(player.duration()).toBe(90);
  });

  it('checks the track', async () => {
    const module = stubModule();
    const player = await createPlayer();
    await expect(player.load(undefined as never)).rejects.toThrow(TypeError);
    await expect(player.load({ ...TRACK, url: '' })).rejects.toThrow(
      "load() needs the track's url, as a non-empty string.",
    );
    await expect(
      player.load({ ...TRACK, title: 3 as unknown as string }),
    ).rejects.toThrow("load() needs the track's title, as a non-empty string.");
    for (const duration of [0, -1, Number.NaN, Infinity]) {
      await expect(player.load({ ...TRACK, duration })).rejects.toThrow(
        RangeError,
      );
    }
    expect(module.load).not.toHaveBeenCalled();
    expect(player.state()).toBe('idle');
  });

  it("rejects with the module's error, and reports it", async () => {
    stubModule({
      load: () => ({ error: 'network', message: 'Offline' }),
    });
    const player = await createPlayer();
    const error = await player.load(TRACK).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AudioPlayerError);
    expect(error).toMatchObject({ code: 'network', message: 'Offline' });
    expect(player.state()).toBe('error');
    expect(player.error()).toBe(error);
  });

  it('reads a code it does not know as failed, with its own message when none comes', async () => {
    stubModule({ load: () => ({ error: 'gremlins' }) });
    const player = await createPlayer();
    await expect(player.load(TRACK)).rejects.toMatchObject({
      code: 'failed',
      message: "The track couldn't be played.",
    });
    stubModule({ load: () => ({ error: 'unsupported-format' }) });
    await expect(player.load(TRACK)).rejects.toMatchObject({
      code: 'unsupported-format',
      message: "The track's format can't be played here.",
    });
  });

  it('is unavailable where there is no module', async () => {
    vi.stubGlobal('NativeModules', {});
    const player = await createPlayer();
    await expect(player.load(TRACK)).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(player.state()).toBe('error');
  });

  it('takes an answer without a status', async () => {
    stubModule({ load: () => undefined });
    const player = await createPlayer();
    await player.load(TRACK);
    expect(player.state()).toBe('loading');
  });

  it('rejects a load a newer one replaced, whether it then loads or fails', async () => {
    const module = stubModule();
    const answers: Done[] = [];
    module.load.mockImplementation((track: { track: number }, done: Done) => {
      trackId = track.track;
      answers.push(done);
    });
    const player = await createPlayer();
    const first = player.load(TRACK);
    const second = player.load({ ...TRACK, title: 'Episode 2' });
    const third = player.load({ ...TRACK, title: 'Episode 3' });
    await settle();
    answers[0]!({});
    answers[1]!({ error: 'network' });
    await expect(first).rejects.toMatchObject({ code: 'aborted' });
    await expect(second).rejects.toMatchObject({ code: 'aborted' });
    expect(player.state()).toBe('loading');
    answers[2]!({ status: status('paused', 0, 60) });
    await third;
    expect(player.track()?.title).toBe('Episode 3');
    expect(player.state()).toBe('paused');
  });

  it('plays, pauses and seeks the loaded track', async () => {
    const module = stubModule();
    const player = await createPlayer();
    await player.load(TRACK);
    await player.play();
    expect(module.play).toHaveBeenCalled();
    expect(player.state()).toBe('playing');
    player.seek(42.5);
    await settle();
    expect(module.seek).toHaveBeenCalledWith(
      { position: 42.5 },
      expect.any(Function),
    );
    player.pause();
    await settle();
    expect(module.pause).toHaveBeenCalled();
    expect(player.state()).toBe('paused');
  });

  it('does nothing with nothing loaded, and play() says so', async () => {
    const module = stubModule();
    const player = await createPlayer();
    await expect(player.play()).rejects.toMatchObject({
      code: 'failed',
      message: 'Nothing is loaded to play: load() a track first.',
    });
    player.pause();
    player.seek(3);
    player.stop();
    await settle();
    expect(module.play).not.toHaveBeenCalled();
    expect(module.pause).not.toHaveBeenCalled();
    expect(module.seek).not.toHaveBeenCalled();
    expect(module.stop).not.toHaveBeenCalled();
  });

  it("rejects play() with a failed track's own error, without asking the module, until a new load", async () => {
    const module = stubModule({
      load: () => ({ error: 'unsupported-format', message: 'Not audio' }),
    });
    const player = await createPlayer();
    await player.load(TRACK).catch(() => {});
    await expect(player.play()).rejects.toMatchObject({
      code: 'unsupported-format',
      message: 'Not audio',
    });
    expect(module.play).not.toHaveBeenCalled();
    module.load.mockImplementation((track: { track: number }, done: Done) => {
      trackId = track.track;
      done({ status: status('paused', 0, 60) });
    });
    await player.load(TRACK);
    await player.play();
    expect(module.play).toHaveBeenCalled();
  });

  it("rejects play() with the module's error", async () => {
    stubModule({ play: () => ({ error: 'failed', message: 'No output' }) });
    const player = await createPlayer();
    await player.load(TRACK);
    await expect(player.play()).rejects.toMatchObject({
      code: 'failed',
      message: 'No output',
    });
  });

  it('ignores a pause or a seek the module refuses', async () => {
    stubModule({
      pause: () => ({ error: 'failed' }),
      seek: () => ({ error: 'failed' }),
    });
    const player = await createPlayer();
    await player.load(TRACK);
    player.pause();
    player.seek(1);
    await settle();
    expect(player.state()).toBe('paused');
  });

  it('checks where seek() goes', async () => {
    stubModule();
    const player = await createPlayer();
    for (const seconds of [-1, Number.NaN, Infinity]) {
      expect(() => player.seek(seconds)).toThrow(RangeError);
    }
  });

  it('stops: lets go of the track, and rejects a load still under way', async () => {
    const module = stubModule();
    const answers: Done[] = [];
    module.load.mockImplementation((track: { track: number }, done: Done) => {
      trackId = track.track;
      answers.push(done);
    });
    const player = await createPlayer();
    const loading = player.load({ ...TRACK, duration: 30 });
    player.stop();
    expect(player.state()).toBe('idle');
    expect(player.track()).toBeUndefined();
    expect(player.duration()).toBe(0);
    await settle();
    expect(module.stop).toHaveBeenCalled();
    answers[0]!({ status: status('paused', 0, 30) });
    await expect(loading).rejects.toMatchObject({ code: 'aborted' });
    expect(player.state()).toBe('idle');
  });

  it('ignores a stop the module refuses', async () => {
    stubModule({ stop: () => ({ error: 'failed' }) });
    const player = await createPlayer();
    await player.load(TRACK);
    player.stop();
    await settle();
    expect(player.state()).toBe('idle');
  });

  describe('the shells’ events', () => {
    it('follows the statuses the module sends, newest first', async () => {
      stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      const late = status('playing', 1, 120);
      const newer = status('playing', 2, 120);
      listener!({ type: 'status', ...newer });
      listener!({ type: 'status', ...late });
      expect(player.position()).toBe(2);
      listener!({ type: 'status', ...status('ended', 120, 120) });
      expect(player.state()).toBe('ended');
      expect(player.position()).toBe(120);
    });

    it('passes on a status without a count', async () => {
      stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      listener!({ type: 'status', track: trackId, state: 'loading' });
      expect(player.state()).toBe('loading');
    });

    it('reads a position or duration that is no number of seconds as 0', async () => {
      stubModule();
      const player = await createPlayer();
      await player.load({ ...TRACK, duration: 10 });
      listener!({
        type: 'status',
        track: trackId,
        seq: ++seq,
        state: 'playing',
        position: -3,
        duration: 'long',
      });
      expect(player.position()).toBe(0);
      expect(player.duration()).toBe(120);
    });

    it("drops what isn't for the loaded track, or isn't a status it knows", async () => {
      stubModule();
      const player = await createPlayer();
      listener!({ type: 'status', track: 1, seq: 1, state: 'playing' });
      await player.load(TRACK);
      listener!(null);
      listener!({ type: 'status', ...status('playing'), track: 99 });
      listener!({ type: 'status', ...status('rewinding') });
      listener!({ type: 'error', track: 99, error: 'network' });
      listener!({ type: 'mystery' });
      expect(player.state()).toBe('paused');
      player.stop();
      listener!({ type: 'status', ...status('playing') });
      listener!({ type: 'error', track: trackId, error: 'network' });
      expect(player.state()).toBe('idle');
    });

    it('reports an error once the track has loaded', async () => {
      stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      listener!({
        type: 'error',
        track: trackId,
        error: 'network',
        message: 'The connection dropped.',
      });
      expect(player.state()).toBe('error');
      expect(player.error()).toMatchObject({
        code: 'network',
        message: 'The connection dropped.',
      });
    });

    it("ignores a status for a load a newer one replaced, from the shell's side", async () => {
      const module = stubModule();
      const answers: Done[] = [];
      module.load.mockImplementation((track: { track: number }, done: Done) => {
        trackId = track.track;
        answers.push(done);
      });
      const player = await createPlayer();
      const first = player.load(TRACK).catch(() => {});
      const firstId = trackId;
      void player.load({ ...TRACK, title: 'Episode 2' });
      await settle();
      // The host already moved on, so even a status for the first track
      // by its id goes nowhere.
      listener!({ type: 'status', track: firstId, seq: ++seq, state: 'ended' });
      expect(player.state()).toBe('loading');
      answers[0]!({});
      await first;
    });

    it('plays on without the event emitter', async () => {
      stubEmitter(null);
      stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      expect(player.state()).toBe('paused');
    });

    it('plays on when listening fails', async () => {
      stubEmitter({
        addListener: () => {
          throw new Error('No background thread');
        },
      });
      stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      expect(player.state()).toBe('paused');
    });
  });

  describe('remote commands', () => {
    it("tells the module which commands the app takes, once they've settled", async () => {
      const module = stubModule();
      const player = await createPlayer();
      const removeNext = player.onRemoteCommand('next', () => {});
      player.onRemoteCommand('previous', () => {});
      player.onRemoteCommand('next', () => {});
      await settle();
      expect(module.setRemoteCommands).toHaveBeenCalledTimes(1);
      expect(module.setRemoteCommands).toHaveBeenCalledWith(
        { commands: ['next', 'previous'] },
        expect.any(Function),
      );
      // One of next's two handlers goes: the set is the same.
      removeNext();
      await settle();
      expect(module.setRemoteCommands).toHaveBeenCalledTimes(1);
    });

    it('hands a command to its newest handler, and to the one before once that goes', async () => {
      stubModule();
      const player = await createPlayer();
      const first = vi.fn();
      const second = vi.fn();
      player.onRemoteCommand('seek', first);
      const remove = player.onRemoteCommand('seek', second);
      listener!({ type: 'remote', command: 'seek', position: 30 });
      expect(second).toHaveBeenCalledWith(30);
      expect(first).not.toHaveBeenCalled();
      remove();
      remove();
      listener!({ type: 'remote', command: 'seek', position: 'far' });
      expect(first).toHaveBeenCalledWith(0);
    });

    it('takes the same function twice as two handlers', async () => {
      const module = stubModule();
      const player = await createPlayer();
      const next = vi.fn();
      const removeFirst = player.onRemoteCommand('next', next);
      player.onRemoteCommand('next', next);
      removeFirst();
      listener!({ type: 'remote', command: 'next' });
      expect(next).toHaveBeenCalledTimes(1);
      await settle();
      expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
        { commands: ['next'] },
        expect.any(Function),
      );
    });

    it("acts on the player for play, pause and seek when the app doesn't take them", async () => {
      const module = stubModule();
      const player = await createPlayer();
      await player.load(TRACK);
      listener!({ type: 'remote', command: 'play', position: 0 });
      await settle();
      expect(module.play).toHaveBeenCalled();
      listener!({ type: 'remote', command: 'pause', position: 0 });
      await settle();
      expect(module.pause).toHaveBeenCalled();
      listener!({ type: 'remote', command: 'seek', position: 12 });
      await settle();
      expect(module.seek).toHaveBeenCalledWith(
        { position: 12 },
        expect.any(Function),
      );
      // Next and previous do nothing without a handler, nor does a command
      // this runtime doesn't know.
      listener!({ type: 'remote', command: 'next' });
      listener!({ type: 'remote', command: 'previous' });
      listener!({ type: 'remote', command: 'shuffle' });
      await settle();
      expect(module.play).toHaveBeenCalledTimes(1);
    });

    it("ignores a play that fails, from a button the app doesn't take", async () => {
      stubModule();
      const player = await createPlayer();
      listener!({ type: 'remote', command: 'play' });
      await settle();
      expect(player.state()).toBe('idle');
    });

    it("hands what a handler throws to Angular's ErrorHandler", async () => {
      stubModule();
      const player = await createPlayer();
      const failure = new Error('No next episode');
      player.onRemoteCommand('next', () => {
        throw failure;
      });
      listener!({ type: 'remote', command: 'next' });
      expect(handleError).toHaveBeenCalledWith(failure);
    });

    it('removes a handler with the component that added it', async () => {
      const module = stubModule();
      const next = vi.fn();
      @Component({ selector: 'app-episode', template: '' })
      class Episode {
        constructor() {
          inject(LynxAudioPlayer).onRemoteCommand('next', next);
        }
      }
      const player = await createPlayer();
      const fixture = TestBed.createComponent(Episode);
      await settle();
      expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
        { commands: ['next'] },
        expect.any(Function),
      );
      fixture.destroy();
      listener!({ type: 'remote', command: 'next' });
      expect(next).not.toHaveBeenCalled();
      await settle();
      expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
        { commands: [] },
        expect.any(Function),
      );
      expect(player.state()).toBe('idle');
    });

    it("removes a handler with the injector it's given, and leaves it once removed by hand", async () => {
      stubModule();
      const player = await createPlayer();
      const injector = Injector.create({ providers: [] }) as Injector & {
        destroy(): void;
      };
      const previous = vi.fn();
      player.onRemoteCommand('previous', previous, { injector });
      injector.destroy();
      listener!({ type: 'remote', command: 'previous' });
      expect(previous).not.toHaveBeenCalled();

      const other = Injector.create({ providers: [] }) as Injector & {
        destroy(): void;
      };
      const remove = player.onRemoteCommand('previous', previous, {
        injector: other,
      });
      remove();
      other.destroy();
      listener!({ type: 'remote', command: 'previous' });
      expect(previous).not.toHaveBeenCalled();
    });

    it("refuses a command it doesn't know", async () => {
      stubModule();
      const player = await createPlayer();
      expect(() =>
        // Passed off as a command it knows, as JavaScript can call it with any
        // string.
        player.onRemoteCommand('shuffle' as 'play', () => {}),
      ).toThrow(
        "shuffle isn't a remote command. Use one of play, pause, next, previous, seek.",
      );
    });

    describe('remoteCommands()', () => {
      it('takes a command while subscribed, emitting the position for seek and nothing for a button', async () => {
        const module = stubModule();
        const player = await createPlayer();
        const next = vi.fn();
        const seek = vi.fn();
        const subscription = player.remoteCommands('next').subscribe(next);
        player.remoteCommands('seek').subscribe(seek);
        await settle();
        expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
          { commands: ['next', 'seek'] },
          expect.any(Function),
        );

        listener!({ type: 'remote', command: 'next' });
        listener!({ type: 'remote', command: 'seek', position: 30 });
        expect(next.mock.calls).toEqual([[undefined]]);
        expect(seek.mock.calls).toEqual([[30]]);

        // The button goes back to the player once nothing is subscribed.
        subscription.unsubscribe();
        await settle();
        expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
          { commands: ['seek'] },
          expect.any(Function),
        );
      });

      it('hands a command to its newest subscriber, and to the one before once that ends', async () => {
        stubModule();
        const player = await createPlayer();
        const first = vi.fn();
        const second = vi.fn();
        player.remoteCommands('previous').subscribe(first);
        const subscription = player
          .remoteCommands('previous')
          .subscribe(second);
        listener!({ type: 'remote', command: 'previous' });
        expect(second).toHaveBeenCalledOnce();
        expect(first).not.toHaveBeenCalled();

        subscription.unsubscribe();
        listener!({ type: 'remote', command: 'previous' });
        expect(first).toHaveBeenCalledOnce();
      });

      it('ends a subscription made in a component with takeUntilDestroyed()', async () => {
        const module = stubModule();
        const player = await createPlayer();
        const next = vi.fn();
        @Component({ template: '' })
        class Episodes {
          constructor() {
            inject(LynxAudioPlayer)
              .remoteCommands('next')
              .pipe(takeUntilDestroyed())
              .subscribe(next);
          }
        }
        const fixture = TestBed.createComponent(Episodes);
        await settle();
        listener!({ type: 'remote', command: 'next' });
        fixture.destroy();
        listener!({ type: 'remote', command: 'next' });
        await settle();

        expect(next).toHaveBeenCalledOnce();
        expect(module.setRemoteCommands).toHaveBeenLastCalledWith(
          { commands: [] },
          expect.any(Function),
        );
        expect(player.state()).toBe('idle');
      });

      it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
        stubModule();
        const player = await createPlayer();
        const complete = vi.fn();
        player.remoteCommands('next').subscribe({ complete });

        TestBed.resetTestingModule();
        expect(complete).toHaveBeenCalledOnce();

        const late = vi.fn();
        player.remoteCommands('next').subscribe({ complete: late });
        expect(late).toHaveBeenCalledOnce();
      });

      it("refuses a command it doesn't know as it's asked for", async () => {
        stubModule();
        const player = await createPlayer();
        expect(() => player.remoteCommands('shuffle' as never)).toThrow(
          "shuffle isn't a remote command. Use one of play, pause, next, previous, seek.",
        );
      });
    });

    it('ignores the module refusing the commands', async () => {
      stubModule({ setRemoteCommands: () => ({ error: 'failed' }) });
      const player = await createPlayer();
      player.onRemoteCommand('next', () => {});
      await settle();
      expect(player.state()).toBe('idle');
    });
  });
});
