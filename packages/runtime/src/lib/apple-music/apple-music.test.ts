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
import { LynxBlob } from '../network/blob';
import { LynxAppState } from '../app-state/app-state';
import { AppleMusicError, LynxAppleMusic } from './apple-music';

type Done = (answer: Record<string, unknown>) => void;

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does. How it asks is PersonalData's, which the specs of
 * LynxReminders and LynxPhotoAlbums cover.
 */
const createMusic = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active: signal(true) } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  return TestBed.inject(LynxAppleMusic);
};

/**
 * Stands in for the shell's AngularLynxAppleMusic module, as the background
 * thread sees it.
 */
const stubModule = (methods: Record<string, unknown>) => {
  vi.stubGlobal('NativeModules', { AngularLynxAppleMusic: methods });
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('LynxAppleMusic', () => {
  it('asks for the permission, which the signal then has', async () => {
    stubModule({
      requestPermission: (done: Done) => done({ permission: 'granted' }),
    });
    const music = createMusic();
    expect(music.permission()).toBe('undetermined');
    await expect(music.requestPermission()).resolves.toBe('granted');
    expect(music.permission()).toBe('granted');
  });

  it('rejects with an AppleMusicError, unavailable where the host has no module', async () => {
    stubModule({
      nowPlaying: (done: Done) => done({ error: 'permission-denied' }),
    });
    await expect(createMusic().nowPlaying()).rejects.toEqual(
      new AppleMusicError(
        'permission-denied',
        "The person didn't allow the app their music.",
      ),
    );
    vi.stubGlobal('NativeModules', undefined);
    const error = await createMusic()
      .nowPlaying()
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AppleMusicError);
    expect(error).toMatchObject({
      name: 'AppleMusicError',
      code: 'unavailable',
    });
  });
});

describe('LynxAppleMusic.nowPlaying', () => {
  it("resolves with the song and where it is, or null when there's none", async () => {
    const track = {
      id: '7',
      title: 'Arabesque No. 1',
      artist: 'Debussy',
      album: 'Piano Works',
      duration: 290.5,
      storeId: '42',
    };
    let answer: Record<string, unknown> = {
      permission: 'granted',
      track,
      playing: true,
      position: 12.5,
    };
    stubModule({ nowPlaying: (done: Done) => done(answer) });
    const music = createMusic();
    await expect(music.nowPlaying()).resolves.toEqual({
      track,
      playing: true,
      position: 12.5,
    });
    answer = { permission: 'granted', track: { id: '8', artist: '' } };
    await expect(music.nowPlaying()).resolves.toEqual({
      track: { id: '8', title: '', duration: 0 },
      playing: false,
      position: 0,
    });
    answer = { permission: 'granted', playing: false, position: 0 };
    await expect(music.nowPlaying()).resolves.toBeNull();
  });
});

describe('LynxAppleMusic.recentlyPlayed', () => {
  it("reads 25 songs, or the limit, leaving out one that doesn't say when", async () => {
    const lastPlayed = new Date(2026, 11, 24, 20);
    const read = vi.fn((_options: unknown, done: Done) =>
      done({
        permission: 'granted',
        tracks: [
          {
            id: '7',
            title: 'Arabesque No. 1',
            duration: 290,
            lastPlayed: lastPlayed.getTime(),
            playCount: 3,
          },
          { id: '8', title: 'Never' },
          { title: 'No id', lastPlayed: 1 },
        ],
      }),
    );
    stubModule({ recentlyPlayed: read });
    const music = createMusic();
    await expect(music.recentlyPlayed()).resolves.toEqual([
      {
        id: '7',
        title: 'Arabesque No. 1',
        duration: 290,
        lastPlayed,
        playCount: 3,
      },
    ]);
    expect(read.mock.calls[0]![0]).toEqual({ limit: 25 });
    await music.recentlyPlayed({ limit: 3 });
    expect(read.mock.calls[1]![0]).toEqual({ limit: 3 });
    await expect(music.recentlyPlayed({ limit: 0 })).rejects.toThrow(
      RangeError,
    );
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('LynxAppleMusic.artwork', () => {
  it('brings the main thread’s Blob, which an app that shows artwork needn’t name', async () => {
    // An app's main thread has a Blob only where a module names it
    // (network/enable.ts), and Node always has one.
    vi.stubGlobal('Blob', undefined);
    stubModule({
      artwork: (_options: unknown, done: Done) =>
        done({ permission: 'granted', base64: btoa('jpeg') }),
    });
    const image = await createMusic().artwork('7');
    expect(globalThis.Blob).toBe(LynxBlob);
    expect(image!.blob).toBeInstanceOf(LynxBlob);
  });

  it("resolves with the song's JPEG and its size, or null without one", async () => {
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
    const music = createMusic();
    const artwork = await music.artwork('7');
    expect(read.mock.calls[0]![0]).toEqual({
      id: '7',
      maxDimension: 600,
      quality: 0.85,
    });
    expect(artwork).toMatchObject({ width: 600, height: 599 });
    expect(artwork!.blob.type).toBe('image/jpeg');
    await expect(artwork!.blob.text()).resolves.toBe('jpeg');
    await expect(
      music.artwork('8', { maxDimension: 100, quality: 0 }),
    ).resolves.toBeNull();
    expect(read.mock.calls[1]![0]).toEqual({
      id: '8',
      maxDimension: 100,
      quality: 0,
    });
  });

  it('rejects options out of range, without asking', async () => {
    const artwork = vi.fn();
    stubModule({ artwork });
    const music = createMusic();
    for (const options of [
      { maxDimension: 0 },
      { quality: -0.1 },
      { quality: 1.1 },
      { quality: NaN },
    ]) {
      await expect(music.artwork('7', options)).rejects.toThrow(RangeError);
    }
    expect(artwork).not.toHaveBeenCalled();
  });
});
