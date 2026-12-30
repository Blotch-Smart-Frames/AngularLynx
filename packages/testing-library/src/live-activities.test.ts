/**
 * LynxLiveActivities under the testing library: the setup gives the
 * environment's background thread an AngularLynxLiveActivities module, which
 * keeps what each activity shows for shownLiveActivities(). Calls go through
 * the background thread, as they do to the shells' module.
 */

import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import {
  LYNX_ELEMENTS,
  type LiveActivityGone,
  LynxLiveActivities,
  provideRouter,
} from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dismissLiveActivity,
  expireLiveActivity,
  render,
  screen,
  setAppState,
  setLiveActivitiesError,
  setLiveActivitiesStatus,
  shownLiveActivities,
  tapLiveActivity,
  waitForUpdate,
} from './index.js';
import { installLiveActivitiesModule } from './live-activities.js';

const HOUR = 60 * 60_000;

@Component({
  selector: 'home-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Home</text>`,
})
class Home {}

@Component({
  selector: 'timer-page',
  imports: [LYNX_ELEMENTS],
  template: `<text>Timer</text>`,
})
class Timer {}

@Component({
  selector: 'app-root',
  imports: [LYNX_ELEMENTS, RouterOutlet],
  template: `<router-outlet />`,
})
class App {}

const code = (call: Promise<unknown>) =>
  call.then(
    () => 'worked',
    (error: { code?: string }) => error.code,
  );

const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

