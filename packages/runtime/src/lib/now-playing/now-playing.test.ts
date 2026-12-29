// @vitest-environment jsdom
import '@angular/compiler';
import {
  ErrorHandler,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxNowPlaying, NowPlayingError } from './now-playing';

type Done = (answer: Record<string, unknown>) => void;

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does. How it asks is PersonalData's, which the specs of
 * LynxReminders and LynxPhotoAlbums cover, and what the artwork's options may
 * be LynxAppleMusic's.
 */
const createNowPlaying = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active: signal(true) } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  return TestBed.inject(LynxNowPlaying);
};

/**
 * Stands in for the shell's AngularLynxNowPlaying module, as the background
 * thread sees it.
 */
const stubModule = (
  methods: Record<string, unknown>,
  permission = 'granted',
) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxNowPlaying: {
      permission: (done: Done) => done({ permission }),
      ...methods,
    },
  });
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxNowPlaying', () => {
  it('asks for the permission, which the signal then has', async () => {
    stubModule(
      { requestPermission: (done: Done) => done({ permission: 'granted' }) },
      'undetermined',
    );
    const nowPlaying = createNowPlaying();
    expect(nowPlaying.permission()).toBe('undetermined');
    await expect(nowPlaying.requestPermission()).resolves.toBe('granted');
    expect(nowPlaying.permission()).toBe('granted');
  });

  it('never asks as it reads, since on Android that leaves the app', async () => {
    const methods = {
      requestPermission: vi.fn(),
      nowPlaying: vi.fn(),
      artwork: vi.fn(),
    };
    for (const permission of ['undetermined', 'denied']) {
      stubModule(methods, permission);
      const nowPlaying = createNowPlaying();
      const refused = new NowPlayingError(
        'permission-denied',
        "The person hasn't allowed the app to read what's playing. requestPermission() asks them.",
      );
      await expect(nowPlaying.current()).rejects.toEqual(refused);
      await expect(nowPlaying.artwork('7')).rejects.toEqual(refused);
      expect(nowPlaying.permission()).toBe(permission);
    }
    for (const method of Object.values(methods)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it('rejects with unavailable on a phone that lets no app read it, and without the module', async () => {
    stubModule({}, 'unsupported');
    const unavailable = { name: 'NowPlayingError', code: 'unavailable' };
    await expect(createNowPlaying().current()).rejects.toMatchObject(
      unavailable,
    );
    vi.stubGlobal('NativeModules', undefined);
    const nowPlaying = createNowPlaying();
    const error = await nowPlaying.current().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(NowPlayingError);
    expect(error).toMatchObject(unavailable);
    await expect(nowPlaying.requestPermission()).resolves.toBe('unsupported');
  });

  it('passes on why the shell failed', async () => {
    stubModule({
      requestPermission: (done: Done) =>
        done({ error: 'failed', message: 'No such screen.' }),
    });
    await expect(createNowPlaying().requestPermission()).rejects.toEqual(
      new NowPlayingError('failed', 'No such screen.'),
    );
  });
});

describe('LynxNowPlaying.current', () => {
  it("resolves with what's on, where it is and the app it's from", async () => {
    stubModule({
      nowPlaying: (done: Done) =>
        done({
          permission: 'granted',
          track: {
            id: '7',
            title: 'Arabesque No. 1',
            artist: 'Debussy',
            album: 'Piano Works',
            duration: 290.5,
          },
          playing: true,
          position: 12.5,
          app: { id: 'com.example.music', name: 'Example Music' },
        }),
    });
    await expect(createNowPlaying().current()).resolves.toEqual({
      id: '7',
      title: 'Arabesque No. 1',
      artist: 'Debussy',
      album: 'Piano Works',
      duration: 290.5,
      playing: true,
      position: 12.5,
      app: { id: 'com.example.music', name: 'Example Music' },
    });
  });

  it("leaves out what the app that plays it doesn't say", async () => {
    let answer: Record<string, unknown> = {
      permission: 'granted',
      track: { id: '8', title: 'News', artist: '', duration: 0 },
      playing: false,
      app: { id: 'com.example.radio' },
    };
    stubModule({ nowPlaying: (done: Done) => done(answer) });
    const nowPlaying = createNowPlaying();
    // toStrictEqual: a field that's there but undefined isn't left out.
    await expect(nowPlaying.current()).resolves.toStrictEqual({
      id: '8',
      title: 'News',
      playing: false,
      app: { id: 'com.example.radio' },
    });
    // The start of a song is a position too.
    answer = { permission: 'granted', track: { id: '9' }, position: 0 };
    await expect(nowPlaying.current()).resolves.toStrictEqual({
      id: '9',
      title: '',
      playing: false,
      position: 0,
      app: { id: '' },
    });
  });

  it('resolves with null when nothing is on', async () => {
    // As iOS answers: with its app, and without a track.
    stubModule({
      nowPlaying: (done: Done) =>
        done({
          permission: 'granted',
          playing: false,
          position: 0,
          app: { id: 'com.apple.Music', name: 'Apple Music' },
        }),
    });
    await expect(createNowPlaying().current()).resolves.toBeNull();
  });
});

describe('LynxNowPlaying.artwork', () => {
  it('resolves with the JPEG and its size, or null without one', async () => {
    const read = vi.fn((options: { id: string }, done: Done) =>
      done({
        permission: 'granted',
        ...(options.id === '7' && {
          base64: btoa('jpeg'),
          width: 600,
          height: 599,
        }),
      }),
    );
    stubModule({ artwork: read });
    const nowPlaying = createNowPlaying();
    const artwork = await nowPlaying.artwork('7');
    expect(read.mock.calls[0]![0]).toEqual({
      id: '7',
      maxDimension: 600,
      quality: 0.85,
    });
    expect(artwork).toMatchObject({ width: 600, height: 599 });
    await expect(artwork!.blob.text()).resolves.toBe('jpeg');
    await expect(
      nowPlaying.artwork('8', { maxDimension: 100, quality: 0 }),
    ).resolves.toBeNull();
    expect(read.mock.calls[1]![0]).toEqual({
      id: '8',
      maxDimension: 100,
      quality: 0,
    });
  });

  it('rejects options out of range, before it reads anything', async () => {
    const permission = vi.fn();
    stubModule({ permission });
    const nowPlaying = createNowPlaying();
    await expect(nowPlaying.artwork('7', { maxDimension: 0 })).rejects.toThrow(
      RangeError,
    );
    expect(permission).not.toHaveBeenCalled();
  });
});
