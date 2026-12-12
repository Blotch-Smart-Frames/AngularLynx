import '@angular/compiler';
import {
  createEnvironmentInjector,
  ErrorHandler,
  type EnvironmentInjector,
  Injector,
  signal,
} from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LynxNativeModule } from '../native-module/native-module';
import { LynxMotion } from './motion';
import { matrixFromOrientation } from './motion-math';
import { StepCounter } from './steps';

/** A phone without a step counter, for the sensors' tests. */
const stepCounter = {
  permission: signal('unsupported'),
  available: async () => false,
};

const EVENT = 'angularLynxMotion';

const createMotion = (errorHandler?: ErrorHandler) => {
  const injector = Injector.create({
    providers: [
      LynxMotion,
      LynxNativeModule,
      // The step counter has tests of its own (steps.test.ts).
      { provide: StepCounter, useValue: stepCounter },
      { provide: ErrorHandler, useValue: errorHandler ?? new ErrorHandler() },
    ],
  });
  return { motion: injector.get(LynxMotion), injector };
};

/**
 * Stands in for the shells' AngularLynxMotion module and the global event it
 * sends, as the background thread sees them. Unit tests run as the
 * background thread, so the service calls both directly. `send` sends a
 * batch as the shell does; `watching` lists the watches the shell has, by
 * sensor, as `[id, interval]`.
 */
const stubShell = (
  availability: object = {
    acceleration: true,
    rotation: true,
    orientation: true,
    heading: true,
  },
) => {
  const listeners: ((batch: unknown) => void)[] = [];
  const removeListener = vi.fn(
    (event: string, listener: (b: unknown) => void) => {
      // Only the listener asked for: splice(-1, 1) would remove another.
      const index = listeners.indexOf(listener);
      if (event === EVENT && index >= 0) listeners.splice(index, 1);
    },
  );
  const watches = new Map<number, { sensor: string; interval: number }>();
  const module = {
    // Returning nothing, as the shells do, so a test's own implementation
    // can return what it likes.
    addWatch: vi.fn((id: number, sensor: string, interval: number): void => {
      watches.set(id, { sensor, interval });
    }),
    removeWatch: vi.fn((id: number): void => {
      watches.delete(id);
    }),
    availability: vi.fn((done: (result: object) => void) => done(availability)),
  };
  vi.stubGlobal('NativeModules', { AngularLynxMotion: module });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter'
        ? {
            addListener: (event: string, listener: (b: unknown) => void) => {
              if (event === EVENT) listeners.push(listener);
            },
            removeListener,
          }
        : undefined,
  });
  const watching = (sensor: string) =>
    [...watches]
      .filter(([, watch]) => watch.sensor === sensor)
      .map(([id, { interval }]) => [id, interval]);
  return {
    module,
    listeners,
    removeListener,
    watching,
    /** The ids the shell has for a sensor, oldest first. */
    ids: (sensor: string) => watching(sensor).map(([id]) => id!),
    send: (batch: object) => listeners.forEach((listener) => listener(batch)),
  };
};

