/**
 * LynxMotion under the testing library: the setup gives the environment's
 * background thread an AngularLynxMotion module standing for a phone with
 * every sensor, and emitMotion(), setHeading() and shakeDevice() send its
 * samples through it as the shells do.
 */

import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  LYNX_ELEMENTS,
  LynxMotion,
  type MotionError,
} from '@blotch/angular-lynx';
import { map } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  emitMotion,
  render,
  screen,
  setHeading,
  setMotionPermission,
  shakeDevice,
  takeSteps,
  waitForUpdate,
} from './index.js';
import { installMotionModule } from './motion.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

/**
 * `settle()` under fake timers: moves them on `ms` in all, running what
 * comes due, and lets the relay and the view catch up.
 */
const settleFaked = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) {
    const update = waitForUpdate();
    await vi.advanceTimersByTimeAsync(0);
    await update;
  }
};

@Component({
  selector: 'motion-readout',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Gravity {{ gravity() }}</text>
    <text>Spin {{ spin() }}</text>
    <text>Tilt {{ tilt() }}</text>
    <text>Heading {{ heading() }}</text>
    <text>Shakes {{ shakes() }}</text>
    <text>Sensors {{ sensors() }}</text>
  `,
})
class Readout {
  readonly #motion = inject(LynxMotion);
  readonly gravity = toSignal(
    this.#motion
      .acceleration({ interval: 100 })
      .pipe(map(({ z }) => z.toFixed(1))),
    { initialValue: 'none' },
  );
  readonly spin = signal('none');
  readonly tilt = signal('none');
  readonly heading = toSignal(
    this.#motion
      .heading()
      .pipe(
        map(
          ({ magneticHeading, trueHeading, accuracy }) =>
            `${magneticHeading} ${trueHeading} ${accuracy}`,
        ),
      ),
    { initialValue: 'none' },
  );
  readonly shakes = signal(0);
  readonly sensors = signal('…');
  readonly #tilt = this.#motion
    .orientation()
    .pipe(takeUntilDestroyed())
    .subscribe(({ beta, gamma }) =>
      this.tilt.set(`${Math.round(beta)},${Math.round(gamma)}`),
    );

  constructor() {
    // The deprecated callback still hears the shells' event beside the
    // Observables.
    this.#motion.watchRotation(({ z }) => this.spin.set(z.toFixed(1)));
    this.#motion.shakes
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.shakes.update((count) => count + 1));
    void this.#motion
      .availability()
      .then((available) =>
        this.sensors.set(
          Object.values(available).every(Boolean) ? 'all' : 'some',
        ),
      );
  }

  stopTilt(): void {
    this.#tilt.unsubscribe();
  }
}

describe('LynxMotion under the testing library', () => {
  it("hands the app the samples a spec sends, through the shells' event", async () => {
    await render(Readout);
    await settle();
    expect(screen.getByText('Sensors all')).toBeInTheDocument();

    emitMotion({
      acceleration: { x: 0, y: 0, z: 9.81 },
      rotation: { x: 0, y: 0, z: 1.5 },
      orientation: { alpha: 10, beta: 30, gamma: -20 },
    });
    await settle();
    expect(screen.getByText('Gravity 9.8')).toBeInTheDocument();
    expect(screen.getByText('Spin 1.5')).toBeInTheDocument();
    expect(screen.getByText('Tilt 30,-20')).toBeInTheDocument();

    // The next sample comes a second later, past every watch's interval.
    emitMotion({ acceleration: { x: 0, y: 0, z: -9.81 } });
    await settle();
    expect(screen.getByText('Gravity -9.8')).toBeInTheDocument();

    setHeading(90);
    await settle();
    expect(screen.getByText('Heading 90 null null')).toBeInTheDocument();
    setHeading({ magneticHeading: 180, trueHeading: 182, accuracy: 5 });
    await settle();
    expect(screen.getByText('Heading 180 182 5')).toBeInTheDocument();

    shakeDevice();
    shakeDevice();
    await settle();
    expect(screen.getByText('Shakes 2')).toBeInTheDocument();
  });

  it("sends nothing for a sensor the app doesn't watch", async () => {
    const { componentRef } = await render(Readout);
    await settle();
    // What the fake sends, heard on the background thread beside the app.
    const sent: Record<string, unknown>[] = [];
    const env = (globalThis as any).lynxTestingEnv;
    env.backgroundThread.globalThis.lynx
      .getJSModule('GlobalEventEmitter')
      .addListener('angularLynxMotion', (batch: Record<string, unknown>) =>
        sent.push(batch),
      );
    emitMotion({ orientation: { alpha: 0, beta: 10, gamma: 0 } });
    expect(sent.at(-1)).toHaveProperty('orientation');
    componentRef.instance.stopTilt();
    await settle();
    // With a sensor still watched, so the batch isn't empty for want of
    // anything to send: it has to leave the orientation out by itself.
    const before = sent.length;
    emitMotion({
      acceleration: { x: 0, y: 0, z: 3 },
      orientation: { alpha: 0, beta: 45, gamma: 0 },
    });
    expect(sent.slice(before)).toHaveLength(1);
    expect(sent.at(-1)).toHaveProperty('acceleration');
    expect(sent.at(-1)).not.toHaveProperty('orientation');
    await settle();
    expect(screen.getByText('Tilt 10,0')).toBeInTheDocument();
    expect(screen.getByText('Gravity 3.0')).toBeInTheDocument();
  });

  it('holds a sample too soon for a watch as the phone does, and hands it over once nothing follows', async () => {
    await render(Readout);
    await settle();
    vi.useFakeTimers();
    try {
      emitMotion({ acceleration: { x: 0, y: 0, z: 1 }, timestamp: 1000 });
      // 50 ms later, under the watch's interval of 100.
      emitMotion({ acceleration: { x: 0, y: 0, z: 2 }, timestamp: 1050 });
      await settleFaked(50);
      expect(screen.getByText('Gravity 1.0')).toBeInTheDocument();
      // The phone sends nothing newer: an interval after it came, it arrives.
      await settleFaked(60);
      expect(screen.getByText('Gravity 2.0')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends nothing it held once the environment has another module, as after the reset that ends a test', async () => {
    await render(Readout);
    await settle();
    const globals = (globalThis as any).lynxTestingEnv.backgroundThread
      .globalThis;
    const kept = globals.NativeModules.AngularLynxMotion;
    vi.useFakeTimers();
    try {
      emitMotion({ acceleration: { x: 0, y: 0, z: 1 }, timestamp: 1000 });
      emitMotion({ acceleration: { x: 0, y: 0, z: 2 }, timestamp: 1050 });
      installMotionModule(globals);
      await settleFaked(200);
      expect(screen.getByText('Gravity 1.0')).toBeInTheDocument();
    } finally {
      globals.NativeModules.AngularLynxMotion = kept;
      vi.useRealTimers();
    }
  });

  // Issue #1021: the shells spaced a sensor's samples by its fastest watch,
  // so a slower watch beside it got fewer than the phone measured.
  it('gives each watch the samples its own interval lets through, beside a faster one', async () => {
    const fast: number[] = [];
    const slow: number[] = [];
    @Component({
      selector: 'motion-pair',
      imports: [LYNX_ELEMENTS],
      template: `<text>Pair</text>`,
    })
    class Pair {
      constructor() {
        const motion = inject(LynxMotion);
        motion
          .acceleration({ interval: 25 })
          .pipe(takeUntilDestroyed())
          .subscribe(({ timestamp }) => fast.push(timestamp));
        motion
          .acceleration({ interval: 40 })
          .pipe(takeUntilDestroyed())
          .subscribe(({ timestamp }) => slow.push(timestamp));
      }
    }
    await render(Pair);
    await settle();
    // Samples every 10 ms, as Android may send them.
    for (let t = 1000; t <= 1120; t += 10) {
      emitMotion({ acceleration: { x: 0, y: 0, z: 9.8 }, timestamp: t });
    }
    await settle();
    expect(fast).toEqual([1000, 1030, 1060, 1090, 1120]);
    expect(slow).toEqual([1000, 1040, 1080, 1120]);
  });

  // Issue #1021: a new watch took the next sample that arrived, even one
  // measured before it started.
  it('gives a new watch only the samples measured after it started', async () => {
    const { componentRef } = await render(Readout);
    await settle();
    const late: number[] = [];
    const subscription = componentRef.injector
      .get(LynxMotion)
      .acceleration()
      .subscribe(({ z }) => late.push(z));
    // Sent before the shell has heard of the new watch, as a sample batched
    // before it started would be: it isn't tagged for it.
    emitMotion({ acceleration: { x: 0, y: 0, z: 5 } });
    await settle();
    expect(late).toEqual([]);
    expect(screen.getByText('Gravity 5.0')).toBeInTheDocument();
    emitMotion({ acceleration: { x: 0, y: 0, z: 6 } });
    await settle();
    expect(late).toEqual([6]);
    subscription.unsubscribe();
  });

  it('keeps samples without a timestamp after a spec timestamp that went back', async () => {
    await render(Readout);
    await settle();
    emitMotion({ acceleration: { x: 0, y: 0, z: 1 } });
    // A heading stamped long before the sample above.
    setHeading({ magneticHeading: 0, timestamp: 1000 });
    emitMotion({ acceleration: { x: 0, y: 0, z: 2 } });
    await settle();
    expect(screen.getByText('Gravity 2.0')).toBeInTheDocument();
  });

  // Through the real relay between the threads: a LynxMotion a component
  // provides, destroyed with it, takes its listener off the shells' event,
  // and an event sent afterwards reaches none of its handlers.
  it('lets go of the event on the main thread once its service is destroyed', async () => {
    const shaken = vi.fn();
    let service: LynxMotion | undefined;
    @Component({
      selector: 'motion-shaker',
      imports: [LYNX_ELEMENTS],
      providers: [LynxMotion],
      template: `<text>Shaker</text>`,
    })
    class Shaker {
      constructor() {
        service = inject(LynxMotion);
        service.onShake(shaken);
      }
    }
    @Component({
      selector: 'motion-host',
      imports: [LYNX_ELEMENTS, Shaker],
      template: `@if (shown()) {
        <motion-shaker />
      }`,
    })
    class Host {
      readonly shown = signal(true);
    }
    const { componentRef } = await render(Host);
    await settle();
    const env = (globalThis as any).lynxTestingEnv;
    /**
     * The listeners on the shells' event, on the background thread.
     */
    const listeners = (): unknown[] =>
      env.backgroundThread.globalThis.lynx.getJSModule('GlobalEventEmitter')
        .listeners['angularLynxMotion'] ?? [];
    expect(listeners()).toHaveLength(1);
    const [standIn] = listeners() as ((batch: unknown) => void)[];
    // The shake as the fake sends it, heard beside the app, for the id it
    // tags for the shaker's handler.
    const emitter =
      env.backgroundThread.globalThis.lynx.getJSModule('GlobalEventEmitter');
    const sent: { shake: number[] }[] = [];
    const hear = (batch: { shake: number[] }) => sent.push(batch);
    emitter.addListener('angularLynxMotion', hear);
    shakeDevice();
    emitter.removeListener('angularLynxMotion', hear);
    await settle();
    expect(shaken).toHaveBeenCalledOnce();
    const [shakerId] = sent[0]!.shake;

    componentRef.instance.shown.set(false);
    await settle();
    // The stand-in the relay added for the listener is gone from the emitter.
    expect(listeners()).toHaveLength(0);
    // A handler on the destroyed service: what the relay kept of its
    // listener would reach it if the listener still held the service.
    const late = vi.fn();
    service!.onShake(late);
    // The stand-in the relay registered, called on the background thread as
    // the emitter would: removal alone doesn't stop it reaching the service,
    // so this checks the listener let go of it too.
    env.switchToBackgroundThread();
    try {
      // A shake for the handler, and for each id given since.
      standIn!({
        shake: Array.from({ length: 100 }, (_, i) => [
          shakerId! + i,
          Date.now() + 5000,
        ]).flat(),
      });
    } finally {
      env.switchToMainThread();
    }
    await settle();
    expect(shaken).toHaveBeenCalledOnce();
    expect(late).not.toHaveBeenCalled();
  });

  it('does nothing while nothing watches', () => {
    // No app rendered: no sensor runs.
    expect(() => {
      setHeading(10);
      shakeDevice();
      emitMotion({ acceleration: { x: 0, y: 0, z: 0 } });
    }).not.toThrow();
  });

  it('needs the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    try {
      (globalThis as any).lynxTestingEnv = undefined;
      expect(() => shakeDevice()).toThrow(/shakeDevice\(\) needs/);
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });

  it('keeps the modules the thread already has', () => {
    const other = {};
    const globals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installMotionModule(globals);
    expect(globals.NativeModules?.['Other']).toBe(other);
    const empty: { NativeModules?: Record<string, unknown> } = {};
    installMotionModule(empty);
    expect(Object.keys(empty.NativeModules ?? {})).toEqual([
      'AngularLynxMotion',
      'AngularLynxPedometer',
    ]);
  });
});

@Component({
  selector: 'step-readout',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>{{ steps() }} steps</text>
    <text>Permission {{ permission() }}</text>
    <text>Error {{ error() }}</text>
  `,
})
class Steps {
  readonly #motion = inject(LynxMotion);
  readonly steps = signal(-1);
  readonly error = signal('none');
  readonly permission = this.#motion.permission;

