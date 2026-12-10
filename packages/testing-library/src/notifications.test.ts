/**
 * LynxNotifications under the testing library: the setup gives the
 * environment's background thread an AngularLynxNotifications module, which
 * keeps what the app schedules, and tapNotification() taps one through it as
 * the shells do, so a spec can check what the app does with it.
 */

import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterOutlet } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxNotifications,
  type NotificationsError,
  provideRouter,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import {
  badgeCount,
  deliverNotification,
  pendingNotifications,
  render,
  screen,
  setNotificationPermission,
  tapNotification,
  waitForUpdate,
} from './index.js';
import { installNotificationsModule } from './notifications.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'tea-timer',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Permission: {{ notifications.permission() }}</text>
    <text>Tapped: {{ tapped() }}</text>
    <text>Error: {{ error() }}</text>
  `,
})
class Timer {
  readonly notifications = inject(LynxNotifications);
  readonly tapped = signal('none');
  readonly error = signal('none');

  constructor() {
    this.notifications.taps
      .pipe(takeUntilDestroyed())
      .subscribe((tap) =>
        this.tapped.set(`${tap.id} ${JSON.stringify(tap.data ?? null)}`),
      );
  }

  async run(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (error) {
      this.error.set((error as NotificationsError).code);
    }
  }
}

@Component({
  selector: 'timer-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Timer page</text>`,
})
class TimerPage {}

@Component({
  selector: 'app-shell',
  imports: [LYNX_ELEMENTS, RouterOutlet],
  template: `<view><router-outlet /></view>`,
})
class Shell {}

const timer = async () => {
  const { componentRef } = await render(Timer);
  await settle();
  return componentRef.instance;
};

