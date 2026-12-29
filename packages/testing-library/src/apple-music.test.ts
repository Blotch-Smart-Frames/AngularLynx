/**
 * LynxAppleMusic in rendered specs.
 *
 * There's no Music app in a spec, so the setup file gives the environment a
 * music module that setNowPlaying(), setPlayedTracks() and
 * setAppleMusicPermission() fill. The answers go through the background
 * thread, as the shell's do.
 */

import { Component, inject } from '@angular/core';
import {
  type AppleMusicError,
  LYNX_ELEMENTS,
  LynxAppleMusic,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  render,
  screen,
  setAppleMusicPermission,
  setNowPlaying,
  setPlayedTracks,
  waitForUpdate,
} from './index.js';

@Component({
  selector: 'song-card',
  imports: [LYNX_ELEMENTS],
  template: `<text>Permission: {{ music.permission() }}</text>`,
})
class SongCard {
  static last: SongCard;
  readonly music = inject(LynxAppleMusic);

  constructor() {
    SongCard.last = this;
  }
}

/**
 * The service of a component a spec renders, as an app injects it.
 */
const renderMusic = async () => {
  await render(SongCard);
  for (let i = 0; i < 5; i++) await waitForUpdate();
  return SongCard.last.music;
};

describe('LynxAppleMusic in specs', () => {
  it('starts with nothing playing or played, and the person allows it when asked', async () => {
    const music = await renderMusic();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    await expect(music.requestPermission()).resolves.toBe('granted');
    await expect(music.requestPermission()).resolves.toBe('granted');
    await expect(music.nowPlaying()).resolves.toBeNull();
    await expect(music.recentlyPlayed()).resolves.toEqual([]);
    await expect(music.artwork('1')).resolves.toBeNull();
  });

  it("reads what's playing, or paused, and nothing once it stops", async () => {
    setNowPlaying({ title: 'Clair de Lune', artwork: 'moon' });
    const music = await renderMusic();
    await expect(music.nowPlaying()).resolves.toEqual({
      track: { id: 'Clair de Lune', title: 'Clair de Lune', duration: 180 },
      playing: true,
      position: 0,
    });
    const track = {
      id: '7',
      title: 'Arabesque No. 1',
      artist: 'Debussy',
      album: 'Piano Works',
      duration: 290,
      storeId: '42',
    };
    setNowPlaying(track, { playing: false, position: 12.5 });
    await expect(music.nowPlaying()).resolves.toEqual({
      track,
      playing: false,
      position: 12.5,
    });
    setNowPlaying(null);
    await expect(music.nowPlaying()).resolves.toBeNull();
  });

  it('reads the songs played last, the latest first', async () => {
    const early = new Date(2026, 11, 23);
    const late = new Date(2026, 11, 24);
    setPlayedTracks([
      { title: 'First', lastPlayed: early },
      { title: 'Second', lastPlayed: late, playCount: 9, duration: 60 },
    ]);
    const music = await renderMusic();
    const second = {
      id: 'Second',
      title: 'Second',
      duration: 60,
      lastPlayed: late,
      playCount: 9,
    };
    await expect(music.recentlyPlayed()).resolves.toEqual([
      second,
      {
        id: 'First',
        title: 'First',
        duration: 180,
        lastPlayed: early,
        playCount: 1,
      },
    ]);
    await expect(music.recentlyPlayed({ limit: 1 })).resolves.toEqual([second]);
  });

  it('gets the artwork of a song that has some, playing or in the library', async () => {
    setNowPlaying({ title: 'Now', artwork: 'cover' });
    setPlayedTracks([
      { title: 'Now', lastPlayed: new Date(2026, 11, 24) },
      {
        title: 'Then',
        lastPlayed: new Date(2026, 11, 23),
        artwork: Uint8Array.of(1, 2, 3),
      },
      { title: 'Bare', lastPlayed: new Date(2026, 11, 22) },
    ]);
    const music = await renderMusic();
    const now = await music.artwork('Now', { maxDimension: 300 });
    expect(now).toMatchObject({ width: 300, height: 300 });
    await expect(now!.blob.text()).resolves.toBe('cover');
    const then = await music.artwork('Then');
    expect(then!.blob.size).toBe(3);
    await expect(music.artwork('Bare')).resolves.toBeNull();
  });

  it("rejects once the person refused, and where the host can't read the music", async () => {
    setAppleMusicPermission('denied');
    const music = await renderMusic();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    const codes = async () =>
      Promise.all(
        [music.nowPlaying(), music.recentlyPlayed(), music.artwork('1')].map(
          (read) =>
            read.then(
              () => 'read',
              (error: AppleMusicError) => error.code,
            ),
        ),
      );
    expect(await codes()).toEqual(Array(3).fill('permission-denied'));
    setAppleMusicPermission('unsupported');
    expect(await codes()).toEqual(Array(3).fill('unavailable'));
  });
});

describe('without the setup file', () => {
  const environment = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = environment;
  });

  it('says what the helpers need', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    for (const [name, call] of Object.entries({
      setAppleMusicPermission: () => setAppleMusicPermission('denied'),
      setNowPlaying: () => setNowPlaying(null),
      setPlayedTracks: () => setPlayedTracks([]),
    })) {
      expect(call).toThrow(`${name}() needs the testing library's environment`);
    }
  });
});
