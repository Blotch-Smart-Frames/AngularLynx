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
import { LynxPhotoAlbums, PhotoAlbumsError } from './photo-albums';

type Done = (answer: Record<string, unknown>) => void;

const active = signal(true);

/**
 * A new service, in a fresh injector: each reads the permission as it's
 * made, as an app's does.
 */
const createAlbums = () => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
      { provide: ErrorHandler, useValue: { handleError: () => {} } },
    ],
  });
  const albums = TestBed.inject(LynxPhotoAlbums);
  TestBed.tick();
  return albums;
};

/**
 * Lets the calls to the background thread, and what follows them, settle.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Stands in for the shell's AngularLynxPhotoAlbums module, as the background
 * thread sees it.
 */
const stubModule = (methods: Record<string, unknown>) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxPhotoAlbums: {
      permission: (done: Done) => done({ permission: 'undetermined' }),
      ...methods,
    },
  });
};

/**
 * A host without the module, such as an app without the permission.
 */
const stubNoModule = () => {
  vi.stubGlobal('NativeModules', undefined);
};

/**
 * The web preview, which `pageWindow()` tells by its platform. A module is
 * there too, to show that nothing in the page is asked.
 */
const stubWebPreview = () => {
  const albums = vi.fn();
  stubModule({ permission: albums, requestPermission: albums, albums });
  vi.stubGlobal('SystemInfo', { platform: 'web' });
  return albums;
};

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(PhotoAlbumsError);
  const { code, message } = error as PhotoAlbumsError;
  return { code, message };
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  active.set(true);
  vi.unstubAllGlobals();
});

describe('LynxPhotoAlbums.permission', () => {
  it('reads the permission as the service is made, and again as the app comes back', async () => {
    let permission = 'undetermined';
    stubModule({ permission: (done: Done) => done({ permission }) });
    const albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('undetermined');

    permission = 'granted';
    active.set(false);
    TestBed.tick();
    await settle();
    expect(albums.permission()).toBe('undetermined');
    active.set(true);
    TestBed.tick();
    await settle();
    expect(albums.permission()).toBe('granted');
  });

  it("is unsupported without the module or when it fails, and calls a permission it doesn't know denied", async () => {
    stubNoModule();
    let albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('unsupported');

    stubModule({ permission: (done: Done) => done({ error: 'failed' }) });
    albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('unsupported');

    stubModule({ permission: (done: Done) => done({ permission: 'maybe' }) });
    albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('denied');
  });

  it('is denied when the module answers nothing', async () => {
    stubModule({ permission: (done: (answer?: unknown) => void) => done() });
    const albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('denied');
  });

  it("isn't overwritten by a read that started before an answer", async () => {
    let finishRead: Done | undefined;
    stubModule({
      permission: (done: Done) => {
        finishRead = done;
      },
      requestPermission: (done: Done) => done({ permission: 'granted' }),
    });
    const albums = createAlbums();
    await vi.waitFor(() => expect(finishRead).toBeDefined());
    await expect(albums.requestPermission()).resolves.toBe('granted');
    finishRead!({ permission: 'undetermined' });
    await settle();
    expect(albums.permission()).toBe('granted');
  });
});

describe('LynxPhotoAlbums.requestPermission', () => {
  it('resolves with what the person answered', async () => {
    stubModule({
      requestPermission: (done: Done) => done({ permission: 'denied' }),
    });
    const albums = createAlbums();
    await expect(albums.requestPermission()).resolves.toBe('denied');
    expect(albums.permission()).toBe('denied');
  });

  it('resolves unsupported where the host has no module', async () => {
    stubNoModule();
    await expect(createAlbums().requestPermission()).resolves.toBe(
      'unsupported',
    );
  });
});

