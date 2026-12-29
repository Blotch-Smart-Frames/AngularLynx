import { HttpClient } from '@angular/common/http';
import { Component, effect, inject, signal } from '@angular/core';
import {
  type GamesError,
  LYNX_ELEMENTS,
  LynxGames,
} from '@blotch/angular-lynx';
import { firstValueFrom } from 'rxjs';

/**
 * LynxGames, without an account to sign in with. Once the phone has said
 * who's playing, the page reports a score to a leaderboard angular.json
 * doesn't have, which only the shell's module knows (`unknown-id`), and an
 * achievement it does have, which needs a player (`signed-out`).
 *
 * "Games" shows the status and the two codes, or `missing` in an app without
 * the module, as in Lynx Explorer. The harness reads the same from the
 * request the page makes, in the server's log (src/native/games.ts): the
 * phone's own sign-in screen may cover the page.
 *
 * The app the flows run doesn't have the module either, since that screen
 * would cover their pages too. compile-features.ts builds one that does, and
 * the harness opens this page in it with the app's link,
 * `angularlynx-e2e://games`.
 */
@Component({
  selector: 'app-games',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Games: {{ shown() }}</text>
    </view>
  `,
})
export class GamesRoute {
  readonly #games = inject(LynxGames);
  readonly #http = inject(HttpClient);
  readonly shown = signal('…');
  #isReported = false;

  constructor() {
    effect(() => {
      const status = this.#games.status();
      if (status === 'starting' || this.#isReported) return;
      this.#isReported = true;
      void this.#report(status);
    });
  }

  async #report(status: string): Promise<void> {
    const codeOf = (call: Promise<void>) =>
      call.then(
        () => 'none',
        (error: GamesError) => error.code,
      );
    const unknown = await codeOf(
      this.#games.submitScore('not-in-angular-json', 1),
    );
    // Not for someone who is signed in, on a developer's own simulator.
    const known =
      status === 'signed-in'
        ? 'skipped'
        : await codeOf(this.#games.unlockAchievement('first-win'));
    this.shown.set(
      unknown === 'unavailable' ? 'missing' : `${status}, ${unknown}, ${known}`,
    );
    await firstValueFrom(
      this.#http.get(
        `http://localhost:3210/e2e-echo?games=${status}&unknown=${unknown}&known=${known}`,
      ),
    );
  }
}