/**
 * Lets the listener the service adds after a microtask be added.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('LynxMotion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('tells the shell about a watch and its interval, and hands over the samples tagged for it', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const samples: unknown[] = [];
    motion.watchAcceleration({ interval: 50 }, (sample) =>
      samples.push(sample),
    );
    await settle();
    expect(shell.watching('acceleration')).toEqual([[expect.any(Number), 50]]);
    const [id] = shell.ids('acceleration');

    shell.send({
      acceleration: [id, 1000, 0.1, 0.2, 9.8, id, 1050, 0.3, 0.4, 9.7],
    });
    expect(samples).toEqual([
      { x: 0.1, y: 0.2, z: 9.8, timestamp: 1000 },
      { x: 0.3, y: 0.4, z: 9.7, timestamp: 1050 },
    ]);
  });

  it('asks for 16 ms without an interval, and never below 5 ms', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const stop = motion.watchRotation(() => undefined);
    motion.watchRotation({ interval: 1 }, () => undefined);
    motion.watchHeading({ interval: Number.NaN }, () => undefined);
    await settle();
    expect(shell.watching('rotation').map(([, interval]) => interval)).toEqual([
      16, 5,
    ]);
    expect(shell.watching('heading')).toEqual([[expect.any(Number), 16]]);
    stop();
    await settle();
    // The other watch carries on at its own interval.
    expect(shell.watching('rotation').map(([, interval]) => interval)).toEqual([
      5,
    ]);
  });

  // Issue #1021: the shell once ran one gate per sensor, at the shortest
  // interval watched. With samples every 10 ms, a 25 ms watch's gate passed
  // 0, 30 and 60, and a 40 ms watch beside it got 0 and 60.
  it('tells the shell each watch, so a slower one beside a faster one gets its own samples', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const fast: number[] = [];
    const slow: number[] = [];
    const stopFast = motion.watchRotation({ interval: 25 }, ({ timestamp }) =>
      fast.push(timestamp),
    );
    const stopSlow = motion.watchRotation({ interval: 40 }, ({ timestamp }) =>
      slow.push(timestamp),
    );
    await settle();
    expect(shell.watching('rotation').map(([, interval]) => interval)).toEqual([
      25, 40,
    ]);
    const [fastId, slowId] = shell.ids('rotation');
    /**
     * What the shell sends for a watch from samples every 10 ms: a sample
     * both take comes once for each.
     */
    const tagged = (id: number, times: number[]) =>
      times.flatMap((t) => [id, t, 0, 0, 1]);
    shell.send({
      rotation: [
        ...tagged(fastId!, [0]),
        ...tagged(slowId!, [0]),
        ...tagged(fastId!, [30]),
        ...tagged(slowId!, [40]),
        ...tagged(fastId!, [60]),
        ...tagged(slowId!, [80]),
      ],
    });
    // The runtime spaces nothing itself: the shell did, for each watch.
    expect(fast).toEqual([0, 30, 60]);
    expect(slow).toEqual([0, 40, 80]);

    stopFast();
    await settle();
    expect(shell.module.removeWatch).toHaveBeenCalledWith(fastId);
    stopSlow();
    await settle();
    expect(shell.watching('rotation')).toEqual([]);
    // Stopping twice is harmless.
    stopSlow();
    await settle();
    expect(shell.module.removeWatch).toHaveBeenCalledTimes(2);
  });

  // Issue #1021: while one watch kept a sensor running, a sample batched
  // before a second one started could arrive after it, and the new watch,
  // never called before, took it.
  it('gives a new watch only the samples the shell tagged for it, not one batched before it started', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const first = vi.fn();
    motion.watchAcceleration(first);
    await settle();
    const [firstId] = shell.ids('acceleration');
    const second = vi.fn();
    motion.watchAcceleration(second);
    // Batched before the shell made the second watch's gate, arriving after
    // the watch started: tagged for the first alone.
    shell.send({ acceleration: [firstId, 1500, 0, 0, 9.8] });
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    await settle();
    const [, secondId] = shell.ids('acceleration');
    shell.send({ acceleration: [secondId, 1516, 0, 0, 9.8] });
    expect(second).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledOnce();
  });

  // Issue #1021: Android may refuse a faster rate and keep its old one. A
  // second watch at that rate didn't reach the shell, so it never tried
  // again.
  it('tells the shell about every watch, even one at an interval it already has', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    motion.watchAcceleration({ interval: 10 }, () => undefined);
    motion.watchAcceleration({ interval: 10 }, () => undefined);
    await settle();
    expect(shell.module.addWatch).toHaveBeenCalledTimes(2);
    expect(
      shell.watching('acceleration').map(([, interval]) => interval),
    ).toEqual([10, 10]);
  });

  it("gives the orientation as DeviceOrientationEvent's angles, from the shell's rotation matrix", async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const samples: { alpha: number; beta: number; gamma: number }[] = [];
    motion.watchOrientation((sample) => samples.push(sample));
    await settle();
    const [id] = shell.ids('orientation');
    shell.send({
      orientation: [
        id,
        5,
        ...matrixFromOrientation(30, 45, -20),
        id,
        30,
        ...matrixFromOrientation(0, 0, 0),
      ],
    });
    expect(samples[0]!.alpha).toBeCloseTo(30);
    expect(samples[0]!.beta).toBeCloseTo(45);
    expect(samples[0]!.gamma).toBeCloseTo(-20);
    expect(samples[1]).toEqual({ alpha: 0, beta: 0, gamma: 0, timestamp: 30 });
  });

  it('gives null for a heading the shell sends as unknown', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const samples: unknown[] = [];
    motion.watchHeading((sample) => samples.push(sample));
    await settle();
    const [id] = shell.ids('heading');
    shell.send({ heading: [id, 1, 90, -1, -1, id, 40, 180.5, 182, 5] });
    expect(samples).toEqual([
      { magneticHeading: 90, trueHeading: null, accuracy: null, timestamp: 1 },
      { magneticHeading: 180.5, trueHeading: 182, accuracy: 5, timestamp: 40 },
    ]);
  });

  it('ignores a sample for no watch, or for another sensor, a short sample, and a batch of nothing', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const samples: unknown[] = [];
    const shaken = vi.fn();
    motion.watchAcceleration((sample) => samples.push(sample));
    motion.onShake(shaken);
    await settle();
    const [id] = shell.ids('acceleration');
    shell.send({
      // An id the app never had, and the acceleration watch's id on the
      // rotation and on a shake.
      acceleration: [9999, 0, 1, 2, 3, id, 0, 1, 2],
      rotation: [id, 0, 1, 2, 3],
      shake: [id, 0],
    });
    shell.listeners[0]!(undefined);
    shell.send({ acceleration: 'nonsense', shake: 'nonsense' });
    expect(samples).toEqual([]);
    expect(shaken).not.toHaveBeenCalled();
  });

  it('hears the shakes the shell tags for each handler, and removes each as it stops', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = motion.onShake(first);
    const stopSecond = motion.onShake(second);
    await settle();
    expect(shell.watching('shake')).toEqual([
      [expect.any(Number), 0],
      [expect.any(Number), 0],
    ]);
    const [firstId, secondId] = shell.ids('shake');

    shell.send({ shake: [firstId, 100, secondId, 100, firstId, 900] });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledOnce();

    stopFirst();
    await settle();
    expect(shell.module.removeWatch).toHaveBeenCalledWith(firstId);
    // One on its way for the handler that stopped reaches nobody.
    shell.send({ shake: [firstId, 1700, secondId, 1700] });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);

    stopSecond();
    await settle();
    expect(shell.watching('shake')).toEqual([]);
  });

  // Issue #1021: onShake() noted Date.now() as a handler started and skipped
  // shakes stamped before it, but the shells stamp on a clock read once when
  // they started. After the system's clock moved forward, a new handler
  // missed every shake until the stamps caught up.
  it("hands a shake to the handlers the shell tagged, whatever the system's clock did", async () => {
    const shell = stubShell();
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { motion } = createMotion();
    const early = vi.fn();
    motion.onShake(early);
    await settle();
    now = 61_000;
    const late = vi.fn();
    motion.onShake(late);
    await settle();
    const [earlyId, lateId] = shell.ids('shake');
    // Heard before the late handler's gate: tagged for the early one alone.
    shell.send({ shake: [earlyId, 1100] });
    expect(early).toHaveBeenCalledOnce();
    expect(late).not.toHaveBeenCalled();
    // Heard after, stamped on the shell's clock, a minute behind Date.now().
    shell.send({ shake: [earlyId, 1200, lateId, 1200] });
    expect(early).toHaveBeenCalledTimes(2);
    expect(late).toHaveBeenCalledOnce();
  });

  it("hands a handler's error to the ErrorHandler and calls the others", async () => {
    const shell = stubShell();
    const handleError = vi.fn();
    const { motion } = createMotion({ handleError } as ErrorHandler);
    const after = vi.fn();
    motion.onShake(() => {
      throw new Error('shake');
    });
    motion.onShake(after);
    motion.watchAcceleration(() => {
      throw new Error('sample');
    });
    await settle();
    const [throwing, calm] = shell.ids('shake');
    const [watch] = shell.ids('acceleration');
    shell.send({
      shake: [throwing, 1, calm, 1],
      acceleration: [watch, 1, 0, 0, 0],
    });
    expect(after).toHaveBeenCalledOnce();
    expect(handleError).toHaveBeenCalledTimes(2);
  });

  it('stops a watch when the injector it belongs to is destroyed', async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    const child: EnvironmentInjector = createEnvironmentInjector(
      [],
      injector as EnvironmentInjector,
    );
    const handler = vi.fn();
    motion.watchAcceleration({ injector: child }, handler);
    motion.onShake(handler, { injector: child });
    await settle();
    expect(shell.module.addWatch).toHaveBeenCalledTimes(2);
    child.destroy();
    await settle();
    expect(shell.watching('acceleration')).toEqual([]);
    expect(shell.watching('shake')).toEqual([]);
  });

  it('stops every sensor when the app is destroyed', async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    motion.watchAcceleration(() => undefined);
    motion.watchHeading(() => undefined);
    motion.onShake(() => undefined);
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
    expect(shell.module.addWatch).toHaveBeenCalledTimes(3);
    expect(shell.module.removeWatch).toHaveBeenCalledTimes(3);
    expect(shell.watching('acceleration')).toEqual([]);
    expect(shell.watching('heading')).toEqual([]);
    expect(shell.watching('shake')).toEqual([]);
  });

  // Watches made outside an injection context outlive the app.
  it("doesn't tell the shell about a watch again after the app is destroyed", async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    const stopFirst = motion.watchAcceleration(
      { interval: 20 },
      () => undefined,
    );
    motion.watchAcceleration({ interval: 50 }, () => undefined);
    const stopShake = motion.onShake(() => undefined);
    motion.onShake(() => undefined);
    await settle();
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
    shell.module.addWatch.mockClear();
    shell.module.removeWatch.mockClear();
    stopFirst();
    stopShake();
    // Nor about one started after it, when it stops.
    const stopLate = motion.watchRotation(() => undefined);
    stopLate();
    await settle();
    expect(shell.module.addWatch).not.toHaveBeenCalled();
    expect(shell.module.removeWatch).not.toHaveBeenCalled();
  });

  it("removes its listener from the shell's event when the app is destroyed", async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    motion.onShake(() => undefined);
    await settle();
    expect(shell.listeners).toHaveLength(1);
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
    expect(shell.removeListener).toHaveBeenCalledOnce();
    expect(shell.listeners).toHaveLength(0);
  });

  // The main thread's relay keeps a function it sent for good, so the
  // listener must not keep the destroyed service reachable, or reach it.
  it('lets go of the service once destroyed, even through a listener kept elsewhere', async () => {
    const shell = stubShell();
    const handleError = vi.fn();
    const { motion, injector } = createMotion({ handleError } as ErrorHandler);
    const shaken = vi.fn();
    motion.onShake(shaken);
    await settle();
    const [kept] = shell.listeners;
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
    // A handler registered on the destroyed service, and a shake after it
    // for every id it could have: the kept listener would reach it if it
    // still held the service.
    const late = vi.fn();
    motion.onShake(late);
    const ids = Array.from({ length: 1000 }, (_, i) => i);
    kept!({
      shake: ids.flatMap((id) => [id, 3000]),
      acceleration: ids.flatMap((id) => [id, 3000, 0, 0, 9.8]),
    });
    expect(shaken).not.toHaveBeenCalled();
    expect(late).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });

  it('removes nothing when the app never listened', async () => {
    const shell = stubShell();
    const { injector } = createMotion();
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
    expect(shell.removeListener).not.toHaveBeenCalled();
    expect(shell.module.removeWatch).not.toHaveBeenCalled();
  });

  it('carries on when removing the listener fails', async () => {
    const shell = stubShell();
    shell.removeListener.mockImplementation(() => {
      throw new Error('No background thread');
    });
    const { motion, injector } = createMotion();
    motion.onShake(() => undefined);
    await settle();
    (injector as unknown as { destroy(): void }).destroy();
    await settle();
  });

  // Handlers that stop and start their watch as they're called would
  // otherwise be called again, forever, for the same sample.
  it('calls a watch or a shake handler started during a dispatch only for samples tagged for it', async () => {
    const shell = stubShell();
    const { motion } = createMotion();
    let shakes = 0;
    const listen = (): void => {
      const stop = motion.onShake(() => {
        shakes++;
        stop();
        listen();
      });
    };
    listen();
    let samples = 0;
    const watch = (): void => {
      const stop = motion.watchAcceleration(() => {
        samples++;
        stop();
        watch();
      });
    };
    watch();
    /**
     * One stopped by an earlier handler of the same dispatch isn't called.
     */
    let stopLater: () => void = () => undefined;
    motion.onShake(() => stopLater());
    const later = vi.fn();
    stopLater = motion.onShake(later);
    await settle();
    const send = () =>
      shell.send({
        shake: shell.ids('shake').flatMap((id) => [id, 1]),
        acceleration: shell
          .ids('acceleration')
          .flatMap((id) => [id, 1, 0, 0, 9.8]),
      });
    send();
    expect(shakes).toBe(1);
    expect(samples).toBe(1);
    expect(later).not.toHaveBeenCalled();
    await settle();
    send();
    expect(shakes).toBe(2);
    expect(samples).toBe(2);
  });

  it("adds its listener to the shell's event before it tells the shell about a watch", async () => {
    const order: string[] = [];
    const shell = stubShell();
    shell.module.addWatch.mockImplementation(() => order.push('addWatch'));
    const lynxStub = (
      globalThis as unknown as { lynx: { getJSModule(n: string): any } }
    ).lynx;
    const emitter = lynxStub.getJSModule('GlobalEventEmitter');
    vi.stubGlobal('lynx', {
      getJSModule: () => ({
        ...emitter,
        addListener: (event: string, listener: (b: unknown) => void) => {
          order.push('addListener');
          emitter.addListener(event, listener);
        },
      }),
    });
    createMotion().motion.watchHeading(() => undefined);
    await settle();
    expect(order).toEqual(['addListener', 'addWatch']);
  });

  // A removeWatch sent before the addWatch it follows would leave the sensor on.
  it("sends the shell's addWatch and removeWatch calls in order", async () => {
    const shell = stubShell();
    const calls: string[] = [];
    shell.module.addWatch.mockImplementation((_: number, s: string) =>
      calls.push(`addWatch ${s}`),
    );
    shell.module.removeWatch.mockImplementation(() =>
      calls.push('removeWatch'),
    );
    const { motion } = createMotion();
    const stop = motion.watchAcceleration(() => undefined);
    stop();
    await settle();
    expect(calls).toEqual(['addWatch acceleration', 'removeWatch']);
  });

  it('gives every watch and shake handler its own id, across LynxMotions', async () => {
    const shell = stubShell();
    const one = createMotion().motion;
    const other = createMotion().motion;
    one.watchAcceleration(() => undefined);
    other.watchAcceleration(() => undefined);
    one.onShake(() => undefined);
    other.onShake(() => undefined);
    await settle();
    const ids = shell.module.addWatch.mock.calls.map(([id]) => id);
    expect(new Set(ids).size).toBe(4);
  });

  it('adds no watch or shake handler for an injector already destroyed', async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    const child: EnvironmentInjector = createEnvironmentInjector(
      [],
      injector as EnvironmentInjector,
    );
    child.destroy();
    const handler = vi.fn();
    expect(() =>
      motion.watchAcceleration({ injector: child }, handler),
    ).toThrow();
    expect(() => motion.onShake(handler, { injector: child })).toThrow();
    motion.watchAcceleration(() => undefined);
    motion.onShake(() => undefined);
    await settle();
    expect(shell.module.addWatch).toHaveBeenCalledTimes(2);
    // Every id up to the last one given: none reaches the failed ones.
    const ids = Array.from({ length: 1000 }, (_, i) => i);
    shell.send({
      acceleration: ids.flatMap((id) => [id, 1, 0, 0, 9.8]),
      shake: ids.flatMap((id) => [id, 1]),
    });
    expect(handler).not.toHaveBeenCalled();
  });

  describe('shakes', () => {
    it('emits the shakes the shell tags for each subscription, and stops listening as each ends', async () => {
      const shell = stubShell();
      const { motion } = createMotion();
      const first = vi.fn();
      const second = vi.fn();
      const subscription = motion.shakes.subscribe(first);
      motion.shakes.subscribe(second);
      await settle();
      const [firstId, secondId] = shell.ids('shake');

      shell.send({ shake: [firstId, 100, secondId, 100] });
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledOnce();

      subscription.unsubscribe();
      await settle();
      expect(shell.module.removeWatch).toHaveBeenCalledWith(firstId);
      shell.send({ shake: [firstId, 900, secondId, 900] });
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledTimes(2);
    });

    it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
      const shell = stubShell();
      const { motion, injector } = createMotion();
      const complete = vi.fn();
      motion.shakes.subscribe({ complete });
      await settle();

      (injector as unknown as { destroy(): void }).destroy();
      expect(complete).toHaveBeenCalledOnce();

      const late = vi.fn();
      motion.shakes.subscribe({ complete: late });
      expect(late).toHaveBeenCalledOnce();
      await settle();
      // Only the first subscription reached the shell.
      expect(shell.module.addWatch).toHaveBeenCalledOnce();
    });
  });

  describe("the sensors' Observables", () => {
    it('starts a watch for each subscription at its interval, emits the samples tagged for it, and stops it as the subscription ends', async () => {
      const shell = stubShell();
      const { motion } = createMotion();
      const first = vi.fn();
      const second = vi.fn();
      const acceleration = motion.acceleration({ interval: 50 });
      const subscription = acceleration.subscribe(first);
      acceleration.subscribe(second);
      await settle();
      expect(shell.watching('acceleration')).toEqual([
        [expect.any(Number), 50],
        [expect.any(Number), 50],
      ]);
      const [firstId, secondId] = shell.ids('acceleration');

      shell.send({ acceleration: [firstId, 1000, 0.1, 0.2, 9.8] });
      expect(first).toHaveBeenCalledWith({
        x: 0.1,
        y: 0.2,
        z: 9.8,
        timestamp: 1000,
      });
      expect(second).not.toHaveBeenCalled();

      subscription.unsubscribe();
      await settle();
      expect(shell.ids('acceleration')).toEqual([secondId]);
      shell.send({
        acceleration: [firstId, 1050, 0, 0, 9.8, secondId, 1050, 0, 0, 9.7],
      });
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledWith(expect.objectContaining({ z: 9.7 }));
    });

    it('emits rotation, orientation and heading as the watches do', async () => {
      const shell = stubShell();
      const { motion } = createMotion();
      const rotation = vi.fn();
      const orientation = vi.fn();
      const heading = vi.fn();
      motion.rotation().subscribe(rotation);
      motion.orientation({ interval: 100 }).subscribe(orientation);
      motion.heading({ interval: 200 }).subscribe(heading);
      await settle();
      expect(shell.watching('rotation')).toEqual([[expect.any(Number), 16]]);
      expect(shell.watching('orientation')).toEqual([
        [expect.any(Number), 100],
      ]);
      expect(shell.watching('heading')).toEqual([[expect.any(Number), 200]]);

      shell.send({
        rotation: [shell.ids('rotation')[0], 1000, 1, 2, 3],
        orientation: [
          shell.ids('orientation')[0],
          1000,
          ...matrixFromOrientation(0, 0, 0),
        ],
        heading: [shell.ids('heading')[0], 1000, 90, -1, 5],
      });
      expect(rotation).toHaveBeenCalledWith({
        x: 1,
        y: 2,
        z: 3,
        timestamp: 1000,
      });
      expect(orientation).toHaveBeenCalledWith(
        expect.objectContaining({ beta: 0, gamma: 0, timestamp: 1000 }),
      );
      expect(heading).toHaveBeenCalledWith({
        magneticHeading: 90,
        trueHeading: null,
        accuracy: 5,
        timestamp: 1000,
      });
    });

    it('keeps the interval it was asked for when the options change after', async () => {
      const shell = stubShell();
      const { motion } = createMotion();
      const options = { interval: 80 };
      const heading = motion.heading(options);
      options.interval = 5;
      heading.subscribe();
      await settle();
      expect(shell.watching('heading')).toEqual([[expect.any(Number), 80]]);
    });

    it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
      const shell = stubShell();
      const { motion, injector } = createMotion();
      const complete = vi.fn();
      const orientation = motion.orientation();
      orientation.subscribe({ complete });
      await settle();

      (injector as unknown as { destroy(): void }).destroy();
      expect(complete).toHaveBeenCalledOnce();
      await settle();
      // Destroying told the shell; completing doesn't tell it again.
      expect(shell.module.removeWatch).toHaveBeenCalledOnce();

      const late = vi.fn();
      orientation.subscribe({ complete: late });
      motion.acceleration().subscribe({ complete: late });
      expect(late).toHaveBeenCalledTimes(2);
      await settle();
      // Only the first subscription reached the shell.
      expect(shell.module.addWatch).toHaveBeenCalledOnce();
    });
  });

  it('removes a shake handler once however it is removed', async () => {
    const shell = stubShell();
    const { motion, injector } = createMotion();
    const child: EnvironmentInjector = createEnvironmentInjector(
      [],
      injector as EnvironmentInjector,
    );
    const stop = motion.onShake(vi.fn(), { injector: child });
    await settle();
    child.destroy();
    stop();
    await settle();

    expect(shell.module.removeWatch).toHaveBeenCalledOnce();
  });

  it('reports the sensors the shell has', async () => {
    stubShell({ acceleration: true, rotation: false, heading: true });
    await expect(createMotion().motion.availability()).resolves.toEqual({
      acceleration: true,
      rotation: false,
      orientation: false,
      heading: true,
      steps: false,
    });
  });

  // Lynx Explorer, and an app built without angular.json's motion.
  it('reports no sensors, and never throws, without the module', async () => {
    vi.stubGlobal('NativeModules', {});
    const { motion } = createMotion();
    await expect(motion.availability()).resolves.toEqual({
      acceleration: false,
      rotation: false,
      orientation: false,
      heading: false,
      steps: false,
    });
    const stop = motion.watchAcceleration(() => undefined);
    await settle();
    stop();
    await settle();
  });

  it('takes options left out of a watch as none', async () => {
    const shell = stubShell();
    createMotion().motion.watchAcceleration(
      undefined as unknown as object,
      () => undefined,
    );
    await settle();
    expect(shell.watching('acceleration')).toEqual([[expect.any(Number), 16]]);
  });

  it("carries on when the shell's event can't be listened to", async () => {
    vi.stubGlobal('NativeModules', {});
    vi.stubGlobal('lynx', {
      getJSModule: () => ({
        addListener: () => {
          throw new Error('No background thread');
        },
      }),
    });
    createMotion().motion.onShake(() => undefined);
    await settle();
  });

  // A spec that renders as the web preview hears the testing library's
  // module, as on a phone, not the browser's events.
  it('uses the native module under the testing library, even as the web preview', async () => {
    const shell = stubShell();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    vi.stubGlobal('lynxTestingEnv', {});
    const { motion } = createMotion();
    motion.watchAcceleration(() => undefined);
    await settle();
    expect(shell.watching('acceleration')).toEqual([[expect.any(Number), 16]]);
    await expect(motion.availability()).resolves.toEqual({
      acceleration: true,
      rotation: true,
      orientation: true,
      heading: true,
      steps: false,
    });
  });

  describe('in the web preview', () => {
    const stubPage = () => {
      const listeners = new Map<string, Set<(event: object) => void>>();
      const page = {
        DeviceMotionEvent: class {},
        DeviceOrientationEvent: class {},
        addEventListener: (type: string, listener: (event: object) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(listener);
        },
        removeEventListener: (
          type: string,
          listener: (event: object) => void,
        ) => listeners.get(type)?.delete(listener),
      };
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      vi.stubGlobal('parent', page);
      // The web preview spaces samples by performance.now(): the tests move
      // both clocks together through Date.now().
      vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
      const module = { addWatch: vi.fn(), removeWatch: vi.fn() };
      vi.stubGlobal('NativeModules', { AngularLynxMotion: module });
      return {
        module,
        listeners,
        fire: (type: string, event: object) =>
          listeners.get(type)?.forEach((listener) => listener(event)),
      };
    };

    it("reads the page's sensor events, and removes them once nothing watches", () => {
      const page = stubPage();
      vi.spyOn(Date, 'now').mockReturnValue(1000);
      const { motion } = createMotion();
      const acceleration = vi.fn();
      const rotation = vi.fn();
      const orientation = vi.fn();
      const heading = vi.fn();
      const stops = [
        motion.watchAcceleration(acceleration),
        motion.watchRotation(rotation),
        motion.watchOrientation(orientation),
        motion.watchHeading(heading),
      ];
      // The page's events, not the shell's module.
      expect(page.module.addWatch).not.toHaveBeenCalled();

      page.fire('devicemotion', {
        accelerationIncludingGravity: { x: 1, y: 2, z: 9 },
        rotationRate: { alpha: 180, beta: 90, gamma: -90 },
      });
      expect(acceleration).toHaveBeenCalledWith({
        x: 1,
        y: 2,
        z: 9,
        timestamp: 1000,
      });
      const rate = rotation.mock.calls[0]![0];
      expect(rate.x).toBeCloseTo(Math.PI / 2);
      expect(rate.y).toBeCloseTo(-Math.PI / 2);
      expect(rate.z).toBeCloseTo(Math.PI);

      page.fire('deviceorientation', {
        alpha: 10,
        beta: 20,
        gamma: 30,
        absolute: false,
        webkitCompassHeading: 270,
        webkitCompassAccuracy: 10,
      });
      expect(orientation).toHaveBeenCalledWith({
        alpha: 10,
        beta: 20,
        gamma: 30,
        timestamp: 1000,
      });
      expect(heading).toHaveBeenLastCalledWith({
        magneticHeading: 270,
        trueHeading: null,
        accuracy: 10,
        timestamp: 1000,
      });

      vi.spyOn(Date, 'now').mockReturnValue(2000);
      page.fire('deviceorientationabsolute', { alpha: 90, beta: 0, gamma: 0 });
      expect(heading).toHaveBeenLastCalledWith({
        magneticHeading: 270,
        trueHeading: null,
        accuracy: null,
        timestamp: 2000,
      });
      // Events without readings are left alone.
      page.fire('devicemotion', {});
      // A browser can leave any reading null: a sample promises numbers.
      page.fire('devicemotion', {
        accelerationIncludingGravity: { x: 1, y: null, z: 9 },
        rotationRate: { alpha: 1, beta: null, gamma: 1 },
      });
      page.fire('deviceorientation', { alpha: 30, beta: null, gamma: null });
      page.fire('deviceorientationabsolute', {
        alpha: 30,
        beta: null,
        gamma: 0,
      });
      expect(rotation).toHaveBeenCalledOnce();
      expect(orientation).toHaveBeenCalledOnce();
      page.fire('deviceorientation', { alpha: null });
      // Safari's accuracy is -1 while the compass is uncalibrated.
      vi.spyOn(Date, 'now').mockReturnValue(3000);
      page.fire('deviceorientation', {
        alpha: null,
        webkitCompassHeading: 12,
        webkitCompassAccuracy: -1,
      });
      expect(heading).toHaveBeenLastCalledWith({
        magneticHeading: 12,
        trueHeading: null,
        accuracy: null,
        timestamp: 3000,
      });
      page.fire('deviceorientationabsolute', { alpha: null });
      // Safari's heading is negative when it has no direction.
      vi.spyOn(Date, 'now').mockReturnValue(4000);
      page.fire('deviceorientation', { alpha: null, webkitCompassHeading: -1 });
      expect(acceleration).toHaveBeenCalledOnce();
      expect(heading).toHaveBeenCalledTimes(3);

      // A browser that sends only absolute orientation sends it here too.
      page.fire('deviceorientation', {
        alpha: 300,
        beta: 1,
        gamma: 2,
        absolute: true,
      });
      expect(orientation).toHaveBeenLastCalledWith({
        alpha: 300,
        beta: 1,
        gamma: 2,
        timestamp: 4000,
      });
      // And its compass with it, as from deviceorientationabsolute.
      expect(heading).toHaveBeenLastCalledWith(
        expect.objectContaining({ trueHeading: null, timestamp: 4000 }),
      );
      expect(heading.mock.lastCall![0].magneticHeading).toBeCloseTo(60);

      stops.forEach((stop) => stop());
      expect([...page.listeners.values()].every((set) => set.size === 0)).toBe(
        true,
      );
    });

    it("emits the page's samples to a subscription, and removes the page's listeners once it ends", () => {
      const page = stubPage();
      vi.spyOn(Date, 'now').mockReturnValue(1000);
      const { motion } = createMotion();
      const heading = vi.fn();
      const subscription = motion.heading().subscribe(heading);

      page.fire('deviceorientation', { webkitCompassHeading: 45 });
      expect(heading).toHaveBeenCalledWith({
        magneticHeading: 45,
        trueHeading: null,
        accuracy: null,
        timestamp: 1000,
      });
      expect(page.module.addWatch).not.toHaveBeenCalled();

      subscription.unsubscribe();
      expect([...page.listeners.values()].every((set) => set.size === 0)).toBe(
        true,
      );
    });

    it('starts a fresh shake detector for each new listener', () => {
      const page = stubPage();
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { motion } = createMotion();
      // The acceleration watch keeps the page's events on throughout.
      motion.watchAcceleration(() => undefined);
      const stopFirst = motion.onShake(() => undefined);
      const fast = () =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: 20, y: 0, z: 9 },
        });
      for (now = 0; now <= 200; now += 100) fast();
      stopFirst();
      now = 240;
      const shaken = vi.fn();
      motion.onShake(shaken);
      // One sample after it started: the three before were the old
      // listener's, and can't make this a shake.
      now = 260;
      fast();
      expect(shaken).not.toHaveBeenCalled();
    });

    it("spaces the page's samples by a clock the system's time can't move back", () => {
      const page = stubPage();
      let wall = 100_000;
      let mono = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => wall);
      vi.spyOn(performance, 'now').mockImplementation(() => mono);
      const { motion } = createMotion();
      const samples: number[] = [];
      motion.watchAcceleration(({ timestamp }) => samples.push(timestamp));
      const sample = () =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
        });
      sample();
      // The system's time goes back a minute; 20 ms pass.
      wall = 40_000;
      mono = 20;
      sample();
      expect(samples).toEqual([100_000, 40_000]);
    });

    it('spaces samples by Date.now() where there is no performance clock', () => {
      const page = stubPage();
      vi.stubGlobal('performance', undefined);
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { motion } = createMotion();
      const samples: number[] = [];
      motion.watchAcceleration(({ timestamp }) => samples.push(timestamp));
      for (; now <= 40; now += 20) {
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
        });
      }
      expect(samples).toEqual([0, 20, 40]);
    });

    it('skips a watch or a shake handler that an earlier one stopped during the same event', () => {
      const page = stubPage();
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { motion } = createMotion();
      let stopWatch: () => void = () => undefined;
      const firstWatch = vi.fn(() => stopWatch());
      motion.watchAcceleration(firstWatch);
      const laterWatch = vi.fn();
      stopWatch = motion.watchAcceleration(laterWatch);
      let stopShake: () => void = () => undefined;
      const firstShake = vi.fn(() => stopShake());
      motion.onShake(firstShake);
      const laterShake = vi.fn();
      stopShake = motion.onShake(laterShake);
      for (; now <= 400; now += 20) {
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: now % 40 ? 20 : -20, y: 0, z: 9 },
        });
      }
      // The first ones ran, and stopped the later ones before their turn.
      expect(firstWatch).toHaveBeenCalled();
      expect(firstShake).toHaveBeenCalledOnce();
      expect(laterWatch).not.toHaveBeenCalled();
      expect(laterShake).not.toHaveBeenCalled();
    });

    // An event's readings were measured before its first handler ran, so a
    // watch or a shake handler one of them starts never takes them.
    it('gives a watch or a shake handler started during an event none of its readings', () => {
      const page = stubPage();
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { motion } = createMotion();
      const rotation = vi.fn();
      const heading = vi.fn();
      const shaken = vi.fn();
      let started = false;
      motion.watchAcceleration(() => {
        if (started) return;
        started = true;
        motion.watchRotation(rotation);
      });
      motion.watchOrientation(() => motion.watchHeading(heading));
      // Keeps the detector listening from the first sample.
      motion.onShake(() => undefined);
      const fast = () =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: now % 40 ? 20 : -20, y: 0, z: 9 },
          rotationRate: { alpha: 1, beta: 2, gamma: 3 },
        });
      // Up to the sample before the one that finishes a shake (at 260 ms).
      for (; now < 260; now += 20) fast();
      expect(rotation).toHaveBeenCalledTimes(12);
      // A watch that starts a shake handler during the event that finishes it.
      motion.watchAcceleration(() => motion.onShake(shaken));
      fast();
      page.fire('deviceorientation', {
        alpha: 1,
        beta: 2,
        gamma: 3,
        webkitCompassHeading: 90,
      });
      expect(rotation).toHaveBeenCalledTimes(13);
      expect(shaken).not.toHaveBeenCalled();
      expect(heading).not.toHaveBeenCalled();
    });

    it("hears a shake in the page's motion", () => {
      const page = stubPage();
      let now = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { motion } = createMotion();
      const shaken = vi.fn();
      motion.onShake(shaken);
      for (; now <= 400; now += 20) {
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: now % 40 ? 20 : -20, y: 0, z: 9 },
        });
      }
      expect(shaken).toHaveBeenCalledOnce();
    });

    // Issue #1021: a watch's last reading, held back as too soon, was
    // dropped, and a browser sends orientation only as it changes: a phone
    // put down left a slow watch on the reading before.
    it('hands over a reading that came too soon once nothing newer comes within the interval', () => {
      vi.useFakeTimers({ now: 0 });
      const page = stubPage();
      const { motion } = createMotion();
      const headings: [number, number][] = [];
      motion.watchHeading(
        { interval: 1000 },
        ({ magneticHeading, timestamp }) =>
          headings.push([magneticHeading, timestamp]),
      );
      const turn = (heading: number) =>
        page.fire('deviceorientation', { webkitCompassHeading: heading });
      turn(0);
      vi.advanceTimersByTime(200);
      turn(45);
      expect(headings).toEqual([[0, 0]]);
      // A newer one replaces it, and the wait starts again from it.
      vi.advanceTimersByTime(100);
      turn(50);
      vi.advanceTimersByTime(999);
      expect(headings).toEqual([[0, 0]]);
      // The phone stays still: an interval after the latest, it arrives.
      vi.advanceTimersByTime(1);
      expect(headings).toEqual([
        [0, 0],
        [50, 300],
      ]);
      // Its own time counts as the last, an interval ago, so the phone
      // turning again is heard at once rather than an interval later.
      turn(60);
      expect(headings.at(-1)).toEqual([60, 1300]);
      // And nothing more comes while it stays still.
      vi.advanceTimersByTime(5000);
      expect(headings).toHaveLength(3);
    });

    // A timer can't wait longer than 2³¹−1 ms: a browser fires a longer one
    // at once, and the held reading's timer would wait again, and again.
    it('keeps an interval to the longest a timer can wait', () => {
      vi.useFakeTimers({ now: 0 });
      const page = stubPage();
      const { motion } = createMotion();
      const samples: number[] = [];
      motion.watchAcceleration({ interval: 1e12 }, ({ timestamp }) =>
        samples.push(timestamp),
      );
      const sample = () =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
        });
      sample();
      vi.advanceTimersByTime(50);
      sample();
      const timeouts = vi.spyOn(globalThis, 'setTimeout');
      vi.advanceTimersByTime(1000);
      expect(timeouts).not.toHaveBeenCalled();
      // It arrives once the longest wait has passed with nothing newer.
      vi.advanceTimersByTime(2 ** 31 - 1);
      expect(samples).toEqual([0, 50]);
    });

    it('hands over a due reading in place of the one held, and nothing after it', () => {
      vi.useFakeTimers({ now: 0 });
      const page = stubPage();
      const { motion } = createMotion();
      const samples: number[] = [];
      motion.watchAcceleration({ interval: 100 }, ({ x }) => samples.push(x));
      const sample = (x: number) =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x, y: 0, z: 9.8 },
        });
      sample(1);
      vi.advanceTimersByTime(50);
      sample(2);
      vi.advanceTimersByTime(50);
      sample(3);
      vi.advanceTimersByTime(1000);
      expect(samples).toEqual([1, 3]);
    });

    it('forgets a held reading when its watch stops, or the app is destroyed', () => {
      vi.useFakeTimers({ now: 0 });
      const page = stubPage();
      const { motion, injector } = createMotion();
      const stopped = vi.fn();
      const destroyed = vi.fn();
      const stop = motion.watchAcceleration({ interval: 100 }, stopped);
      motion.watchAcceleration({ interval: 100 }, destroyed);
      const sample = () =>
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
        });
      sample();
      vi.advanceTimersByTime(50);
      sample();
      stop();
      (injector as unknown as { destroy(): void }).destroy();
      vi.advanceTimersByTime(1000);
      expect(stopped).toHaveBeenCalledOnce();
      expect(destroyed).toHaveBeenCalledOnce();
      expect([...page.listeners.values()].every((set) => set.size === 0)).toBe(
        true,
      );
    });

    // Issue #1021: the web preview stamped a shake with Date.now() and
    // skipped it for a handler that noted a later Date.now() as it started.
    it("hears a shake for the handlers listening, whatever the system's clock did", () => {
      const page = stubPage();
      let wall = 100_000;
      let mono = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => wall);
      vi.spyOn(performance, 'now').mockImplementation(() => mono);
      const { motion } = createMotion();
      const shaken = vi.fn();
      motion.onShake(shaken);
      // The system's time goes back a minute as the person shakes the phone.
      wall = 40_000;
      for (; mono <= 400; mono += 20) {
        page.fire('devicemotion', {
          accelerationIncludingGravity: { x: mono % 40 ? 20 : -20, y: 0, z: 9 },
        });
      }
      expect(shaken).toHaveBeenCalledOnce();
    });

    it('reports nothing in a browser without the events', async () => {
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      vi.stubGlobal('parent', undefined);
      await expect(createMotion().motion.availability()).resolves.toEqual({
        acceleration: false,
        rotation: false,
        orientation: false,
        heading: false,
        steps: false,
      });
    });

    it('reports what the browser has events for', async () => {
      stubPage();
      await expect(createMotion().motion.availability()).resolves.toEqual({
        acceleration: true,
        rotation: true,
        orientation: true,
        heading: true,
        steps: false,
      });
    });
  });
});
