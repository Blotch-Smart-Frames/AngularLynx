/**
 * LynxPushNotifications under the testing library: the setup gives the
 * environment's background thread an AngularLynxPush module, whose token
 * setPushToken() sets, and receivePush() and tapPush() send pushes through
 * it as the shells do, so a spec can check what the app does with them.
 */

import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterOutlet } from '@angular/router';
import {
  LYNX_ELEMENTS,
  LynxPushNotifications,
  type NotificationsError,
  provideRouter,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import {
  receivePush,
  render,
  screen,
  setNotificationPermission,
  setPushToken,
  tapPush,
  waitForUpdate,
} from './index.js';
import { installPushModule } from './push-notifications.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'chat-inbox',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Token: {{ push.token() ?? 'none' }}</text>
    <text>Latest: {{ latest() }}</text>
    <text>Tapped: {{ tapped() }}</text>
    <text>Error: {{ error() }}</text>
  `,
})
class Inbox {
  readonly push = inject(LynxPushNotifications);
  readonly latest = signal('none');
  readonly tapped = signal('none');
  readonly error = signal('none');

  constructor() {
    this.push.messages
      .pipe(takeUntilDestroyed())
      .subscribe((message) =>
        this.latest.set(
          `${message.title} ${message.body} ${message.route} ${JSON.stringify(message.data)}`,
        ),
      );
    this.push.taps
      .pipe(takeUntilDestroyed())
      .subscribe((tap) =>
        this.tapped.set(`${tap.id} ${JSON.stringify(tap.data)}`),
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
  selector: 'chat-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Chat page</text>`,
})
class ChatPage {}

@Component({
  selector: 'app-shell',
  imports: [LYNX_ELEMENTS, RouterOutlet],
  template: `<view><router-outlet /></view>`,
})
class Shell {}

const inbox = async () => {
  const { componentRef } = await render(Inbox);
  await settle();
  return componentRef.instance;
};

describe('LynxPushNotifications under the testing library', () => {
  it('registers with the fake token once the person allows notifications', async () => {
    const app = await inbox();
    expect(screen.getByText('Token: none')).toBeInTheDocument();

    await app.run(() => app.push.register());
    await settle();
    expect(screen.getByText('Token: fake-push-token')).toBeInTheDocument();

    await app.run(() => app.push.unregister());
    await settle();
    expect(screen.getByText('Token: none')).toBeInTheDocument();
  });

  it('registers with the token a spec sets, and follows a new one while registered', async () => {
    setPushToken('first');
    const app = await inbox();
    await app.run(() => app.push.register());
    await settle();
    expect(screen.getByText('Token: first')).toBeInTheDocument();

    setPushToken('rotated');
    await settle();
    expect(screen.getByText('Token: rotated')).toBeInTheDocument();
  });

  it("rejects when the platform gives no token, or the person doesn't allow notifications", async () => {
    setPushToken(null);
    const app = await inbox();
    await app.run(() => app.push.register());
    await settle();
    expect(screen.getByText('Error: failed')).toBeInTheDocument();

    setPushToken('back');
    setNotificationPermission('denied');
    await app.run(() => app.push.register());
    await settle();
    expect(screen.getByText('Error: permission-denied')).toBeInTheDocument();
    expect(screen.getByText('Token: none')).toBeInTheDocument();
  });

  it('hands a push that arrives to the messages, with its route apart', async () => {
    await inbox();
    receivePush({
      title: 'Ana',
      body: 'Lunch?',
      data: { route: '/chats/7', chat: '7' },
    });
    expect(
      await screen.findByText('Latest: Ana Lunch? /chats/7 {"chat":"7"}'),
    ).toBeInTheDocument();

    receivePush({ id: 'quiet' });
    expect(
      await screen.findByText('Latest: undefined undefined undefined {}'),
    ).toBeInTheDocument();
  });

  it("hands a tapped push to the app's taps, with its data", async () => {
    await inbox();
    tapPush({ id: 'p1', title: 'Ana', data: { chat: '7' } });
    expect(
      await screen.findByText('Tapped: p1 {"chat":"7"}'),
    ).toBeInTheDocument();
    tapPush({});
    expect(await screen.findByText('Tapped: push-1 {}')).toBeInTheDocument();
  });

  it("navigates to a tapped push's route, the tap that starts the app included", async () => {
    tapPush({ data: { route: '/chat' } });
    await render(Shell, {
      providers: [provideRouter([{ path: 'chat', component: ChatPage }])],
    });
    expect(await screen.findByText('Chat page')).toBeInTheDocument();
  });

  it('keeps the modules the thread already has', () => {
    const other = {};
    const globals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installPushModule(globals);
    expect(globals.NativeModules?.['Other']).toBe(other);
    expect(globals.NativeModules?.['AngularLynxPush']).toBeDefined();
  });

  it('says what it needs outside the environment, or without the notifications fake', () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      for (const call of [
        () => setPushToken('x'),
        () => receivePush({}),
        () => tapPush({}),
      ]) {
        expect(call).toThrow("needs the testing library's environment");
      }
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }

    const modules = env.backgroundThread.globalThis.NativeModules;
    const notifications = modules.AngularLynxNotifications;
    delete modules.AngularLynxNotifications;
    try {
      expect(() => tapPush({})).toThrow('notifications fake');
    } finally {
      modules.AngularLynxNotifications = notifications;
    }
  });
});
