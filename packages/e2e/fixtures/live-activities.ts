import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LiveActivityError,
  LynxLiveActivities,
  LynxNotifications,
} from '@blotch/angular-lynx';

/**
 * How a call ended, for the page.
 */
const ending = (call: Promise<unknown>, worked: string): Promise<string> =>
  call.then(
    () => worked,
    (error: unknown) =>
      error instanceof LiveActivityError ? error.code : String(error),
  );

/**
 * LynxLiveActivities, which the app has because the harness puts two kinds in
 * angular.json's `liveActivities` (addLiveActivities in src/scaffold.ts):
 * `timer`, which looks plain, and `delivery`, whose Swift is in
 * live-activities/delivery.
 *
 * "Status" shows whether the phone lets the app show one, and a tap asks the
 * person first when they haven't said, which only Android 13 and later need.
 * "Running" shows the kinds that are on the phone, also those from before the
 * app was closed: a tap starts a timer, or ends what's running. "Order" shows a
 * delivery, changes it and ends it: `shown, true, ended`. "Mistakes" starts a
 * kind that isn't in angular.json, and a delivery whose `values` its Swift
 * can't read, which only iOS can tell: `unknown-kind, invalid-values` there,
 * and `unknown-kind, shown` on Android. "Gone" counts what onGone() heard,
 * which is none as long as nobody dismisses one.
 *
 * Without the module, as in Lynx Explorer, "Status" shows `unavailable`.
 *
 * It covers the screen, like fonts.ts, and is opened from the widgets page's
 * "Open activities".
 */
@Component({
  selector: 'app-live-activities',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false" (bindtap)="ask()">Status: {{ status() }}</text>
      <text flatten="false" style="margin-top: 16px;" (bindtap)="toggle()"
        >Running: {{ running() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="deliver()"
        >Order: {{ order() }}</text
      >
      <text flatten="false" style="margin-top: 16px;" (bindtap)="mistake()"
        >Mistakes: {{ mistakes() }}</text
      >
      <text flatten="false" style="margin-top: 16px;">Gone: {{ gone() }}</text>
    </view>
  `,
})
export class LiveActivitiesRoute {
  readonly #activities = inject(LynxLiveActivities);
  readonly #notifications = inject(LynxNotifications);
  readonly status = signal('…');
  readonly running = signal('…');
  readonly order = signal('tap');
  readonly mistakes = signal('tap');
  readonly gone = signal(0);

  constructor() {
    this.#activities.onGone(() => this.gone.update((count) => count + 1));
    void this.#readStatus();
    void this.#readRunning();
  }

  async ask(): Promise<void> {
    const { state } = await this.#activities.status();
    this.status.set('…');
    if (state === 'ask') await this.#notifications.requestPermission();
    await this.#readStatus();
  }

  async toggle(): Promise<void> {
    this.running.set('…');
    const running = await this.#activities.running();
    if (running.length === 0) {
      const started = await ending(
        this.#activities.start('timer', {
          title: 'Pasta',
          text: 'Nine minutes from now',
          endsAt: new Date(Date.now() + 9 * 60_000),
          route: '/live-activities',
        }),
        '',
      );
      if (started !== '') return this.running.set(started);
    }
    for (const activity of running) await activity.end({ remove: 'now' });
    await this.#readRunning();
  }

  async deliver(): Promise<void> {
    this.order.set('…');
    try {
      const delivery = await this.#activities.start('delivery', {
        title: 'Your order is on its way',
        progress: 0.4,
        values: { driver: 'Sam', stops: 3 },
      });
      const isShown = await delivery.update({
        title: 'Your order is near',
        shortText: '5 min',
        progress: 0.8,
        values: { driver: 'Sam', stops: 1 },
      });
      const ended = await ending(delivery.end({ remove: 'now' }), 'ended');
      this.order.set(`shown, ${isShown}, ${ended}`);
    } catch (error) {
      this.order.set(
        error instanceof LiveActivityError
          ? `${error.code}: ${error.message}`
          : String(error),
      );
    }
  }

  async mistake(): Promise<void> {
    this.mistakes.set('…');
    const title = 'A mistake';
    const unknown = await ending(
      this.#activities.start('not-in-angular-json', { title }),
      'shown',
    );
    const wrong = await ending(
      this.#activities
        .start('delivery', { title, values: { driver: 'Sam', stops: 'three' } })
        .then((delivery) => delivery.end({ remove: 'now' })),
      'shown',
    );
    this.mistakes.set(`${unknown}, ${wrong}`);
  }

  async #readStatus(): Promise<void> {
    this.status.set((await this.#activities.status()).state);
  }

  async #readRunning(): Promise<void> {
    this.running.set(
      await this.#activities.running().then(
        (running) => running.map(({ kind }) => kind).join(', ') || 'none',
        (error: unknown) =>
          error instanceof LiveActivityError ? error.code : String(error),
      ),
    );
  }
}
