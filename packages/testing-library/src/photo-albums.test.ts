/**
 * LynxPhotoAlbums in rendered specs.
 *
 * There's no Photos app in a spec, so the setup file gives the environment a
 * photo albums module that setPhotoAlbums() and setPhotoAlbumsPermission()
 * fill. The answers go through the background thread, as the shell's do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxPhotoAlbums,
  type PhotoAlbumsError,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  render,
  screen,
  setPhotoAlbums,
  setPhotoAlbumsPermission,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'photo-albums',
  imports: [LYNX_ELEMENTS],
  template: `<text>Permission: {{ albums.permission() }}</text>`,
})
class Albums {
  static last: Albums;
  readonly albums = inject(LynxPhotoAlbums);
  readonly status = signal('');

  constructor() {
    Albums.last = this;
  }
}

/**
 * The service of a component a spec renders, as an app injects it.
 */
const renderAlbums = async () => {
  await render(Albums);
  await settle();
  return Albums.last.albums;
};

const HOLIDAY = {
  title: 'Holiday',
  photos: [
    { id: 'beach', taken: new Date(2026, 7, 1), content: 'sand' },
    { taken: new Date(2026, 7, 3), width: 1000, height: 500, favorite: true },
  ],
};

describe('LynxPhotoAlbums in specs', () => {
  it('starts with an empty library, and the person allows it when asked', async () => {
    const albums = await renderAlbums();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    await expect(albums.requestPermission()).resolves.toBe('granted');
    await expect(albums.requestPermission()).resolves.toBe('granted');
    await expect(albums.albums()).resolves.toEqual([
      { id: 'recents', title: 'Recents', kind: 'recents', count: 0 },
    ]);
    await expect(albums.photos()).resolves.toEqual([]);
  });

  it('reads the albums in the order iOS does, the whole library first with each photo once', async () => {
    setPhotoAlbums([
      HOLIDAY,
      { id: 'album-1', title: 'Family', kind: 'shared' },
      { title: 'Best', kind: 'favorites', photos: [{ id: 'beach' }] },
    ]);
    const albums = await renderAlbums();
    await expect(albums.albums()).resolves.toEqual([
      { id: 'recents', title: 'Recents', kind: 'recents', count: 2 },
      { id: 'album-3', title: 'Best', kind: 'favorites', count: 1 },
      { id: 'album-2', title: 'Holiday', kind: 'album', count: 2 },
      { id: 'album-1', title: 'Family', kind: 'shared', count: 0 },
    ]);
  });

  it("lists an album's photos or the library's, newest first and those without a date last", async () => {
    setPhotoAlbums([
      HOLIDAY,
      {
        title: 'All photos',
        kind: 'recents',
        photos: [{ screenshot: true }, { id: 'undated' }],
      },
    ]);
    const albums = await renderAlbums();
    const [library] = await albums.albums();
    expect(library).toMatchObject({ title: 'All photos', count: 4 });
    const newest = {
      id: 'photo-1',
      taken: new Date(2026, 7, 3),
      width: 1000,
      height: 500,
      favorite: true,
      screenshot: false,
    };
    await expect(albums.photos({ album: 'album-1' })).resolves.toEqual([
      newest,
      {
        id: 'beach',
        taken: new Date(2026, 7, 1),
        width: 4032,
        height: 3024,
        favorite: false,
        screenshot: false,
      },
    ]);
    const all = await albums.photos();
    expect(all.map(({ id }) => id)).toEqual([
      'photo-1',
      'beach',
      'photo-2',
      'undated',
    ]);
    expect(all[2]!.screenshot).toBe(true);
    await expect(albums.photos({ album: library!.id })).resolves.toEqual(all);
    await expect(albums.photos({ skip: 1, limit: 2 })).resolves.toEqual(
      all.slice(1, 3),
    );
    await expect(albums.photos({ album: 'gone' })).resolves.toEqual([]);
  });

  it('has one record of a photo that several albums have, whichever gives its details', async () => {
    setPhotoAlbums([
      { title: 'Best', kind: 'favorites', photos: [{ id: 'beach' }] },
      HOLIDAY,
      { title: 'Prints', photos: [{ id: 'beach' }] },
    ]);
    const albums = await renderAlbums();
    const all = await albums.photos();
    const beach = all.find(({ id }) => id === 'beach');
    expect(beach!.taken).toEqual(new Date(2026, 7, 1));
    for (const album of ['album-1', 'album-3']) {
      await expect(albums.photos({ album })).resolves.toEqual([beach]);
    }
    const { blob } = await albums.load('beach');
    await expect(blob.text()).resolves.toBe('sand');
  });

  it('puts a photo without a date after one from before 1970', async () => {
    setPhotoAlbums([
      {
        title: 'Scans',
        photos: [{ id: 'undated' }, { id: 'old', taken: new Date(1960, 0, 1) }],
      },
    ]);
    const albums = await renderAlbums();
    const all = await albums.photos();
    expect(all.map(({ id }) => id)).toEqual(['old', 'undated']);
  });

  it("keeps a shared album's photos out of the library, and from an app with limited access", async () => {
    setPhotoAlbums([
      HOLIDAY,
      {
        id: 'family',
        title: 'Family',
        kind: 'shared',
        photos: [{ id: 'gran' }],
      },
    ]);
    const albums = await renderAlbums();
    const [library] = await albums.albums();
    expect(library).toMatchObject({ kind: 'recents', count: 2 });
    await expect(albums.photos()).resolves.toHaveLength(2);
    await expect(albums.photos({ album: 'family' })).resolves.toMatchObject([
      { id: 'gran' },
    ]);
    const { blob } = await albums.load('gran');
    await expect(blob.text()).resolves.toBe('gran');
    setPhotoAlbumsPermission('limited');
    await expect(albums.load('gran')).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(albums.load('beach')).resolves.toBeDefined();
  });

  it("loads a photo's content, scaled down to what the app asks for", async () => {
    setPhotoAlbums([
      HOLIDAY,
      {
        title: 'More',
        photos: [
          { id: 'bytes', width: 10, height: 20, content: Uint8Array.of(1, 2) },
          { id: 'icloud', content: '' },
          { id: 'panorama', width: 4000, height: 1000 },
        ],
      },
    ]);
    const albums = await renderAlbums();
    const beach = await albums.load('beach', { maxDimension: 2016 });
    expect(beach).toMatchObject({ width: 2016, height: 1512 });
    expect(beach.blob.type).toBe('image/jpeg');
    await expect(beach.blob.text()).resolves.toBe('sand');
    // Its id, where the spec gives no content, and never scaled up.
    const { blob } = await albums.load('photo-1');
    await expect(blob.text()).resolves.toBe('photo-1');
    await expect(albums.load('bytes')).resolves.toMatchObject({
      width: 10,
      height: 20,
    });
    // At least a pixel each way, as iOS draws it.
    await expect(
      albums.load('panorama', { maxDimension: 1 }),
    ).resolves.toMatchObject({ width: 1, height: 1 });
    await expect(albums.load('icloud')).rejects.toMatchObject({
      code: 'failed',
    });
    await expect(albums.load('gone')).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('leaves out the albums iOS does with limited access', async () => {
    setPhotoAlbumsPermission('limited');
    setPhotoAlbums([HOLIDAY, { title: 'Favorites', kind: 'favorites' }]);
    const albums = await renderAlbums();
    expect(screen.getByText('Permission: limited')).toBeInTheDocument();
    const read = await albums.albums();
    expect(read.map(({ title }) => title)).toEqual(['Recents', 'Favorites']);
    await expect(albums.photos({ album: 'album-1' })).resolves.toEqual([]);
    await expect(albums.photos()).resolves.toHaveLength(2);
  });

  it('changes what the app may read to what the spec sets, for a person who chooses their photos again', async () => {
    setPhotoAlbumsPermission('limited');
    setPhotoAlbums([HOLIDAY]);
    const albums = await renderAlbums();
    await expect(albums.changeSelection()).resolves.toBe('limited');

    setPhotoAlbumsPermission('granted');
    await expect(albums.changeSelection()).resolves.toBe('granted');
    await settle();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
    await expect(albums.albums()).resolves.toHaveLength(2);
  });

  it('rejects once the person refused, and where the host has no albums', async () => {
    setPhotoAlbumsPermission('denied');
    const albums = await renderAlbums();
    const codes = async () =>
      Promise.all(
        [albums.albums(), albums.photos(), albums.load('photo-1')].map((read) =>
          read.then(
            () => 'read',
            (error: PhotoAlbumsError) => error.code,
          ),
        ),
      );
    expect(await codes()).toEqual(Array(3).fill('permission-denied'));
    setPhotoAlbumsPermission('unsupported');
    expect(await codes()).toEqual(Array(3).fill('unavailable'));
    await expect(albums.requestPermission()).resolves.toBe('unsupported');
    await expect(albums.changeSelection()).resolves.toBe('unsupported');
  });
});

describe('without the setup file', () => {
  const environment = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = environment;
  });

  it('says what the helpers need', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    expect(() => setPhotoAlbums([])).toThrow(
      "setPhotoAlbums() needs the testing library's environment",
    );
    expect(() => setPhotoAlbumsPermission('denied')).toThrow(
      "setPhotoAlbumsPermission() needs the testing library's environment",
    );
  });
});