describe('LynxNotifications under the testing library', () => {
  it('starts undetermined, and the person allows notifications when the app asks', async () => {
    const app = await timer();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();

    await app.run(() => app.notifications.requestPermission());
    await settle();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
  });

  it('lists what the app schedules, until it goes off or is canceled', async () => {
    const app = await timer();
    const at = new Date(Date.UTC(2026, 11, 24, 9));
    await app.run(() =>
      app.notifications.schedule({
        id: 'timer',
        title: 'Time is up',
        body: 'Your tea is ready',
        at,
        channel: 'reminders',
        route: '/timer',
        data: { minutes: 3 },
      }),
    );
    await app.run(() =>
      app.notifications.schedule({
        id: 'daily',
        title: 'Good morning',
        at: { repeats: 'daily', hour: 9 },
      }),
    );
    await app.run(() =>
      app.notifications.schedule({ id: 'gone', title: 'Gone' }),
    );
    // Scheduling asked, and the person allowed it.
    await settle();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
    await app.run(() => app.notifications.cancel('gone'));
    expect(pendingNotifications()).toEqual([
      {
        id: 'timer',
        title: 'Time is up',
        body: 'Your tea is ready',
        at,
        channel: 'reminders',
        route: '/timer',
        data: { minutes: 3 },
      },
      {
        id: 'daily',
        title: 'Good morning',
        at: { repeats: 'daily', hour: 9, minute: 0 },
      },
    ]);

    deliverNotification('timer');
    deliverNotification('daily');
    // One that repeats stays.
    expect(pendingNotifications().map((pending) => pending.id)).toEqual([
      'daily',
    ]);
    expect(() => deliverNotification('timer')).toThrow(
      'the app has no notification "timer" waiting to go off',
    );
  });

  it("hands a tap to the app's handlers, with its data, and takes it out of the shade", async () => {
    const app = await timer();
    await app.run(() =>
      app.notifications.schedule({
        id: 'timer',
        title: 'Time is up',
        data: { minutes: 3 },
      }),
    );
    await app.run(() =>
      app.notifications.schedule({ id: 'plain', title: 'Plain' }),
    );

    // Still waiting: it goes off first.
    tapNotification('timer');
    await settle();
    expect(screen.getByText('Tapped: timer {"minutes":3}')).toBeInTheDocument();
    expect(pendingNotifications().map((pending) => pending.id)).toEqual([
      'plain',
    ]);
    expect(() => tapNotification('timer')).toThrow(
      'no notification "timer" waiting',
    );

    deliverNotification('plain');
    tapNotification('plain');
    await settle();
    expect(screen.getByText('Tapped: plain null')).toBeInTheDocument();
  });

  it("navigates to a tapped notification's route, the tap that starts the app included", async () => {
    const routes = [{ path: 'timer', component: TimerPage }];
    const { componentRef, unmount } = await render(Shell, {
      providers: [provideRouter(routes)],
    });
    await settle();
    const notifications = componentRef.injector.get(LynxNotifications);
    await notifications.schedule({
      id: 'timer',
      title: 'Time is up',
      route: '/timer',
    });
    await notifications.schedule({
      id: 'again',
      title: 'Time is up again',
      route: '/timer',
    });

    tapNotification('timer');
    await settle();
    expect(screen.getByText('Timer page')).toBeInTheDocument();

    // With the app closed, the tap waits for the next one to start.
    unmount();
    tapNotification('again');
    await render(Shell, { providers: [provideRouter(routes)] });
    await settle();
    expect(screen.getByText('Timer page')).toBeInTheDocument();
  });

  it('rejects when the person refused, and when the app has no notifications', async () => {
    setNotificationPermission('denied');
    const app = await timer();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    await app.run(() => app.notifications.requestPermission());
    await app.run(() =>
      app.notifications.schedule({ id: 'timer', title: 'Time is up' }),
    );
    await settle();
    expect(screen.getByText('Error: permission-denied')).toBeInTheDocument();
    expect(pendingNotifications()).toEqual([]);

    setNotificationPermission('unsupported');
    for (const action of [
      () => app.notifications.schedule({ id: 'timer', title: 'Time is up' }),
      () => app.notifications.cancel('timer'),
      () => app.notifications.setBadgeCount(1),
    ]) {
      app.error.set('none');
      await app.run(action);
      await settle();
      expect(screen.getByText('Error: unavailable')).toBeInTheDocument();
    }
  });

  it('lists a replacement where it was scheduled: last', async () => {
    const app = await timer();
    for (const id of ['a', 'b', 'a']) {
      await app.run(() => app.notifications.schedule({ id, title: id }));
    }
    expect(pendingNotifications().map((pending) => pending.id)).toEqual([
      'b',
      'a',
    ]);
  });

  it('goes off without showing once the person has turned notifications off', async () => {
    const app = await timer();
    await app.run(() =>
      app.notifications.schedule({
        id: 'daily',
        title: 'Good morning',
        at: { repeats: 'daily', hour: 9 },
      }),
    );
    await app.run(() =>
      app.notifications.schedule({ id: 'once', title: 'Once' }),
    );
    setNotificationPermission('denied');
    deliverNotification('daily');
    deliverNotification('once');
    expect(pendingNotifications().map((pending) => pending.id)).toEqual([
      'daily',
    ]);
    expect(() => tapNotification('daily')).toThrow(
      'went off without showing, since the app may not post notifications',
    );
  });

  it('keeps the badge the app sets', async () => {
    const app = await timer();
    expect(badgeCount()).toBe(0);
    await app.run(() => app.notifications.setBadgeCount(3));
    expect(badgeCount()).toBe(3);
  });

  // Runs after the earlier tests' reset(), which gives the background thread
  // new globals, and with them a new module.
  it('starts each test with nothing scheduled and no badge', () => {
    expect(pendingNotifications()).toEqual([]);
    expect(badgeCount()).toBe(0);
  });

  it('keeps the modules the thread already has', () => {
    const bridge = {};
    const globals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { bridge },
    };

    installNotificationsModule(globals);

    expect(globals.NativeModules!['bridge']).toBe(bridge);
    expect(globals.NativeModules!['AngularLynxNotifications']).toBeDefined();
  });

  it('says what it needs outside the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      for (const call of [
        () => setNotificationPermission('granted'),
        () => pendingNotifications(),
        () => deliverNotification('a'),
        () => tapNotification('a'),
        () => badgeCount(),
      ]) {
        expect(call).toThrow("needs the testing library's environment");
      }
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });
});
