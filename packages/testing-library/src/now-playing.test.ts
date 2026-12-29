/**
 * LynxNowPlaying in rendered specs.
 *
 * Nothing plays in a spec, so the setup file gives the environment a module
 * that setNowPlayingItem() and setNowPlayingPermission() set. The answers go
 * through the background thread, as the shells' do.
 */

import { Component, inject } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxNowPlaying,
  type NowPlayingError,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  render,
  screen,
  setNowPlayingItem,
  setNowPlayingPermission,
  waitForUpdate,
} from './index.js';

@Component({
  selector: 'playing-card',
  imports: [LYNX_ELEMENTS],
  template: `<text>Permission: {{ nowPlaying.permission() }}</text>`,
})
class PlayingCard {
  static last: PlayingCard;
  readonly nowPlaying = inject(LynxNowPlaying);

  constructor() {
    PlayingCard.last = this;
  }
}

/**
 * The service of a component a spec renders, as an app injects it.
 */
const renderNowPlaying = async () => {
  await render(PlayingCard);
  for (let i = 0; i < 5; i++) await waitForUpdate();
  return PlayingCard.last.nowPlaying;
};

describe('LynxNowPlaying in specs', () => {
  it('starts with nothing playing, and the person allows it once asked', async () => {
    const nowPlaying = await renderNowPlaying();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    await expect(nowPlaying.current()).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(nowPlaying.requestPermission()).resolves.toBe('granted');
    await expect(nowPlaying.requestPermission()).resolves.toBe('granted');
    await expect(nowPlaying.current()).resolves.toBeNull();
    await expect(nowPlaying.artwork('1')).resolves.toBeNull();
  });

  it("reads what's playing, or paused, and nothing once it stops", async () => {
    setNowPlayingPermission('granted');
    setNowPlayingItem({ title: 'Clair de Lune' });
    const nowPlaying = await renderNowPlaying();
    await expect(nowPlaying.current()).resolves.toEqual({
      id: 'Clair de Lune',
      title: 'Clair de Lune',
      duration: 180,
      playing: true,
      position: 0,
      app: { id: 'com.example.music', name: 'Example Music' },
    });
    const item = {
      id: '7',
      title: 'Arabesque No. 1',
      artist: 'Debussy',
      album: 'Piano Works',
      duration: 290,
      playing: false,
      position: 12.5,
      app: { id: 'com.example.radio' },
    };
    setNowPlayingItem(item);
    await expect(nowPlaying.current()).resolves.toEqual(item);
    setNowPlayingItem(null);
    await expect(nowPlaying.current()).resolves.toBeNull();
  });

  it("leaves out what the item says it doesn't know", async () => {
    setNowPlayingPermission('granted');
    setNowPlayingItem({
      title: 'News',
      duration: undefined,
      position: undefined,
    });
    const nowPlaying = await renderNowPlaying();
    await expect(nowPlaying.current()).resolves.toStrictEqual({
      id: 'News',
      title: 'News',
      playing: true,
      app: { id: 'com.example.music', name: 'Example Music' },
    });
  });

  it('gets the artwork of what plays, when it has some', async () => {
    setNowPlayingPermission('granted');
    setNowPlayingItem({ title: 'Now', artwork: 'cover' });
    const nowPlaying = await renderNowPlaying();
    const artwork = await nowPlaying.artwork('Now', { maxDimension: 300 });
    expect(artwork).toMatchObject({ width: 300, height: 300 });
    await expect(artwork!.blob.text()).resolves.toBe('cover');
    await expect(nowPlaying.artwork('Before')).resolves.toBeNull();
    setNowPlayingItem({ title: 'Now' });
    await expect(nowPlaying.artwork('Now')).resolves.toBeNull();
  });

  it("rejects once the person refused, and where the host can't read it", async () => {
    setNowPlayingPermission('denied');
    const nowPlaying = await renderNowPlaying();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    await expect(nowPlaying.requestPermission()).resolves.toBe('denied');
    const code = () =>
      nowPlaying.current().then(
        () => 'read',
        (error: NowPlayingError) => error.code,
      );
    expect(await code()).toBe('permission-denied');
    setNowPlayingPermission('unsupported');
    expect(await code()).toBe('unavailable');
  });
});

describe('without the setup file', () => {
  const globals = globalThis as { lynxTestingEnv?: unknown };
  const environment = globals.lynxTestingEnv;

  afterEach(() => {
    globals.lynxTestingEnv = environment;
  });

  it('says what the helpers need', () => {
    globals.lynxTestingEnv = undefined;
    for (const [name, call] of Object.entries({
      setNowPlayingItem: () => setNowPlayingItem(null),
      setNowPlayingPermission: () => setNowPlayingPermission('denied'),
    })) {
      expect(call).toThrow(`${name}() needs the testing library's environment`);
    }
  });
});
