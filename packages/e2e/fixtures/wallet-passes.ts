import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxWalletPasses,
  WalletPassError,
} from '@blotch/angular-lynx';

/**
 * LynxWalletPasses and the platform's `<add-to-wallet-button>`, which the app
 * has because the harness turns on angular.json's `walletPasses`.
 *
 * "Passes" shows what canAdd() found: `yes` or `no` once the shell's module
 * has answered, and never `…`. "Taps" counts what the button sent, which must
 * be one for one press. Each press offers a pass no server signed, a file
 * that isn't a `.pkpass` and text that isn't a token, and "Pass" shows how
 * that ended: `invalid`, from PassKit itself on iOS, or `unavailable` where
 * canAdd() is false, as on an emulator without Google Wallet. No sheet opens
 * either way: CI has no pass a company signed, and no Google Account.
 *
 * It covers the screen, like fonts.ts, and is opened from the places page's
 * "Open passes". The button is far enough from the top for a tap to miss the
 * status bar on CI's small Android screen.
 */
@Component({
  selector: 'app-wallet-passes',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Passes: {{ passes() }}</text>
      <text flatten="false" style="margin-top: 8px;">Taps: {{ taps() }}</text>
      <text flatten="false" style="margin-top: 8px;">Pass: {{ pass() }}</text>
      <add-to-wallet-button
        style="margin-top: 32px; width: 280px; height: 48px;"
        (bindtap)="offer()"
      />
      <add-to-wallet-button
        button-style="black-outline"
        style="margin-top: 32px; width: 180px; height: 48px;"
      />
    </view>
  `,
})
export class WalletPassesRoute {
  readonly #wallet = inject(LynxWalletPasses);
  readonly passes = signal('…');
  readonly taps = signal(0);
  readonly pass = signal('tap');

  constructor() {
    void this.#wallet
      .canAdd()
      .then((canAdd) => this.passes.set(canAdd ? 'yes' : 'no'));
  }

  offer(): void {
    this.taps.update((taps) => taps + 1);
    this.pass.set('…');
    this.#wallet
      .add({
        ios: () => new Blob(['not a pass'], { type: 'text/plain' }),
        android: () => 'not a token',
      })
      .then(
        (result) => this.pass.set(result),
        (error: unknown) =>
          this.pass.set(
            error instanceof WalletPassError ? error.code : String(error),
          ),
      );
  }
}
