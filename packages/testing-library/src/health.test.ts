/**
 * LynxHealth in rendered specs.
 *
 * There's no Health app or Health Connect in a spec, so the setup file gives the environment a
 * health module that a spec fills with setHealthReadings(), setSleepStages()
 * and setActivityRings(). The answers go through the background thread, as
 * the shell's do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  type HealthError,
  LYNX_ELEMENTS,
  LynxHealth,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  setActivityRings,
  setHealthLocked,
  setHealthPermission,
  setHealthReadableFrom,
  setHealthReadings,
  setHealthRefused,
  setSleepStages,
  setWorkouts,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

const DAY = { start: new Date(2026, 11, 24), end: new Date(2026, 11, 25) };

@Component({
  selector: 'today-card',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (click)="ask()"><text>Connect</text></view>
    <view (click)="load()"><text>Load</text></view>
    <view (click)="loadEach()"><text>Load each</text></view>
    <view (click)="loadNoTime()"><text>Load no time</text></view>
    <view (click)="askInTurn()"><text>Ask in turn</text></view>
    <view (click)="check()"><text>Check</text></view>
    <view (click)="listRefused()"><text>List refused</text></view>
    <view (click)="loadVariability()"><text>Load variability</text></view>
    <view (click)="loadWhatItCan()"><text>Load what it can</text></view>
    <view (click)="loadWorkout()"><text>Load workout</text></view>
    <text>{{ status() }}</text>
  `,
})
class Today {
  readonly #health = inject(LynxHealth);
  readonly status = signal('Idle');

  async ask(): Promise<void> {
    const before = await this.#health.permission(['steps']);
    const after = await this.#health.requestPermission(['steps']);
    this.status.set(`${before}, then ${after}`);
  }

  async loadEach(): Promise<void> {
    const reads = await Promise.allSettled([
      this.#health.readings({ metric: 'steps', ...DAY }),
      this.#health.sleep(DAY),
      this.#health.activityRings(DAY),
      this.#health.workouts(DAY),
    ]);
    this.status.set(
      `Each: ${reads.map((read) => (read as PromiseRejectedResult).reason.code).join(', ')}`,
    );
  }

  async askInTurn(): Promise<void> {
    const health = this.#health;
    const steps = await health.requestPermission(['steps']);
    const sleep = await health.permission(['sleep']);
    const both = await health.permission(['steps', 'sleep']);
    await health.sleep(DAY);
    const after = await health.permission(['steps', 'sleep']);
    this.status.set(
      `steps ${steps}, sleep ${sleep}, both ${both}, both after a read ${after}`,
    );
  }

  async check(): Promise<void> {
    const both = await this.#health.permission(['steps', 'sleep']);
    this.status.set(`both ${both}`);
  }

  async listRefused(): Promise<void> {
    const refused = await this.#health.refused(['steps', 'sleep']);
    this.status.set(`refused ${refused}`);
  }

  async loadVariability(): Promise<void> {
    const [reading] = await this.#health.readings({
      metric: 'heartRateVariability',
      ...DAY,
    });
    this.status.set(`${reading?.value} ms ${reading?.measure}`);
  }

  async loadWhatItCan(): Promise<void> {
    const query = { metric: 'steps', ...DAY } as const;
    const values = async (start: Date) =>
      (await this.#health.readings({ ...query, start })).map(
        ({ value }) => value,
      );
    try {
      this.status.set(`all ${await values(query.start)}`);
    } catch (error) {
      const { code, readableFrom } = error as HealthError;
      const rest = readableFrom && (await values(readableFrom));
      this.status.set(`${code}, from ${readableFrom?.getHours()}: ${rest}`);
    }
  }

  async loadWorkout(): Promise<void> {
    const [workout] = await this.#health.workouts(DAY);
    this.status.set(
      `${workout?.activity}, ${workout?.energy} kcal, ${workout?.distance} m`,
    );
  }

  async loadNoTime(): Promise<void> {
    const noon = new Date(2026, 11, 24, 12);
    try {
      const rings = await this.#health.activityRings({
        start: noon,
        end: noon,
      });
      this.status.set(`${rings.length} days of rings`);
    } catch (error) {
      this.status.set(`No rings: ${(error as HealthError).code}`);
    }
  }

  async load(): Promise<void> {
    try {
      const steps = await this.#health.readings({ metric: 'steps', ...DAY });
      const sleep = await this.#health.sleep(DAY);
      const rings = await this.#health.activityRings(DAY);
      const workouts = await this.#health.workouts(DAY);
      this.status.set(
        [
          `steps ${steps.map(({ value }) => value).join('+')}`,
          `sleep ${sleep.map(({ stage }) => stage).join('+')}`,
          `move ${rings.map(({ date, move }) => `${date.getDate()}:${move.value}/${move.goal}`).join('+')}`,
          `workouts ${workouts.map(({ activity, duration }) => `${activity}:${duration}`).join('+')}`,
        ].join(', '),
      );
    } catch (error) {
      this.status.set(`Error: ${(error as HealthError).code}`);
    }
  }
}

const load = async () => {
  await render(Today);
  fireEvent.tap(screen.getByText('Load'));
  await settle();
};

describe('LynxHealth under the testing library', () => {
  it('starts undetermined and without data, and the person answers an app that asks', async () => {
    await render(Today);
    fireEvent.tap(screen.getByText('Connect'));
    await settle();
    expect(screen.getByText('undetermined, then asked')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Load'));
    await settle();
    expect(
      screen.getByText('steps , sleep , move , workouts'),
    ).toBeInTheDocument();
  });

  it('reads what overlaps the range, in order', async () => {
    const hour = (from: number, day = 24) => ({
      start: new Date(2026, 11, day, from),
      end: new Date(2026, 11, day, from + 1),
    });
    setHealthReadings('steps', [
      { ...hour(9), value: 900 },
      { ...hour(8), value: 800 },
      { ...hour(8, 25), value: 1 },
    ]);
    setHealthReadings('heartRate', [{ ...hour(9), value: 61 }]);
    setSleepStages([
      { ...hour(0), stage: 'rem' },
      { ...hour(-2), stage: 'deep' },
      // Across the start of the range.
      { ...hour(-1), end: new Date(2026, 11, 24, 0, 30), stage: 'core' },
    ]);
    setActivityRings([
      { date: new Date(2026, 11, 25), move: { value: 9, goal: 500 } },
      { date: new Date(2026, 11, 24, 12), move: { value: 412, goal: 500 } },
    ]);
    setWorkouts([
      { ...hour(18), activity: 'yoga', duration: 1200 },
      { ...hour(8), activity: 'running' },
      { ...hour(8, 25), activity: 'rowing' },
    ]);
    await load();
    expect(
      screen.getByText(
        'steps 800+900, sleep core+rem, move 24:412/500, workouts running:3600+yoga:1200',
      ),
    ).toBeInTheDocument();
  });

  it('keeps what the person was asked about apart for each kind of data', async () => {
    await render(Today);
    fireEvent.tap(screen.getByText('Ask in turn'));
    await settle();
    expect(
      screen.getByText(
        'steps asked, sleep undetermined, both undetermined, both after a read asked',
      ),
    ).toBeInTheDocument();
    setHealthPermission('undetermined');
    fireEvent.tap(screen.getByText('Check'));
    await settle();
    expect(screen.getByText('both undetermined')).toBeInTheDocument();
    setHealthPermission('asked');
    fireEvent.tap(screen.getByText('Check'));
    await settle();
    expect(screen.getByText('both asked')).toBeInTheDocument();
  });

  it('reads no rings for an empty range, and still says when the phone is locked', async () => {
    setActivityRings([
      { date: new Date(2026, 11, 24), move: { value: 412, goal: 500 } },
    ]);
    await render(Today);
    fireEvent.tap(screen.getByText('Load no time'));
    await settle();
    expect(screen.getByText('0 days of rings')).toBeInTheDocument();
    setHealthLocked(true);
    fireEvent.tap(screen.getByText('Load no time'));
    await settle();
    expect(screen.getByText('No rings: locked')).toBeInTheDocument();
  });

  it('refuses every read while the phone is locked, and without Health data', async () => {
    setHealthLocked(true);
    await load();
    expect(screen.getByText('Error: locked')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Load each'));
    await settle();
    expect(
      screen.getByText('Each: locked, locked, locked, locked'),
    ).toBeInTheDocument();
    setHealthPermission('unsupported');
    fireEvent.tap(screen.getByText('Load each'));
    await settle();
    expect(
      screen.getByText(
        'Each: unavailable, unavailable, unavailable, unavailable',
      ),
    ).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Connect'));
    await settle();
    expect(
      screen.getByText('unsupported, then unsupported'),
    ).toBeInTheDocument();
  });

  it('says what the person refused only on a phone that does, and reads none of it', async () => {
    setHealthReadings('steps', [{ ...DAY, value: 8214 }]);
    setSleepStages([{ ...DAY, stage: 'deep' }]);
    await render(Today);
    fireEvent.tap(screen.getByText('List refused'));
    await settle();
    expect(screen.getByText('refused undefined')).toBeInTheDocument();

    setHealthRefused(['steps']);
    fireEvent.tap(screen.getByText('List refused'));
    await settle();
    expect(screen.getByText('refused steps')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Load'));
    await settle();
    expect(
      screen.getByText('steps , sleep deep, move , workouts'),
    ).toBeInTheDocument();
    // They were asked about it to refuse it.
    fireEvent.tap(screen.getByText('Check'));
    await settle();
    expect(screen.getByText('both asked')).toBeInTheDocument();

    // Nobody can refuse what the host doesn't have.
    setHealthPermission('unsupported');
    fireEvent.tap(screen.getByText('List refused'));
    await settle();
    expect(screen.getByText('refused undefined')).toBeInTheDocument();
  });

  it("leaves out a workout's energy and distance where the person refused those", async () => {
    setWorkouts([{ ...DAY, activity: 'running', energy: 310, distance: 5012 }]);
    await render(Today);
    for (const [refused, shown] of [
      [undefined, 'running, 310 kcal, 5012 m'],
      [['steps'], 'running, 310 kcal, 5012 m'],
      [['activeEnergy'], 'running, undefined kcal, 5012 m'],
      [['distance'], 'running, 310 kcal, undefined m'],
      [['activeEnergy', 'distance'], 'running, undefined kcal, undefined m'],
      [[], 'running, 310 kcal, 5012 m'],
    ] as const) {
      setHealthRefused(refused);
      fireEvent.tap(screen.getByText('Load workout'));
      await settle();
      expect(screen.getByText(shown)).toBeInTheDocument();
    }
  });

  it('has been asked about what the person refused, also once they allow it', async () => {
    setHealthRefused(['steps', 'sleep']);
    setHealthRefused([]);
    await render(Today);
    fireEvent.tap(screen.getByText('Check'));
    await settle();
    expect(screen.getByText('both asked')).toBeInTheDocument();
  });

  it('refuses a range that starts before the app can read, and says from when it can', async () => {
    const hour = (from: number) => ({
      start: new Date(2026, 11, 24, from),
      end: new Date(2026, 11, 24, from + 1),
    });
    setHealthReadings('steps', [
      { ...hour(8), value: 800 },
      { ...hour(13), value: 1300 },
    ]);
    await render(Today);
    const loadWhatItCan = async () => {
      fireEvent.tap(screen.getByText('Load what it can'));
      await settle();
    };
    await loadWhatItCan();
    expect(screen.getByText('all 800,1300')).toBeInTheDocument();

    setHealthReadableFrom(new Date(2026, 11, 24, 12));
    await loadWhatItCan();
    expect(screen.getByText('unavailable, from 12: 1300')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Load each'));
    await settle();
    expect(
      screen.getByText(
        'Each: unavailable, unavailable, unavailable, unavailable',
      ),
    ).toBeInTheDocument();
    // An empty range has nothing in it that's too old.
    setHealthReadableFrom(new Date(2026, 11, 25));
    fireEvent.tap(screen.getByText('Load no time'));
    await settle();
    expect(screen.getByText('0 days of rings')).toBeInTheDocument();
    // Nor has what the person refused.
    setHealthRefused(['steps']);
    await loadWhatItCan();
    expect(screen.getByText('all')).toBeInTheDocument();

    setHealthRefused(undefined);
    setHealthReadableFrom(undefined);
    await loadWhatItCan();
    expect(screen.getByText('all 800,1300')).toBeInTheDocument();
  });

  it("gives a heart rate's variability in iOS's measure, or the one it says", async () => {
    setHealthReadings('heartRateVariability', [{ ...DAY, value: 61 }]);
    await render(Today);
    fireEvent.tap(screen.getByText('Load variability'));
    await settle();
    expect(screen.getByText('61 ms sdnn')).toBeInTheDocument();
    setHealthReadings('heartRateVariability', [
      { ...DAY, value: 42, measure: 'rmssd' },
    ]);
    fireEvent.tap(screen.getByText('Load variability'));
    await settle();
    expect(screen.getByText('42 ms rmssd')).toBeInTheDocument();
  });

  describe('without the environment', () => {
    const environment = (globalThis as any).lynxTestingEnv;
    afterEach(() => {
      (globalThis as any).lynxTestingEnv = environment;
    });

    it('says that the setup file is missing', () => {
      (globalThis as any).lynxTestingEnv = undefined;
      expect(() => setHealthLocked(true)).toThrow(
        "setHealthLocked() needs the testing library's environment",
      );
    });
  });
});