  constructor() {
    this.#motion
      .steps()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: ({ steps }) => this.steps.set(steps),
        error: (error: MotionError) => this.error.set(error.code),
      });
  }
}

describe('the step counter', () => {
  it('asks, starts at 0, and counts the steps takeSteps() takes', async () => {
    await render(Steps);
    await settle();
    expect(screen.getByText('0 steps')).toBeTruthy();
    expect(screen.getByText('Permission granted')).toBeTruthy();

    takeSteps(12);
    await settle();
    expect(screen.getByText('12 steps')).toBeTruthy();
    takeSteps();
    await settle();
    expect(screen.getByText('13 steps')).toBeTruthy();
  });

  it('errors as the person refuses, or the phone has no step counter', async () => {
    setMotionPermission('denied');
    const { unmount } = await render(Steps);
    await settle();
    expect(screen.getByText('Error permission-denied')).toBeTruthy();
    expect(screen.getByText('Permission denied')).toBeTruthy();
    unmount();

    setMotionPermission('unsupported');
    await render(Steps);
    await settle();
    expect(screen.getByText('Error unavailable')).toBeTruthy();
  });

  it('counts the steps taken between two times, for stepsBetween()', async () => {
    takeSteps(100, { timestamp: 1000 });
    takeSteps(20, { timestamp: 5000 });
    takeSteps(0, { timestamp: 6000 });
    const { componentRef } = await render(Steps);
    const motion = componentRef.injector.get(LynxMotion);
    await expect(
      motion.stepsBetween(new Date(0), new Date(4000)),
    ).resolves.toBe(100);
    await expect(
      motion.stepsBetween(new Date(0), new Date(9000)),
    ).resolves.toBe(120);
    await expect(motion.availability()).resolves.toMatchObject({
      steps: true,
    });

    setMotionPermission('denied');
    await expect(
      motion.stepsBetween(new Date(0), new Date(9000)),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(motion.requestPermission()).resolves.toBe('denied');
  });

  it('keeps steps stamped before a subscription began out of its count', async () => {
    const { componentRef } = await render(Steps);
    await settle();
    takeSteps(5, { timestamp: 0 });
    await settle();
    expect(screen.getByText('0 steps')).toBeTruthy();
    takeSteps(2);
    await settle();
    expect(screen.getByText('2 steps')).toBeTruthy();
    // Still in the history.
    await expect(
      componentRef.injector
        .get(LynxMotion)
        .stepsBetween(new Date(0), new Date(0)),
    ).resolves.toBe(5);
  });

  it('stops counting for a subscription that ended', async () => {
    const { unmount } = await render(Steps);
    await settle();
    unmount();
    await settle();
    expect(() => takeSteps(3)).not.toThrow();
  });

  it('takes only a whole number of steps at a finite time, and needs the environment', () => {
    expect(() => takeSteps(1.5)).toThrow(RangeError);
    expect(() => takeSteps(-1)).toThrow(/whole number/);
    expect(() => takeSteps(1, { timestamp: Number.NaN })).toThrow(
      /takes a timestamp/,
    );
    const testing = globalThis as { lynxTestingEnv?: unknown };
    const env = testing.lynxTestingEnv;
    try {
      testing.lynxTestingEnv = undefined;
      expect(() => takeSteps()).toThrow(/takeSteps\(\) needs/);
      expect(() => setMotionPermission('granted')).toThrow(
        /setMotionPermission\(\) needs/,
      );
    } finally {
      testing.lynxTestingEnv = env;
    }
  });
});
