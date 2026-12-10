/**
 * LynxAudioPlayer in rendered specs (issue #928).
 *
 * The setup file gives the environment an audio player module whose files
 * setAudioFile() describes, whose tracks play by the clock, and whose lock
 * screen pressRemoteCommand() presses. Calls go through the background
 * thread, as the shells' do.
 */

import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LYNX_ELEMENTS, LynxAudioPlayer } from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  audioPlayback,
  failAudioPlayback,
  fireEvent,
  interruptAudioPlayback,
  pressRemoteCommand,
  render,
  screen,
  setAudioFile,
  waitForUpdate,
} from './index.js';
import { installAudioPlayerModule } from './audio-player.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

const EPISODES = [
  {
    url: 'https://example.com/episode-1.mp3',
    title: 'Episode 1',
    artist: 'The Angular Show',
    album: 'Season 2',
    artwork: 'https://example.com/cover.jpg',
  },
  { url: 'https://example.com/episode-2.mp3', title: 'Episode 2' },
];

@Component({
  selector: 'podcast-player',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="open(0)"><text>Play 1</text></view>
    <view (bindtap)="player.pause()"><text>Pause</text></view>
    <view (bindtap)="player.seek(30)"><text>Skip</text></view>
    <view (bindtap)="player.stop()"><text>Stop</text></view>
    <text>State: {{ player.state() }}</text>
    <text>At: {{ player.position() }} of {{ player.duration() }}</text>
    <text>Now: {{ player.track()?.title ?? 'nothing' }}</text>
    <text>{{ status() }}</text>
  `,
})
class PodcastPlayer {
  readonly player = inject(LynxAudioPlayer);
  readonly index = signal(0);
  readonly status = signal('Ready');

  constructor() {
    this.player
      .remoteCommands('next')
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this.open(this.index() + 1));
  }

  async open(index: number) {
    this.index.set(index);
    try {
      await this.player.load(EPISODES[index]!);
      await this.player.play();
    } catch (error) {
      this.status.set(`Failed: ${(error as { code: string }).code}`);
    }
  }
}

/**
 * Fakes the clock the track plays by, and the interval the module sends its
 * position on, but not the frames change detection waits for, so the view
 * still catches up by itself.
 */
const useFakeClock = () =>
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });

afterEach(() => {
  vi.useRealTimers();
});

describe('the fake audio player', () => {
  it('loads and plays a track, moving it on with the clock', async () => {
    useFakeClock();
    await render(PodcastPlayer);
    expect(audioPlayback()).toBeUndefined();
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    expect(screen.getByText('State: playing')).toBeInTheDocument();
    expect(screen.getByText('Now: Episode 1')).toBeInTheDocument();
    expect(audioPlayback()).toEqual({
      state: 'playing',
      position: 0,
      duration: 60,
      track: EPISODES[0],
      remoteCommands: ['next'],
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(screen.getByText('At: 10 of 60')).toBeInTheDocument();
    expect(audioPlayback()?.position).toBe(10);
  });

  it('pauses, seeks and stops', async () => {
    useFakeClock();
    await render(PodcastPlayer);
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    fireEvent.tap(screen.getByText('Pause'));
    await settle();
    expect(screen.getByText('State: paused')).toBeInTheDocument();
    expect(audioPlayback()?.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(audioPlayback()?.position).toBe(5);
    fireEvent.tap(screen.getByText('Skip'));
    await settle();
    expect(screen.getByText('At: 30 of 60')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Stop'));
    await settle();
    expect(screen.getByText('State: idle')).toBeInTheDocument();
    expect(audioPlayback()).toBeUndefined();
  });

  it('seeks while playing, and plays on from there', async () => {
    useFakeClock();
    await render(PodcastPlayer);
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    fireEvent.tap(screen.getByText('Skip'));
    await settle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(audioPlayback()?.position).toBe(32);
  });

  it('ends at the end, and plays again from the start', async () => {
    useFakeClock();
    setAudioFile(EPISODES[0]!.url, { duration: 3 });
    const { componentRef } = await render(PodcastPlayer);
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    await vi.advanceTimersByTimeAsync(4_000);
    await settle();
    expect(screen.getByText('State: ended')).toBeInTheDocument();
    expect(screen.getByText('At: 3 of 3')).toBeInTheDocument();
    // Pausing an ended track leaves it ended.
    fireEvent.tap(screen.getByText('Pause'));
    await settle();
    expect(audioPlayback()?.state).toBe('ended');
    await componentRef.instance.player.play();
    await settle();
    expect(screen.getByText('State: playing')).toBeInTheDocument();
    expect(audioPlayback()).toMatchObject({ state: 'playing', position: 0 });
  });

  it("takes the track's own duration when the spec doesn't say", async () => {
    const { player } = (await render(PodcastPlayer)).componentRef.instance;
    await player.load({ ...EPISODES[1]!, duration: 90 });
    expect(player.duration()).toBe(90);
    expect(audioPlayback()?.track).toEqual(EPISODES[1]);
  });

  it("rejects a load with the file's error", async () => {
    setAudioFile(EPISODES[0]!.url, { error: 'network' });
    await render(PodcastPlayer);
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    expect(screen.getByText('Failed: network')).toBeInTheDocument();
    expect(screen.getByText('State: error')).toBeInTheDocument();
    expect(audioPlayback()).toBeUndefined();
  });

  describe('the lock screen', () => {
    it('sends next to the handler the app added', async () => {
      await render(PodcastPlayer);
      fireEvent.tap(screen.getByText('Play 1'));
      await settle();
      pressRemoteCommand('next');
      await settle();
      expect(screen.getByText('Now: Episode 2')).toBeInTheDocument();
      expect(audioPlayback()?.track.title).toBe('Episode 2');
    });

    it('acts on the player for play, pause and the slider', async () => {
      useFakeClock();
      await render(PodcastPlayer);
      fireEvent.tap(screen.getByText('Play 1'));
      await settle();
      pressRemoteCommand('pause');
      await settle();
      expect(screen.getByText('State: paused')).toBeInTheDocument();
      pressRemoteCommand('seek', 45);
      await settle();
      expect(screen.getByText('At: 45 of 60')).toBeInTheDocument();
      pressRemoteCommand('seek');
      await settle();
      expect(screen.getByText('At: 0 of 60')).toBeInTheDocument();
      pressRemoteCommand('play');
      await settle();
      expect(screen.getByText('State: playing')).toBeInTheDocument();
      // Play again while it plays: nothing changes.
      pressRemoteCommand('play');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(audioPlayback()?.position).toBe(1);
    });

    it('hands the slider to a subscriber the app added, at the position it was moved to', async () => {
      const { player } = (await render(PodcastPlayer)).componentRef.instance;
      const seek = vi.fn();
      player.remoteCommands('seek').subscribe(seek);
      await player.load(EPISODES[0]!);
      await settle();
      pressRemoteCommand('seek', 12);
      await settle();
      expect(seek).toHaveBeenCalledWith(12);
      pressRemoteCommand('seek');
      await settle();
      expect(seek).toHaveBeenLastCalledWith(0);
    });

    it("has no previous button while the app doesn't take it", async () => {
      await render(PodcastPlayer);
      fireEvent.tap(screen.getByText('Play 1'));
      await settle();
      expect(() => pressRemoteCommand('previous')).toThrow(
        "The lock screen has no previous button: the app doesn't subscribe to remoteCommands('previous').",
      );
    });

    it('shows nothing with nothing loaded', async () => {
      await render(PodcastPlayer);
      expect(() => pressRemoteCommand('play')).toThrow(
        "pressRemoteCommand('play') needs a loaded track: the lock screen shows nothing without one.",
      );
    });
  });

  it('pauses for a phone call, and does nothing without a track playing', async () => {
    await render(PodcastPlayer);
    interruptAudioPlayback();
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    interruptAudioPlayback();
    await settle();
    expect(screen.getByText('State: paused')).toBeInTheDocument();
    interruptAudioPlayback();
    expect(audioPlayback()?.state).toBe('paused');
  });

  it('fails the track as a dropped connection does', async () => {
    const { player } = (await render(PodcastPlayer)).componentRef.instance;
    failAudioPlayback();
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    failAudioPlayback();
    await settle();
    expect(screen.getByText('State: error')).toBeInTheDocument();
    expect(player.error()).toMatchObject({
      code: 'network',
      message: 'The connection dropped.',
    });
    failAudioPlayback('unsupported-format', 'Bad frame');
    await settle();
    expect(player.error()).toMatchObject({
      code: 'unsupported-format',
      message: 'Bad frame',
    });
  });

  it("keeps a failed track's error until a new load, as a phone does", async () => {
    const { player } = (await render(PodcastPlayer)).componentRef.instance;
    await player.load(EPISODES[0]!);
    await player.play();
    failAudioPlayback('network', 'Gone');
    await settle();
    await expect(player.play()).rejects.toMatchObject({
      code: 'network',
      message: 'Gone',
    });
    // A pause, a seek or the lock screen's Play report nothing over the
    // error.
    player.pause();
    player.seek(5);
    pressRemoteCommand('play');
    await settle();
    expect(player.state()).toBe('error');
    await player.load(EPISODES[0]!);
    await player.play();
    expect(player.state()).toBe('playing');
  });

  it('refuses play() with nothing loaded', async () => {
    await render(PodcastPlayer);
    const module = (globalThis as any).lynxTestingEnv.backgroundThread
      .globalThis.NativeModules.AngularLynxAudioPlayer;
    const answers: object[] = [];
    module.play((answer: object) => answers.push(answer));
    module.pause((answer: object) => answers.push(answer));
    module.seek({}, (answer: object) => answers.push(answer));
    expect(answers).toEqual([
      { error: 'failed', message: 'Nothing is loaded to play.' },
      {},
      {},
    ]);
  });

  it('takes no commands from an answer without a list', async () => {
    const { player } = (await render(PodcastPlayer)).componentRef.instance;
    await player.load(EPISODES[0]!);
    expect(audioPlayback()?.remoteCommands).toEqual(['next']);
    const module = (globalThis as any).lynxTestingEnv.backgroundThread
      .globalThis.NativeModules.AngularLynxAudioPlayer;
    module.setRemoteCommands({}, () => {});
    expect(audioPlayback()?.remoteCommands).toEqual([]);
  });

  it('stops its clock once a later test has a module of its own', async () => {
    useFakeClock();
    await render(PodcastPlayer);
    fireEvent.tap(screen.getByText('Play 1'));
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    installAudioPlayerModule(
      (globalThis as any).lynxTestingEnv.backgroundThread.globalThis,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    // The old module's interval cleared itself at its next tick.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('needs the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    const modules = env.backgroundThread.globalThis.NativeModules;
    env.backgroundThread.globalThis.NativeModules = {};
    try {
      expect(() => audioPlayback()).toThrow(
        "audioPlayback() needs the testing library's environment, which its setup file installs.",
      );
    } finally {
      env.backgroundThread.globalThis.NativeModules = modules;
    }
  });
});
