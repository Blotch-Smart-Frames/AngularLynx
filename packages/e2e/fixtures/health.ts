import { Component, inject, signal } from '@angular/core';
import { HealthError, LYNX_ELEMENTS, LynxHealth } from '@blotch/angular-lynx';

/**
 * Why LynxHealth couldn't, for the page.
 */
const healthProblem = (error: unknown): string =>
  error instanceof HealthError
    ? `${error.code}, ${error.message}`
    : String(error);

/**
 * LynxHealth, which native/health.yaml checks, and which the app can read
 * because the harness sets angular.json's `permissions.health` (addHealth in
 * src/scaffold.ts). "Health" shows what permission() resolves with, or the
 * HealthError. It doesn't ask the person. "Health data", which the flow taps
 * only on Android, does. It shows how much of each kind of data it read
 * today, how much the person refused, and how far back the phone lets the
 * app read.
 *
 * A page of its own, opened from the contacts page's "Open health": the
 * contacts page's own lines already fill CI's 320x640 Android emulator screen
 * below the counter page.
 */
@Component({
  selector: 'app-health',
  imports: [LYNX_ELEMENTS],
  template: `
    <text flatten="false" style="margin-top: 16px;" (bindtap)="askHealth()"
      >Health: {{ health() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readHealth()"
      >Health data: {{ healthData() }}</text
    >
  `,
})
export class HealthRoute {
  readonly #health = inject(LynxHealth);
  readonly health = signal('tap');
  readonly healthData = signal('tap');

  async askHealth(): Promise<void> {
    this.health.set('…');
    this.health.set(
      await this.#health
        .permission(['steps', 'sleep', 'activityRings', 'workouts'])
        .catch(healthProblem),
    );
  }

  async readHealth(): Promise<void> {
    this.healthData.set('…');
    const data = [
      'steps',
      'sleep',
      'heartRateVariability',
      'workouts',
    ] as const;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = { start, end: new Date() };
    let step = 'ask';
    try {
      const permission = await this.#health.requestPermission(data);
      step = 'steps';
      const steps = await this.#health.readings({ metric: 'steps', ...today });
      step = 'variability';
      const variability = await this.#health.readings({
        metric: 'heartRateVariability',
        every: 'hour',
        ...today,
      });
      step = 'sleep';
      const sleep = await this.#health.sleep(today);
      step = 'workouts';
      const workouts = await this.#health.workouts(today);
      const refused = await this.#health.refused(data);
      step = 'history';
      const history = await this.#readHistory();
      this.healthData.set(
        `${permission}, read ${[steps, variability, sleep, workouts].map(({ length }) => length).join('/')}, refused ${refused?.length ?? 'unknown'}, history ${history}`,
      );
    } catch (error) {
      this.healthData.set(`${step}: ${healthProblem(error)}`);
    }
  }

  /**
   * How many days back the phone lets the app read, by a read of more, and
   * then of all it lets it.
   */
  async #readHistory(): Promise<string> {
    const day = 24 * 60 * 60 * 1000;
    const end = new Date();
    const read = (start: Date) =>
      this.#health.readings({ metric: 'steps', start, end });
    try {
      await read(new Date(end.getTime() - 3650 * day));
      return 'all';
    } catch (error) {
      if (!(error instanceof HealthError && error.readableFrom)) throw error;
      await read(error.readableFrom);
      const back = end.getTime() - error.readableFrom.getTime();
      return `${Math.round(back / day)} days`;
    }
  }
}
