/**
 * LynxMotion under the testing library: the setup gives the environment's
 * background thread an AngularLynxMotion module standing for a phone with
 * every sensor, and emitMotion(), setHeading() and shakeDevice() send its
 * samples through it as the shells do.
 */

import { Component, inject, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxMotion } from '@blotch/angular-lynx';
import { describe, expect, it, vi } from 'vitest';
import {
  emitMotion,
  render,
  screen,
  setHeading,
  shakeDevice,
  waitForUpdate,
} from './index.js';
import { installMotionModule } from './motion.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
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
  readonly gravity = signal('none');
  readonly spin = signal('none');
  readonly tilt = signal('none');
  readonly heading = signal('none');
  readonly shakes = signal(0);
  readonly sensors = signal('…');
  readonly stopTilt: () => void;

  constructor() {
    this.#motion.watchAcceleration({ interval: 100 }, ({ z }) =>
      this.gravity.set(z.toFixed(1)),
    );
    this.#motion.watchRotation(({ z }) => this.spin.set(z.toFixed(1)));
    this.stopTilt = this.#motion.watchOrientation(({ beta, gamma }) =>
      this.tilt.set(`${Math.round(beta)},${Math.round(gamma)}`),
    );
    this.#motion.watchHeading(({ magneticHeading, trueHeading, accuracy }) =>
      this.heading.set(`${magneticHeading} ${trueHeading} ${accuracy}`),
    );
    this.#motion.onShake(() => this.shakes.update((count) => count + 1));
    void this.#motion
      .availability()
      .then((available) =>
        this.sensors.set(
          Object.values(available).every(Boolean) ? 'all' : 'some',
        ),
      );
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

  it('takes a sample too soon for a watch as the phone does: it skips it', async () => {
    await render(Readout);
    await settle();
    emitMotion({ acceleration: { x: 0, y: 0, z: 1 }, timestamp: 1000 });
    // 50 ms later, under the watch's interval of 100.
    emitMotion({ acceleration: { x: 0, y: 0, z: 2 }, timestamp: 1050 });
    await settle();
    expect(screen.getByText('Gravity 1.0')).toBeInTheDocument();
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
    shakeDevice();
    await settle();
    expect(shaken).toHaveBeenCalledOnce();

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
      standIn!({ shake: [Date.now() + 5000] });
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
    ]);
  });
});
