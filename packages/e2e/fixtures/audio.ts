import {
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AudioPlayerError,
  AudioRecorderError,
  type AudioRecording,
  LYNX_ELEMENTS,
  LynxAppState,
  LynxAudioPlayer,
  LynxAudioRecorder,
} from '@blotch/angular-lynx';
import { environment } from '../environments/environment';

/**
 * How long "Away" waits, once the app is back, for a status from the shell
 * that moves the position: a track that's paused sends none, so it reads
 * the position at this limit instead, and a playing one that sent none
 * reads `no status in 3s`.
 */
const AWAY_LIMIT_MS = 3000;

/**
 * LynxAudioPlayer (issue #928), which native/play-audio.yaml checks. "Play"
 * loads the static server's 20-second tone (fixtures/audio.m4a, at
 * environment.audioUrl) and plays it, and its line follows the player: its
 * state and its position in whole seconds, such as `Play: playing 3s`, or
 * the AudioPlayerError's code. Lynx Explorer has no module: `unavailable`.
 *
 * "Away" says how far the track moved while the app was off the screen, and
 * what it was doing on its return, such as `Away: 6s playing`: the harness
 * sets angular.json's `backgroundAudio` (addBackgroundAudio in
 * src/scaffold.ts), so the track plays on in the background. Without it, the
 * shells pause it as the app leaves, and it reads `Away: 0s paused`.
 *
 * "Rec away" records with LynxAudioRecorder (issue #1038), and its line
 * follows the recording's state while native/record-away.yaml spends six
 * seconds on the home screen: the harness sets angular.json's
 * `backgroundRecording` (addMicrophone in src/scaffold.ts), so it still
 * reads `recording` once the app is back. Without it, the shells pause it
 * as the app leaves, and it reads `paused`. Tapping it again stops it,
 * deletes the clip, and shows how long it was, such as
 * `Rec away: 8012ms deleted`, or the AudioRecorderError's code. No
 * maxDuration: one the shell ends while the app is away leaves nothing to
 * tell a recording that went on from one that stopped in time.
 *
 * A page of its own, opened from the contacts page's "Open audio": the pages
 * under the counter page fill CI's 320x640 Android emulator screen. "Open
 * places" and "Open socket", beside "Stop audio", open places.ts and
 * websocket.ts, for the same reason, and so do "Open albums" and "Open
 * synced", below them, photo-albums.ts and synced-storage.ts.
 */
@Component({
  selector: 'app-audio',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <text flatten="false" style="margin-top: 16px;" (bindtap)="play()"
      >Play: {{ playing() }}</text
    >
    <text flatten="false" style="margin-top: 8px;">Away: {{ away() }}</text>
    <text flatten="false" style="margin-top: 8px;" (bindtap)="recordAway()"
      >Rec away: {{ recordedAway() }}</text
    >
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="stop()">Stop audio</text>
      <text flatten="false" style="margin-left: 16px;" routerLink="/places"
        >Open places</text
      >
      <text flatten="false" style="margin-left: 16px;" routerLink="/websocket"
        >Open socket</text
      >
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" routerLink="/photo-albums">Open albums</text>
      <text
        flatten="false"
        style="margin-left: 16px;"
        routerLink="/synced-storage"
        >Open synced</text
      >
    </view>
  `,
})
export class AudioRoute {
  readonly #player = inject(LynxAudioPlayer);
  readonly #started = signal(false);
  readonly #failure = signal('');
  readonly playing = computed(() => {
    if (this.#failure()) return this.#failure();
    if (!this.#started()) return 'tap';
    return `${this.#player.state()} ${Math.floor(this.#player.position())}s`;
  });
  readonly away = signal('none');
  /** Where the track was when the app left the screen. */
  #left?: number;
  readonly #recorder = inject(LynxAudioRecorder);
  /** "Rec away"'s recording, until a tap stops it. */
  readonly #awayRecording = signal<AudioRecording | undefined>(undefined);
  /** What "Rec away" shows without a recording: how the last one went. */
  readonly #awayResult = signal('tap');
  readonly recordedAway = computed(
    () => this.#awayRecording()?.state() ?? this.#awayResult(),
  );

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      const active = appState.active();
      untracked(() => {
        if (!this.#started()) return;
        if (!active) {
          this.#left = this.#player.position();
        } else if (this.#left !== undefined) {
          const left = this.#left;
          const back = this.#player.position();
          const since = Date.now();
          // The position the app came back to can be from before it left,
          // when a status sent while it was away arrives only now: wait for
          // one that moves it, or the limit.
          const check = setInterval(() => {
            if (
              this.#player.position() === back &&
              Date.now() - since < AWAY_LIMIT_MS
            ) {
              return;
            }
            clearInterval(check);
            // A playing track sends four statuses a second: none in the
            // limit is a failure of its own, not a position to report.
            if (
              this.#player.position() === back &&
              this.#player.state() === 'playing'
            ) {
              this.away.set(`no status in ${AWAY_LIMIT_MS / 1000}s`);
              return;
            }
            const moved = Math.round(this.#player.position() - left);
            this.away.set(`${moved}s ${this.#player.state()}`);
          }, 100);
        }
      });
    });
  }

  async play(): Promise<void> {
    this.#started.set(true);
    this.#failure.set('');
    try {
      await this.#player.load({
        url: environment.audioUrl,
        title: 'E2E tone',
        artist: 'AngularLynx',
        duration: 20,
      });
      await this.#player.play();
    } catch (error) {
      this.#failure.set(
        error instanceof AudioPlayerError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }

  stop(): void {
    this.#player.stop();
    this.#started.set(false);
  }

  /**
   * Starts "Rec away"'s recording, with the notification Android shows
   * while it records in the background, or stops the one that's open and
   * shows its clip's length (see the class's doc).
   */
  async recordAway(): Promise<void> {
    const open = this.#awayRecording();
    this.#awayRecording.set(undefined);
    this.#awayResult.set('…');
    try {
      if (open) {
        const clip = await open.stop();
        await clip.delete();
        this.#awayResult.set(`${clip.durationMs}ms deleted`);
        return;
      }
      this.#awayRecording.set(
        await this.#recorder.start({
          notification: {
            title: 'E2E recording',
            text: 'Records through the home screen',
          },
        }),
      );
    } catch (error) {
      this.#awayResult.set(
        error instanceof AudioRecorderError
          ? `${error.code}, ${error.message}`
          : (error as Error).message,
      );
    }
  }
}