describe('LynxLiveActivities under the testing library', () => {
  let activities: LynxLiveActivities;

  beforeEach(async () => {
    const { componentRef } = await render(App, {
      providers: [
        provideRouter([
          { path: '', component: Home },
          { path: 'timer', component: Timer },
        ]),
      ],
    });
    activities = componentRef.injector.get(LynxLiveActivities);
    await settle();
  });

  afterEach(() => vi.useRealTimers());

  const gone = () => {
    const heard: LiveActivityGone[] = [];
    activities.onGone((activity) => heard.push(activity));
    return heard;
  };

  it('shows what the app starts and changes', async () => {
    expect(shownLiveActivities()).toEqual([]);
    const endsAt = new Date(Date.UTC(2030, 0, 1));
    const timer = await activities.start('timer', {
      title: 'Pasta',
      endsAt,
      route: '/timer',
    });
    const order = await activities.start('delivery', { title: 'Sam' });
    expect(shownLiveActivities()).toEqual([
      {
        id: timer.id,
        kind: 'timer',
        route: '/timer',
        title: 'Pasta',
        endsAt,
        isEnded: false,
      },
      { id: order.id, kind: 'delivery', title: 'Sam', isEnded: false },
    ]);
    const all = {
      title: 'Sam is near',
      text: 'Two more stops',
      shortText: '5 min',
      progress: 0.8,
      values: { stops: 2 },
    };
    expect(await order.update(all)).toBe(true);
    expect(shownLiveActivities()[1]).toEqual({
      id: order.id,
      kind: 'delivery',
      ...all,
      isEnded: false,
    });
    expect(await activities.running()).toEqual([timer, order]);
  });

  it('leaves one that has ended until the phone takes it off', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1) });
    const [later, now, soon, tooLate] = await Promise.all(
      ['Later', 'Now', 'Soon', 'Too late'].map((title) =>
        activities.start('timer', { title }),
      ),
    );
    await later!.end({ title: 'Done' });
    await now!.end({ remove: 'now' });
    await soon!.end({ remove: new Date(Date.now() + HOUR) });
    await tooLate!.end({ remove: new Date(Date.now() + 9 * HOUR) });
    expect(await activities.running()).toEqual([]);
    expect(await later!.update({ title: 'Again' })).toBe(false);
    await later!.end({ title: 'Twice' });

    const shown = () =>
      shownLiveActivities().map(({ title, isEnded }) => [title, isEnded]);
    expect(shown()).toEqual([
      ['Done', true],
      ['Soon', true],
      ['Too late', true],
    ]);
    vi.setSystemTime(Date.now() + HOUR);
    expect(shown()).toEqual([
      ['Done', true],
      ['Too late', true],
    ]);
    vi.setSystemTime(Date.now() + 3 * HOUR);
    expect(shown()).toEqual([]);
  });

  it('tells the app of a dismissal, and shows it no more', async () => {
    const heard = gone();
    const timer = await activities.start('timer', {
      title: 'Pasta',
      route: '/timer',
    });
    dismissLiveActivity(timer.id);
    await settle();
    expect(heard).toEqual([
      { id: timer.id, kind: 'timer', route: '/timer', reason: 'dismissed' },
    ]);
    expect(await timer.update({ title: 'Rice' })).toBe(false);
    expect(shownLiveActivities()).toEqual([]);
  });

  it("tells it nothing of one it has ended that's dismissed", async () => {
    const heard = gone();
    const timer = await activities.start('timer', { title: 'Pasta' });
    await timer.end();
    dismissLiveActivity(timer.id);
    await settle();
    expect(shownLiveActivities()).toEqual([]);
    expect(heard).toEqual([]);
  });

  it('ends one that has been there for as long as it may', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1) });
    const first = await activities.start('timer', { title: 'Pasta' });
    const second = await activities.start('timer', { title: 'Rice' });
    const heard = gone();
    expireLiveActivity(first.id);
    await settle();
    expect(heard).toEqual([{ id: first.id, kind: 'timer', reason: 'ended' }]);

    vi.setSystemTime(Date.now() + 8 * HOUR);
    expect(await second.update({ title: 'Beans' })).toBe(false);
    expect(shownLiveActivities()).toEqual([]);
    gone();
    await settle();
    expect(heard.map(({ id }) => id)).toEqual([first.id, second.id]);
  });

  it("goes to an activity's route with a tap", async () => {
    const plain = await activities.start('timer', { title: 'Rice' });
    tapLiveActivity(plain.id);
    await settle();
    expect(screen.getByText('Home')).toBeInTheDocument();

    const timer = await activities.start('timer', {
      title: 'Pasta',
      route: '/timer',
    });
    tapLiveActivity(timer.id);
    await settle();
    expect(screen.getByText('Timer')).toBeInTheDocument();
  });

  it('starts none while the app is off the screen', async () => {
    const timer = await activities.start('timer', { title: 'Pasta' });
    setAppState('background');
    await settle();
    expect(await code(activities.start('timer', { title: 'Rice' }))).toBe(
      'background',
    );
    expect(await timer.update({ title: 'Nearly done' })).toBe(true);
    setAppState('active');
    await settle();
    expect(await code(activities.start('timer', { title: 'Rice' }))).toBe(
      'worked',
    );
  });

  it.each([
    ['ask', 'off'],
    ['off', 'off'],
    ['unavailable', 'unavailable'],
  ] as const)('starts none with the status %s', async (state, error) => {
    expect(await activities.status()).toEqual({ state: 'on', prominent: true });
    setLiveActivitiesStatus({ state, prominent: false });
    expect(await activities.status()).toEqual({ state, prominent: false });
    expect(await code(activities.start('timer', { title: 'Rice' }))).toBe(
      error,
    );
  });

  it.each([
    ['unavailable', ['start', 'update', 'end', 'running']],
    ['unknown-kind', ['start']],
    ['off', ['start']],
    ['background', ['start']],
    ['too-many', ['start']],
    ['too-large', ['start', 'update', 'end']],
    ['invalid-values', ['start', 'update', 'end']],
    ['failed', ['start', 'update', 'end', 'running']],
  ] as const)('fails with %s where a phone does', async (error, failing) => {
    const timer = await activities.start('timer', { title: 'Pasta' });
    setLiveActivitiesError(error);
    const codes = {
      start: await code(activities.start('timer', { title: 'Rice' })),
      update: await code(timer.update({ title: 'Rice' })),
      end: await code(timer.end({ title: 'Rice' })),
      running: await code(activities.running()),
    };
    const failed = Object.entries(codes).filter(([, each]) => each === error);
    expect(failed.map(([call]) => call)).toEqual(failing);
    expect((await activities.status()).state).toBe(
      error === 'unavailable' ? 'unavailable' : 'on',
    );
    setLiveActivitiesError(undefined);
    expect(await code(activities.running())).toBe('worked');
  });

  it('starts each test without any, on a phone that allows them', async () => {
    expect(shownLiveActivities()).toEqual([]);
    expect(await activities.status()).toEqual({ state: 'on', prominent: true });
  });

  it('says so of an activity that is not there', () => {
    expect(() => dismissLiveActivity('pasta')).toThrow(
      'dismissLiveActivity() found no live activity with the ID "pasta" on the phone.',
    );
  });

  it('says what it needs outside of its environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    (globalThis as any).lynxTestingEnv = undefined;
    try {
      expect(() => shownLiveActivities()).toThrow(
        "shownLiveActivities() needs the testing library's environment",
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });

  it('leaves the other modules as they are', () => {
    const threadGlobals = { NativeModules: { Other: 1 } };
    installLiveActivitiesModule(threadGlobals);
    expect(threadGlobals.NativeModules).toMatchObject({
      Other: 1,
      AngularLynxLiveActivities: expect.any(Object),
    });
  });
});
