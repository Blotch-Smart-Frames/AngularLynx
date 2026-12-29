import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxNativeModule,
  LynxWatchApp,
  WatchAppError,
} from '@blotch/angular-lynx';

/**
 * LynxWatchApp, which the app has because the harness turns on angular.json's
 * `watchApp`. CI's devices have no watch, so nothing is sent or received here:
 *
 * - "Watch" shows the status, and what send() rejected with, which is the
 *   same word: `Watch: no-watch, sent: no-watch`.
 * - "Watch module" is `there` once the shell's module has said that no message
 *   waits, and `missing` in an app without it. The status can't tell the two
 *   apart on an Android phone that has no Wear OS app, where it's
 *   `unavailable` too.
 *
 * It covers the screen, like fonts.ts, and is opened from the refresh page's
 * "Open watch".
 */
@Component({
  selector: 'app-watch',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false"
        >Watch: {{ watch.status() }}, sent: {{ sent() }}</text
      >
      <text flatten="false" style="margin-top: 8px;"
        >Watch module: {{ module() }}</text
      >
    </view>
  `,
})
export class WatchRoute {
  readonly watch = inject(LynxWatchApp);
  readonly sent = signal('…');
  readonly module = signal('…');

  constructor() {
    this.watch.send({ from: 'the phone' }).then(
      () => this.sent.set('yes'),
      (error: unknown) =>
        this.sent.set(
          error instanceof WatchAppError ? error.code : String(error),
        ),
    );
    const module = inject(LynxNativeModule).getNativeModule(
      'AngularLynxWatchApp',
    ) as
      | {
          messages(
            without: string[],
            done: (answer: { messages: unknown[] }) => void,
          ): Promise<unknown>;
        }
      | undefined;
    module
      ?.messages([], ({ messages }) =>
        this.module.set(messages.length === 0 ? 'there' : 'with messages'),
      )
      .catch(() => this.module.set('missing'));
  }
}
