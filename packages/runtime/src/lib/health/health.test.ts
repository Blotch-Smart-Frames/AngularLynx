// @vitest-environment jsdom
import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type HealthData, type HealthError, LynxHealth } from './health';

const DAY = {
  start: new Date(Date.UTC(2026, 11, 24)),
  end: new Date(Date.UTC(2026, 11, 25)),
};
const RANGE = { start: DAY.start.getTime(), end: DAY.end.getTime() };

/**
 * Gives the host a health module that answers each method with `answers`'.
 */
const stubModule = (answers: Record<string, unknown> = {}) => {
  const method = (name: string) =>
    vi.fn((_options: unknown, done: (value: unknown) => void) =>
      done(answers[name]),
    );
  const module = {
    permission: method('permission'),
    requestPermission: method('requestPermission'),
    refused: method('refused'),
    readings: method('readings'),
    sleep: method('sleep'),
    activityRings: method('activityRings'),
    workouts: method('workouts'),
    watch: vi.fn(),
  };
  vi.stubGlobal('NativeModules', { AngularLynxHealth: module });
  return module;
};

const health = () => TestBed.inject(LynxHealth);

const rejection = async (promise: Promise<unknown>): Promise<HealthError> => {
  try {
    await promise;
  } catch (error) {
    return error as HealthError;
  }
  throw new Error('It resolved.');
};

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => vi.unstubAllGlobals());

describe('LynxHealth.permission and requestPermission', () => {
  it('resolves with what the module answers, for the data it names', async () => {
    const module = stubModule({
      permission: { permission: 'undetermined' },
      requestPermission: { permission: 'asked' },
    });
    await expect(health().permission(['steps', 'sleep'])).resolves.toBe(
      'undetermined',
    );
    await expect(
      health().requestPermission(['activityRings', 'workouts']),
    ).resolves.toBe('asked');
    expect(module.permission.mock.calls[0]![0]).toEqual({
      data: ['steps', 'sleep'],
    });
    expect(module.requestPermission.mock.calls[0]![0]).toEqual({
      data: ['activityRings', 'workouts'],
    });
  });

  it('is unsupported on a device without Health data, without the module, and in the web preview', async () => {
    stubModule({ permission: { permission: 'unsupported' } });
    await expect(health().permission(['steps'])).resolves.toBe('unsupported');
    vi.stubGlobal('NativeModules', {});
    await expect(health().requestPermission(['steps'])).resolves.toBe(
      'unsupported',
    );
    const module = stubModule({ permission: { permission: 'asked' } });
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    await expect(health().permission(['steps'])).resolves.toBe('unsupported');
    expect(module.permission).not.toHaveBeenCalled();
  });

  it('is undetermined when the module says nothing', async () => {
    stubModule();
    await expect(health().permission(['steps'])).resolves.toBe('undetermined');
  });

  it("rejects with the module's error, or its own message for one without", async () => {
    stubModule({
      requestPermission: { error: 'permission-denied', message: 'Closed.' },
      permission: { error: 'made-up' },
    });
    expect(
      await rejection(health().requestPermission(['steps'])),
    ).toMatchObject({
      name: 'HealthError',
      code: 'permission-denied',
      message: 'Closed.',
    });
    expect(await rejection(health().permission(['steps']))).toMatchObject({
      code: 'failed',
      message: "The health data couldn't be read.",
    });
  });

  it.each([
    [[], 'Name some health data to read.'],
    [['steps', 'mood'], '"mood" isn\'t health data LynxHealth reads.'],
  ])('throws a TypeError before asking anything: %j', async (data, text) => {
    const module = stubModule();
    await expect(health().requestPermission(data as never)).rejects.toThrow(
      new TypeError(text),
    );
    expect(module.requestPermission).not.toHaveBeenCalled();
  });
});

describe('HealthError.readableFrom', () => {
  it('says from when the app can read, for a range that starts too early', async () => {
    const readableFrom = Date.UTC(2026, 11, 1);
    const answer = { error: 'unavailable', message: 'Too old.', readableFrom };
    stubModule({ readings: answer, sleep: answer, workouts: answer });
    for (const read of [
      health().readings({ metric: 'steps', ...DAY }),
      health().sleep(DAY),
      health().workouts(DAY),
    ]) {
      const error = await rejection(read);
      expect(error.code).toBe('unavailable');
      expect(error.readableFrom).toEqual(new Date(readableFrom));
    }
  });

  it('is undefined for every other error', async () => {
    stubModule({ readings: { error: 'unavailable' } });
    const error = await rejection(
      health().readings({ metric: 'steps', ...DAY }),
    );
    expect(error.readableFrom).toBeUndefined();
  });
});

