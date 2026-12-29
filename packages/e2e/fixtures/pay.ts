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
 * two colors.
 *
 * "Promo code" is where the flow starts from to reach the button with a
 * keyboard's Tab. It doesn't open the on-screen keyboard, which would cover
 * the button.
 *
 * A page of its own, opened from the storage page's "Pay": the storage page
 * already fills CI's 320x640 Android emulator screen below the counter page.
 */
@Component({
  selector: 'app-pay',
  imports: [LYNX_ELEMENTS],
  template: `
    <text flatten="false" style="margin-top: 16px;"
      >Pay: {{ pay() }}, module {{ module() }}</text
    >
    <view
      style="display: flex; flex-direction: row; align-items: center; margin-top: 8px;"
    >
      <input
        accessibility-label="Promo code"
        [show-soft-input-on-focus]="false"
        style="width: 100px; height: 28px; border-width: 1px; border-color: #999999;"
      />
      <text flatten="false" style="margin-left: 16px;"
        >Pressed: {{ pressed() }}</text
      >
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <view style="width: 152px; height: 48px; background-color: #ff00ff;">
        <pay-button
          type="buy"
          style="width: 152px; height: 48px;"
          (bindtap)="press()"
        />
      </view>
      <view
        style="margin-left: 8px; width: 76px; height: 48px; background-color: #00ffff;"
      ></view>
    </view>
  `,
})
export class PayRoute {
  readonly pay = signal('…');
  readonly module = signal('…');
  readonly pressed = signal(0);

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