describe('LynxPhotoAlbums.changeSelection', () => {
  it('has the shell open its screen, and resolves with what the person allowed', async () => {
    const changeSelection = vi.fn((done: Done) =>
      done({ permission: 'granted' }),
    );
    stubModule({
      permission: (done: Done) => done({ permission: 'limited' }),
      changeSelection,
    });
    const albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('limited');

    await expect(albums.changeSelection()).resolves.toBe('granted');
    expect(changeSelection).toHaveBeenCalledOnce();
    expect(albums.permission()).toBe('granted');
  });

  it("rejects with the module's error when it can't open one", async () => {
    stubModule({
      permission: (done: Done) => done({ permission: 'limited' }),
      changeSelection: (done: Done) =>
        done({ error: 'failed', message: 'Another prompt is open.' }),
    });
    const albums = createAlbums();
    await expect(rejection(albums.changeSelection())).resolves.toEqual({
      code: 'failed',
      message: 'Another prompt is open.',
    });
    expect(albums.permission()).toBe('limited');
  });

  it('keeps the permission in a shell ejected before it had the call', async () => {
    const limited = (done: Done) => done({ permission: 'limited' });
    stubModule({ permission: limited, requestPermission: limited });
    const albums = createAlbums();
    await expect(albums.changeSelection()).resolves.toBe('limited');
    expect(albums.permission()).toBe('limited');
  });

  it('asks nothing in such a shell of a person who was never asked', async () => {
    const requestPermission = vi.fn((done: Done) =>
      done({ permission: 'granted' }),
    );
    stubModule({
      permission: (done: Done) => done({ permission: 'undetermined' }),
      requestPermission,
    });
    const albums = createAlbums();
    await expect(albums.changeSelection()).resolves.toBe('undetermined');
    expect(albums.permission()).toBe('undetermined');
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('resolves unsupported where the host has no module', async () => {
    stubNoModule();
    await expect(createAlbums().changeSelection()).resolves.toBe('unsupported');
  });
});

describe('LynxPhotoAlbums.albums', () => {
  it("resolves with the albums, leaving out any without an id and reading a kind it doesn't know as an album", async () => {
    stubModule({
      albums: (done: Done) =>
        done({
          permission: 'limited',
          albums: [
            { id: 'a', title: 'Recents', kind: 'recents', count: 12 },
            { id: 'b', kind: 'odd' },
            { title: 'No id' },
          ],
        }),
    });
    const albums = createAlbums();
    await expect(albums.albums()).resolves.toEqual([
      { id: 'a', title: 'Recents', kind: 'recents', count: 12 },
      { id: 'b', title: '', kind: 'album', count: 0 },
    ]);
    expect(albums.permission()).toBe('limited');
  });

  it("rejects with the module's error, and reads the permission again", async () => {
    stubModule({
      permission: (done: Done) => done({ permission: 'denied' }),
      albums: (done: Done) =>
        done({ error: 'permission-denied', message: 'Refused.' }),
    });
    const albums = createAlbums();
    await expect(rejection(albums.albums())).resolves.toEqual({
      code: 'permission-denied',
      message: 'Refused.',
    });
    expect(albums.permission()).toBe('denied');
  });

  it("calls an error it doesn't know failed, with its own words for it", async () => {
    stubModule({ albums: (done: Done) => done({ error: 'odd' }) });
    await expect(rejection(createAlbums().albums())).resolves.toEqual({
      code: 'failed',
      message: "The photos couldn't be read.",
    });
  });

  it('rejects with unavailable where the host has no module, and says how an Android app gets it', async () => {
    stubNoModule();
    const albums = createAlbums();
    await expect(rejection(albums.albums())).resolves.toEqual({
      code: 'unavailable',
      message: expect.stringContaining('"android": true') as string,
    });
    expect(albums.permission()).toBe('unsupported');
  });
});

describe('LynxPhotoAlbums.photos', () => {
  it('reads the newest hundred of the library, or what the options say', async () => {
    const read = vi.fn((_options: unknown, done: Done) =>
      done({ permission: 'granted' }),
    );
    stubModule({ photos: read });
    const albums = createAlbums();
    await expect(albums.photos()).resolves.toEqual([]);
    expect(read.mock.calls[0]![0]).toEqual({ limit: 100, skip: 0 });
    await albums.photos({ album: 'a', limit: 5, skip: 10 });
    expect(read.mock.calls[1]![0]).toEqual({ album: 'a', limit: 5, skip: 10 });
  });

  it('resolves with what the phone says of each, leaving out any without an id', async () => {
    const taken = new Date(2026, 7, 1, 9, 30);
    stubModule({
      photos: (_options: unknown, done: Done) =>
        done({
          permission: 'granted',
          photos: [
            {
              id: '1',
              taken: taken.getTime(),
              width: 4032,
              height: 3024,
              favorite: true,
              screenshot: true,
            },
            { id: '2', taken: 'once' },
            { width: 1 },
          ],
        }),
    });
    await expect(createAlbums().photos()).resolves.toEqual([
      {
        id: '1',
        taken,
        width: 4032,
        height: 3024,
        favorite: true,
        screenshot: true,
      },
      { id: '2', width: 0, height: 0, favorite: false, screenshot: false },
    ]);
  });

  it("rejects a limit or a skip that isn't a whole number, without asking", async () => {
    const photos = vi.fn();
    stubModule({ photos });
    const albums = createAlbums();
    for (const options of [
      { limit: 0 },
      { limit: 1.5 },
      { limit: Infinity },
      { skip: -1 },
      { skip: NaN },
    ]) {
      await expect(albums.photos(options)).rejects.toThrow(RangeError);
    }
    expect(photos).not.toHaveBeenCalled();
  });
});

describe('LynxPhotoAlbums.load', () => {
  it('brings the main thread’s Blob, which an app that loads photos needn’t name', async () => {
    // An app's main thread has a Blob only where a module names it
    // (network/enable.ts), and Node always has one.
    vi.stubGlobal('Blob', undefined);
    stubModule({
      load: (_options: unknown, done: Done) =>
        done({ permission: 'granted', base64: btoa('jpeg') }),
    });
    const image = await createAlbums().load('1');
    expect(globalThis.Blob).toBe(LynxBlob);
    expect(image!.blob).toBeInstanceOf(LynxBlob);
  });

  it("resolves with the photo's JPEG and its size", async () => {
    const load = vi.fn((_options: unknown, done: Done) =>
      done({
        permission: 'granted',
        base64: btoa('jpeg'),
        width: 640,
        height: 480,
      }),
    );
    stubModule({ load });
    const albums = createAlbums();
    const { blob, width, height } = await albums.load('1');
    expect(load.mock.calls[0]![0]).toEqual({
      id: '1',
      maxDimension: 2048,
      quality: 0.85,
    });
    expect({ width, height, type: blob.type }).toEqual({
      width: 640,
      height: 480,
      type: 'image/jpeg',
    });
    await expect(blob.text()).resolves.toBe('jpeg');
    await albums.load('1', { maxDimension: 640, quality: 1 });
    expect(load.mock.calls[1]![0]).toEqual({
      id: '1',
      maxDimension: 640,
      quality: 1,
    });
  });

  it("rejects with the module's error, and with failed for an answer without an image", async () => {
    stubModule({
      load: (_options: unknown, done: Done) => done({ error: 'not-found' }),
    });
    await expect(rejection(createAlbums().load('1'))).resolves.toEqual({
      code: 'not-found',
      message: "The photo isn't in the library anymore.",
    });
    stubModule({
      load: (_options: unknown, done: Done) => done({ permission: 'granted' }),
    });
    await expect(rejection(createAlbums().load('1'))).resolves.toMatchObject({
      code: 'failed',
    });
  });

  it('rejects options out of range, without asking', async () => {
    const load = vi.fn();
    stubModule({ load });
    const albums = createAlbums();
    for (const options of [
      { maxDimension: 0 },
      { maxDimension: 10.5 },
      { quality: -0.1 },
      { quality: 1.1 },
      { quality: NaN },
    ]) {
      await expect(albums.load('1', options)).rejects.toThrow(RangeError);
    }
    expect(load).not.toHaveBeenCalled();
  });
});

describe('LynxPhotoAlbums in the web preview', () => {
  it('is unsupported, and asks nothing', async () => {
    const asked = stubWebPreview();
    const albums = createAlbums();
    await settle();
    expect(albums.permission()).toBe('unsupported');
    await expect(albums.requestPermission()).resolves.toBe('unsupported');
    await expect(rejection(albums.albums())).resolves.toMatchObject({
      code: 'unavailable',
    });
    expect(asked).not.toHaveBeenCalled();
  });
});