describe('LynxHealth.refused', () => {
  it('answers about the data it was called with, though the array changes', async () => {
    stubModule({ refused: { refused: ['steps'] } });
    const data: HealthData[] = ['steps'];
    const refused = health().refused(data);
    data.length = 0;
    await expect(refused).resolves.toEqual(['steps']);
  });

  it('names what the person refused, where the phone says', async () => {
    const module = stubModule({ refused: { refused: ['sleep', 'mood'] } });
    await expect(health().refused(['steps', 'sleep'])).resolves.toEqual([
      'sleep',
    ]);
    expect(module.refused.mock.calls[0]![0]).toEqual({
      data: ['steps', 'sleep'],
    });
    stubModule({ refused: { refused: [] } });
    await expect(health().refused(['steps'])).resolves.toEqual([]);
  });

  it("is undefined where the phone doesn't, as on iOS, and without Health data", async () => {
    // The iOS shell's module has no such method.
    const { refused: _, ...ios } = stubModule();
    vi.stubGlobal('NativeModules', { AngularLynxHealth: ios });
    await expect(health().refused(['steps'])).resolves.toBeUndefined();
    vi.stubGlobal('NativeModules', {});
    await expect(health().refused(['steps'])).resolves.toBeUndefined();
    stubModule({ refused: {} });
    await expect(health().refused(['steps'])).resolves.toBeUndefined();
  });

  it('throws a TypeError before asking anything', async () => {
    const module = stubModule();
    await expect(health().refused([])).rejects.toThrow(TypeError);
    expect(module.refused).not.toHaveBeenCalled();
  });
});

describe('LynxHealth.readings', () => {
  it('reads a metric by the day, leaving out what it cannot read', async () => {
    const module = stubModule({
      readings: {
        readings: [
          { ...RANGE, value: 8214 },
          { ...RANGE, value: 61, min: 48, max: 132 },
          { ...RANGE, value: Number.NaN },
          { start: RANGE.start, value: 3 },
          { end: RANGE.end, value: 3 },
        ],
      },
    });
    await expect(
      health().readings({ metric: 'steps', ...DAY }),
    ).resolves.toEqual([
      { ...DAY, value: 8214 },
      { ...DAY, value: 61, min: 48, max: 132 },
    ]);
    expect(module.readings.mock.calls[0]![0]).toEqual({
      metric: 'steps',
      every: 'day',
      ...RANGE,
    });
  });

  it('reads by the hour, and resolves with none when the module sends no list', async () => {
    const module = stubModule({ readings: {} });
    await expect(
      health().readings({ metric: 'heartRate', every: 'hour', ...DAY }),
    ).resolves.toEqual([]);
    expect(module.readings.mock.calls[0]![0]).toMatchObject({ every: 'hour' });
  });

  it("says how a heart rate's variability was measured, which differs by platform", async () => {
    const read = (metric: 'heartRateVariability' | 'heartRate') =>
      health().readings({ metric, ...DAY });
    stubModule({
      readings: { readings: [{ ...RANGE, value: 42, measure: 'rmssd' }] },
    });
    await expect(read('heartRateVariability')).resolves.toEqual([
      { ...DAY, value: 42, measure: 'rmssd' },
    ]);
    stubModule({ readings: { readings: [{ ...RANGE, value: 61 }] } });
    await expect(read('heartRateVariability')).resolves.toEqual([
      { ...DAY, value: 61, measure: 'sdnn' },
    ]);
    await expect(read('heartRate')).resolves.toEqual([{ ...DAY, value: 61 }]);
  });

  it('rejects while the phone is locked, and where the host has no Health data', async () => {
    stubModule({ readings: { error: 'locked' } });
    const locked = await rejection(
      health().readings({ metric: 'steps', ...DAY }),
    );
    expect(locked.code).toBe('locked');
    expect(locked.message).toContain('locked');
    vi.stubGlobal('NativeModules', {});
    const missing = await rejection(
      health().readings({ metric: 'steps', ...DAY }),
    );
    expect(missing.code).toBe('unavailable');
    expect(missing.message).toContain('permissions.health');
  });

  it.each([
    [{ metric: 'mood' }, '"mood" isn\'t a metric LynxHealth reads.'],
    [{ metric: 'sleep' }, '"sleep" isn\'t a metric LynxHealth reads.'],
    [{ start: new Date(Number.NaN) }, "A range's start must be a valid Date."],
    [{ end: 0 }, "A range's end must be a valid Date."],
    [{ start: DAY.end, end: DAY.start }, "A range can't end before it starts."],
  ])('throws a TypeError before asking anything: %j', async (bad, text) => {
    const module = stubModule();
    await expect(
      health().readings({ metric: 'steps', ...DAY, ...bad } as never),
    ).rejects.toThrow(new TypeError(text));
    expect(module.readings).not.toHaveBeenCalled();
  });
});

