/**
 * `LynxBackgroundRefresh` and `provideBackgroundRefresh()` in rendered specs,
 * through the environment's own background thread.
 */

import {
  Component,
  ErrorHandler,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxBackgroundRefresh,
  provideBackgroundRefresh,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backgroundRefreshMinutes,
  fireEvent,
  render,
  runBackgroundRefresh,
  screen,
  setBackgroundRefreshStatus,
  waitForUpdate,
} from './index.js';

@Injectable({ providedIn: 'root' })
class Forecast {
  readonly degrees = signal(8);

  async update(): Promise<void> {
    await Promise.resolve();
    this.degrees.set(12);
  }
}

@Component({
  selector: 'weather-home',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>{{ forecast.degrees() }}°</text>
    <text>Status: {{ refresh.status() }}</text>
    <text (click)="refresh.start()">Keep up to date</text>
    <text (click)="refresh.stop()">Stop</text>
  `,
})
class Home {
  readonly forecast = inject(Forecast);
  readonly refresh = inject(LynxBackgroundRefresh);
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await waitForUpdate();
};

afterEach(() => vi.unstubAllGlobals());

describe('background refreshes in specs', () => {
  it("runs the app's function, and shows what it changed", async () => {
    await render(Home, {
      providers: [provideBackgroundRefresh(() => inject(Forecast).update())],
    });
    expect(screen.getByText('8°')).toBeInTheDocument();
    expect(await runBackgroundRefresh()).toBe(true);
    await settle();
    expect(screen.getByText('12°')).toBeInTheDocument();
    // Another, later.
    expect(await runBackgroundRefresh()).toBe(true);
  });

  it('says when the function failed', async () => {
    const refresh = vi.fn().mockRejectedValueOnce(new Error('Offline.'));
    const handleError = vi.fn();
    await render(Home, {
      providers: [
        provideBackgroundRefresh(refresh),
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
    expect(await runBackgroundRefresh()).toBe(false);
    expect(handleError).toHaveBeenCalledWith(new Error('Offline.'));
    expect(await runBackgroundRefresh()).toBe(true);
  });

  it('fails when the app gives no function', async () => {
    await render(Home);
    await expect(runBackgroundRefresh()).rejects.toThrow(
      'Give the app a provideBackgroundRefresh()',
    );
  });

  it('fails each of several at once when the app gives no function', async () => {
    await render(Home);
    const outcomes = await Promise.allSettled([
      runBackgroundRefresh(),
      runBackgroundRefresh(),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
    ]);
  });

  it('turns them on and off', async () => {
    await render(Home);
    await settle();
    expect(screen.getByText('Status: available')).toBeInTheDocument();
    expect(backgroundRefreshMinutes()).toBeUndefined();
    fireEvent.tap(screen.getByText('Keep up to date'));
    await settle();
    expect(backgroundRefreshMinutes()).toBe(60);
    fireEvent.tap(screen.getByText('Stop'));
    await settle();
    expect(backgroundRefreshMinutes()).toBeUndefined();
  });

  it.each(['denied', 'unsupported'] as const)(
    'reports %s as a phone does',
    async (status) => {
      setBackgroundRefreshStatus(status);
      await render(Home);
      await settle();
      expect(screen.getByText(`Status: ${status}`)).toBeInTheDocument();
    },
  );

  it.each([
    // The refreshes start once the person allows them.
    ['denied', 60],
    // There's nothing to turn on.
    ['unsupported', undefined],
  ] as const)(
    'while %s, start() asks for %s minutes',
    async (status, every) => {
      setBackgroundRefreshStatus(status);
      await render(Home);
      await settle();
      fireEvent.tap(screen.getByText('Keep up to date'));
      await settle();
      expect(backgroundRefreshMinutes()).toBe(every);
    },
  );

  it("fails without the testing library's environment", () => {
    vi.stubGlobal('lynxTestingEnv', undefined);
    expect(() => backgroundRefreshMinutes()).toThrow(
      "backgroundRefreshMinutes() needs the testing library's environment",
    );
  });
});
