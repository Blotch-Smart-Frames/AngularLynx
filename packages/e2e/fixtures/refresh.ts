import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxAppState,
  LynxBackgroundRefresh,
} from '@blotch/angular-lynx';
import { firstValueFrom } from 'rxjs';

/**
 * What the app does in a background refresh, which its config gives
 * provideBackgroundRefresh() (addBackgroundRefresh in src/scaffold.ts): a
 * request that says where it ran: in the app's page on the screen, in that
 * page out of sight, or in the app the shell starts without a screen when
 * it's closed. The harness reads it in the server's log
 * (src/native/background-refresh.ts), since nothing on the screen can show
 * the last two.
 */
export const refreshInBackground = async (): Promise<void> => {
  const http = inject(HttpClient);
  const { headless } = lynx.__globalProps as { headless?: boolean };
  const page = inject(LynxAppState).active() ? 'screen' : 'hidden';
  await firstValueFrom(
    http.get(
      `http://localhost:3210/e2e-echo?refresh=${headless ? 'closed' : page}`,
    ),
  );
};

/**
 * LynxBackgroundRefresh, which the app has because the harness turns on
 * angular.json's `backgroundRefresh`. The page turns the refreshes on as it
 * opens, and "Refresh" shows its status: `available` once the shell's module
 * has answered, and `unsupported` without one, as in Lynx Explorer.
 *
 * It covers the screen, like fonts.ts, and is opened from the places page's
 * "Open refresh". The harness opens it with the app's own link,
 * `angularlynx-e2e://refresh`. "Open watch" opens watch.ts, and "Open weather"
 * weather.ts, for which the places page has no room.
 */
@Component({
  selector: 'app-refresh',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Refresh: {{ refresh.status() }}</text>
      <text flatten="false" style="margin-top: 16px;" routerLink="/watch"
        >Open watch</text
      >
      <text flatten="false" style="margin-top: 16px;" routerLink="/weather"
        >Open weather</text
      >
    </view>
  `,
})
export class RefreshRoute {
  readonly refresh = inject(LynxBackgroundRefresh);

  constructor() {
    void this.refresh.start();
  }
}