describe('LynxHealth.sleep', () => {
  it('reads the parts of the night, leaving out what it does not know', async () => {
    const module = stubModule({
      sleep: {
        stages: [
          { ...RANGE, stage: 'deep', source: 'Watch' },
          { ...RANGE, stage: 'asleep', source: '' },
          { ...RANGE, stage: 'hibernating' },
          { stage: 'rem' },
        ],
      },
    });
    await expect(health().sleep(DAY)).resolves.toEqual([
      { ...DAY, stage: 'deep', source: 'Watch' },
      { ...DAY, stage: 'asleep' },
    ]);
    expect(module.sleep.mock.calls[0]![0]).toEqual(RANGE);
  });
});

describe('LynxHealth.activityRings', () => {
  it("reads each day's rings in order, empty where the module sends none", async () => {
    const module = stubModule({
      activityRings: {
        rings: [
          { date: RANGE.end, move: { value: 30, goal: 60, unit: 'minutes' } },
          {
            date: RANGE.start,
            move: { value: 412, goal: 500, unit: 'kilocalories' },
            exercise: { value: 32, goal: 30 },
            stand: { value: 9, goal: 12 },
          },
          { move: { value: 1, goal: 1 } },
          { date: RANGE.end + 1 },
        ],
      },
    });
    const none = { value: 0, goal: 0 };
    await expect(health().activityRings(DAY)).resolves.toEqual([
      {
        date: DAY.start,
        move: { value: 412, goal: 500, unit: 'kilocalories' },
        exercise: { value: 32, goal: 30 },
        stand: { value: 9, goal: 12 },
      },
      {
        date: DAY.end,
        move: { value: 30, goal: 60, unit: 'minutes' },
        exercise: none,
        stand: none,
      },
      {
        date: new Date(RANGE.end + 1),
        move: { ...none, unit: 'kilocalories' },
        exercise: none,
        stand: none,
      },
    ]);
    expect(module.activityRings.mock.calls[0]![0]).toEqual(RANGE);
  });
});

describe('LynxHealth.workouts', () => {
  it('reads each workout, with only what was recorded', async () => {
    const module = stubModule({
      workouts: {
        workouts: [
          {
            ...RANGE,
            activity: 'running',
            duration: 1800,
            energy: 320.5,
            distance: 5012,
            source: 'Watch',
          },
          { ...RANGE, source: '' },
          { activity: 'yoga' },
        ],
      },
    });
    await expect(health().workouts(DAY)).resolves.toEqual([
      {
        ...DAY,
        activity: 'running',
        duration: 1800,
        energy: 320.5,
        distance: 5012,
        source: 'Watch',
      },
      { ...DAY, activity: 'other', duration: 86400 },
    ]);
    expect(module.workouts.mock.calls[0]![0]).toEqual(RANGE);
  });
});

describe('LynxHealth.changes', () => {
  it('watches the data it names, and refuses what it does not know', async () => {
    const module = stubModule();
    health().changes(['steps', 'workouts']).subscribe();
    await vi.waitFor(() => expect(module.watch).toHaveBeenCalled());
    expect(module.watch.mock.calls[0]![1]).toEqual({
      data: ['steps', 'workouts'],
    });
    expect(() => health().changes(['mood' as never])).toThrow(TypeError);
  });
});
