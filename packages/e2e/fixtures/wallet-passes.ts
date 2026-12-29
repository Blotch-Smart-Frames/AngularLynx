import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxNativeModule,
  LynxWalletPasses,
  WalletPassError,
} from '@blotch/angular-lynx';

/**
 * LynxWalletPasses and the platform's `<add-to-wallet-button>`, which the app
 * has because the harness turns on angular.json's `walletPasses`.
 *
 * "Passes" shows what canAdd() found. It's `no` without the native module as
 * well as on an emulator without Google Wallet, so "module" shows whether the
 * module itself answers: `here`, or `missing`. "Taps" counts what the buttons
 * sent: one for each press of the first, and none for the second, which
 * `user-interaction-enabled` turns off. Apple's button doesn't know of that,
 * and hears the touch.
 *
 * Each press offers something that isn't a pass, and "Pass" shows how that
 * ended: `unavailable` where canAdd() is false, and `invalid` elsewhere. On
 * iOS that's PassKit's answer about the file. On Android it's the runtime's,
 * which sees that the text isn't a token and never calls the shell, so an
 * emulator with Google Wallet opens no sheet that would wait for a person. A
 * text that looked like a token would open one: only Google can check it.
 *
 * It covers the screen, like fonts.ts, and is opened from the places page's
 * "Open passes". The button is far enough from the top for a tap to miss the
 * status bar on CI's small Android screen.
 *
 * The page is a view of its own (`flatten`), at the left edge and a little
 * narrower than that screen, for the flow's Tab on Android. Tab goes through
 * the views in the root by their left edges, and the narrower first of two
 * that share one. As wide as the screen, this page would come after the
 * counter page under it, whose text field opens the on-screen keyboard over
 * the buttons.
 */
@Component({
  selector: 'app-wallet-passes',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      [flatten]="false"
      style="position: fixed; top: 0; left: 0; width: 312px; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Passes: {{ passes() }}, module {{ module() }}</text>
      <text flatten="false" style="margin-top: 8px;">Taps: {{ taps() }}</text>
      <text flatten="false" style="margin-top: 8px;">Pass: {{ pass() }}</text>
      <add-to-wallet-button
        style="margin-top: 32px; width: 280px; height: 48px;"
        (bindtap)="offer()"
      />
      <add-to-wallet-button
        [user-interaction-enabled]="false"
        style="margin-top: 32px; width: 240px; height: 48px;"
        (bindtap)="offer()"
      />
    </view>
  `,
})
export class WalletPassesRoute {
  readonly #wallet = inject(LynxWalletPasses);
  readonly passes = signal('…');
  readonly module = signal('…');
  readonly taps = signal(0);
  readonly pass = signal('tap');

  constructor() {
    void this.#wallet
      .canAdd()
      .then((canAdd) => this.passes.set(canAdd ? 'yes' : 'no'));
    const module = inject(LynxNativeModule).getNativeModule(
      'AngularLynxWalletPasses',
    ) as { availability(done: () => void): Promise<unknown> } | undefined;
    module
      ?.availability(() => this.module.set('here'))
      .catch(() => this.module.set('missing'));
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
