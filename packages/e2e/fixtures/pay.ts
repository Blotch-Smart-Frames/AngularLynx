import { Component, inject, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxNativeModule, LynxPay } from '@blotch/angular-lynx';

/**
 * LynxPay and `<pay-button>`, which native/pay.yaml checks in the app's own
 * builds: they have both because the harness sets angular.json's `pay`
 * (addPay in src/scaffold.ts).
 *
 * "Pay" shows what availability() answers once the page opens: `ready`,
 * `setupNeeded` or `unsupported`, which depends on the phone. It's
 * `unsupported` without the native module too, so "module" shows whether the
 * module itself answers: `here`, or `missing` in a shell without it, as in
 * Lynx Explorer.
 *
 * Below it is the platform's own button. "Pressed" counts its taps, and
 * nothing opens the payment sheet, whose contents depend on the account the
 * phone is signed in to. The button lies on a magenta view of its size, with
 * a cyan one half as wide beside it, so the flow's screenshot shows whether
 * anything was drawn: payButtonDrawn in src/native/maestro.ts compares the
 * two colors. "Turned on" turns the button off and on again, with
 * `user-interaction-enabled`, which only Lynx knows of: the platform's button
 * takes the press all the same.
 *
 * The page is a panel at the top of the screen, for the flow's Tab on Android,
 * which must reach the button before the counter page's text field. That
 * field opens the on-screen keyboard, which would cover the lines the flow
 * reads. Android's Tab goes through the views of the page's root in order of
 * their left edges, and the narrower first of two that share one. So the
 * panel starts at the left edge, is narrower than the screen, and is a view
 * of its own (`flatten`): `position: fixed` puts it in the root, beside the
 * counter page's scroll view. Even with a keyboard open, it stays in sight.
 *
 * Opened from the storage page's "Pay": that page already fills CI's 320x640
 * Android emulator screen below the counter page.
 */
@Component({
  selector: 'app-pay',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      [flatten]="false"
      style="position: fixed; top: 64px; left: 0; width: 280px; padding: 8px 16px; background-color: white;"
    >
      <text flatten="false">Pay: {{ pay() }}, module {{ module() }}</text>
      <text flatten="false" style="margin-top: 8px;"
        >Pressed: {{ pressed() }}</text
      >
      <view style="display: flex; flex-direction: row; margin-top: 8px;">
        <view style="width: 152px; height: 48px; background-color: #ff00ff;">
          <pay-button
            type="buy"
            style="width: 152px; height: 48px;"
            [user-interaction-enabled]="on()"
            (bindtap)="press()"
          />
        </view>
        <view
          style="margin-left: 8px; width: 76px; height: 48px; background-color: #00ffff;"
        ></view>
      </view>
      <text
        flatten="false"
        style="margin-top: 8px; padding: 12px;"
        (bindtap)="on.set(!on())"
        >Turned {{ on() ? 'on' : 'off' }}</text
      >
    </view>
  `,
})
export class PayRoute {
  readonly pay = signal('…');
  readonly module = signal('…');
  readonly pressed = signal(0);
  readonly on = signal(true);

  constructor() {
    void inject(LynxPay)
      .availability()
      .then((availability) => this.pay.set(availability));
    const module = inject(LynxNativeModule).getNativeModule(
      'AngularLynxPay',
    ) as { availability(done: () => void): Promise<unknown> } | undefined;
    module
      ?.availability(() => this.module.set('here'))
      .catch(() => this.module.set('missing'));
  }

  press(): void {
    this.pressed.update((presses) => presses + 1);
  }
}
