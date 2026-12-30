// @vitest-environment jsdom
import '@angular/compiler';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  provideZonelessChangeDetection,
  runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxNativeModule } from '../native-module/native-module';
import {
  LiveActivityError,
  type LiveActivityGone,
  type LiveActivityStart,
  LynxLiveActivities,
} from './live-activities';

type Done = (answer?: unknown) => void;

/**
 * A method of the module's that calls back with `answer`.
 */
const answering = (answer?: unknown) =>
  vi.fn((...args: unknown[]) => (args.at(-1) as Done)(answer));

const stubModule = (methods: Record<string, unknown> = {}) => {
  let count = 0;
  const module = {
    status: answering({ state: 'on', prominent: true }),
    start: vi.fn((_request: object, done: Done) =>
      done({ id: `activity-${++count}` }),
    ),
    update: answering({ shown: true }),
    end: answering({}),
    running: answering({ activities: [] }),
    takeGone: answering({ activities: [] }),
    ...methods,
  };
  vi.stubGlobal('NativeModules', { AngularLynxLiveActivities: module });
  return module as Record<keyof typeof module, ReturnType<typeof vi.fn>>;
};

/**
 * Starts an app with the service. Its host has the emitter unless it's `null`.
 */
const app = (options: { emitter?: null; refuses?: true } = {}) => {
  const listeners = new Set<() => void>();
  const refuse = () => {
    throw new Error('No background thread.');
  };
  const emitter = {
    addListener: options.refuses
      ? refuse
      : (_name: string, listener: () => void) => void listeners.add(listener),
    removeListener: options.refuses
      ? refuse
      : (_name: string, listener: () => void) =>
          void listeners.delete(listener),
  };
  const handleError = vi.fn();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: ErrorHandler, useValue: { handleError } },
      {
        provide: LynxNativeModule,
        useValue: {
          getJSModule: () => (options.emitter === null ? undefined : emitter),
        },
      },
    ],
  });
  return {
    activities: TestBed.inject(LynxLiveActivities),
    listeners,
    handleError,
  };
};

/**
 * Lets every promise that can settle do so.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const requestOf = (method: ReturnType<typeof vi.fn>, call = 0) => {
  const request = method.mock.calls[call]![0] as { content?: string };
  return {
    ...request,
    ...(request.content && { content: JSON.parse(request.content) }),
  };
};

describe('LynxLiveActivities', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  describe('status()', () => {
    it('is what the phone says', async () => {
      stubModule();
      await expect(app().activities.status()).resolves.toEqual({
        state: 'on',
        prominent: true,
      });
      stubModule({ status: answering({ state: 'ask', prominent: 1 }) });
      await expect(app().activities.status()).resolves.toEqual({
        state: 'ask',
        prominent: false,
      });
    });

    it('is unavailable for a phone too old, or a state it made up', async () => {
      for (const state of ['unavailable', 'later', undefined]) {
        stubModule({ status: answering({ state, prominent: true }) });
        await expect(app().activities.status()).resolves.toEqual({
          state: 'unavailable',
          prominent: false,
        });
      }
    });

    it('is unavailable on a host without the module', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(app().activities.status()).resolves.toEqual({
        state: 'unavailable',
        prominent: false,
      });
    });
  });

  describe('start()', () => {
    it('hands the phone what to show and the page a tap opens', async () => {
      const native = stubModule();
      const activity = await app().activities.start('delivery', {
        title: 'Sam is on the way',
        text: 'Order 42',
        shortText: '12 min',
        progress: 0.6,
        endsAt: new Date(1_800_000_000_000),
        values: { driver: 'Sam', stopsBefore: 2 },
        route: '/orders/42',
      });
      expect(requestOf(native.start)).toEqual({
        kind: 'delivery',
        route: '/orders/42',
        content: {
          title: 'Sam is on the way',
          text: 'Order 42',
          shortText: '12 min',
          progress: 0.6,
          endsAt: 1_800_000_000_000,
          values: { driver: 'Sam', stopsBefore: 2 },
        },
      });
      expect(activity).toMatchObject({
        id: 'activity-1',
        kind: 'delivery',
        route: '/orders/42',
      });
    });

    it('leaves out what the app does', async () => {
      const native = stubModule();
      const activity = await app().activities.start('timer', {
        title: 'Pasta',
      });
      expect(requestOf(native.start)).toEqual({
        kind: 'timer',
        content: { title: 'Pasta' },
      });
      expect(activity).not.toHaveProperty('route');
    });

    it.each<[string, unknown, new (message: string) => Error, string]>([
      ['no object', 'Pasta', TypeError, 'The content has to be an object.'],
      ['no title', {}, TypeError, 'title has to be text.'],
      [
        'a field it has none of',
        { title: 'Pasta', name: 'Pasta' },
        TypeError,
        'The content.name is not something it can have.',
      ],
      [
        'a time that is no Date',
        { title: 'Pasta', endsAt: 1000 },
        TypeError,
        'endsAt has to be a valid Date.',
      ],
      [
        'a Date without a time',
        { title: 'Pasta', endsAt: new Date(NaN) },
        TypeError,
        'endsAt has to be a valid Date.',
      ],
      [
        'too much progress',
        { title: 'Pasta', progress: 60 },
        RangeError,
        'progress has to be from 0 to 1, not 60.',
      ],
      [
        'values that have no names',
        { title: 'Pasta', values: [1] },
        TypeError,
        'values has to be an object.',
      ],
      [
        "a value JSON can't hold",
        { title: 'Pasta', values: { at: new Date(0) } },
        TypeError,
        '`values` can only have what JSON can hold, and "at" is Date.',
      ],
      [
        'an address for a route',
        { title: 'Pasta', route: 'https://example.com' },
        TypeError,
        'route "https://example.com" is not a route.',
      ],
      [
        'a route too long',
        { title: 'Pasta', route: `/${'a'.repeat(500)}` },
        RangeError,
        'route has 501 characters. A route has 500 at most.',
      ],
    ])(
      'refuses %s before it asks the phone',
      async (_, content, type, text) => {
        const native = stubModule();
        const started = app().activities.start(
          'timer',
          content as LiveActivityStart,
        );
        await expect(started).rejects.toThrow(type);
        await expect(started).rejects.toThrow(text);
        expect(native.start).not.toHaveBeenCalled();
      },
    );

    it("counts the content and the route by iOS's limit", async () => {
      stubModule();
      const { activities } = app();
      /**
       * `{"title":""}` and `{"route":"\/a"}` are 12 and 16 bytes.
       */
      const title = (length: number) => 'é'.repeat(length / 2);
      await expect(
        activities.start('timer', { title: title(4068), route: '/a' }),
      ).resolves.toBeDefined();
      await expect(
        activities.start('timer', { title: title(4070), route: '/a' }),
      ).rejects.toMatchObject({ code: 'too-large' });
      // iOS writes each slash as two characters.
      await expect(
        activities.start('timer', { title: '/'.repeat(2100) }),
      ).rejects.toMatchObject({ code: 'too-large' });
    });

    it.each([
      ['off', /status\(\) says whether/],
      ['background', /while the app is on the screen/],
      ['too-many', /as many live activities as it can/],
      ['too-large', /4 KB/],
      ['unavailable', /"liveActivities" in angular\.json/],
      ['unknown-kind', /none of the kind "timer"/],
    ])('rejects with %s', async (code, message) => {
      stubModule({ start: answering({ error: code }) });
      const started = app().activities.start('timer', { title: 'Pasta' });
      await expect(started).rejects.toBeInstanceOf(LiveActivityError);
      await expect(started).rejects.toMatchObject({
        name: 'LiveActivityError',
        code,
        message: expect.stringMatching(message),
      });
    });

    it('says what the phone does about an error', async () => {
      stubModule({
        start: answering({ error: 'invalid-values', message: 'No driver.' }),
      });
      await expect(
        app().activities.start('timer', { title: 'Pasta' }),
      ).rejects.toMatchObject({
        code: 'invalid-values',
        message: 'No driver.',
      });
      for (const answer of [{ error: 'odd', message: '' }, {}]) {
        stubModule({ start: answering(answer) });
        await expect(
          app().activities.start('timer', { title: 'Pasta' }),
        ).rejects.toMatchObject({
          code: 'failed',
          message: "The phone couldn't do it.",
        });
      }
    });

    it('rejects on a host without the module, and in the web preview', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(
        app().activities.start('timer', { title: 'Pasta' }),
      ).rejects.toMatchObject({ code: 'unavailable' });
      const native = stubModule();
      vi.stubGlobal('SystemInfo', { platform: 'web' });
      await expect(
        app().activities.start('timer', { title: 'Pasta' }),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(native.start).not.toHaveBeenCalled();
    });

    it('takes values an interface describes, and no others', () => {
      // oxlint-disable-next-line typescript/consistent-type-definitions -- As the app may have it.
      interface Delivery {
        driver: string;
        stopsBefore?: number;
      }
      // oxlint-disable-next-line typescript/consistent-type-definitions -- As the app may have it.
      interface Dated {
        at: Date;
      }
      const { activities } = app();
      /**
       * Checked by the compiler, and never run.
       */
      const compiled = async (delivery: Delivery, dated: Dated) => {
        const title = 'Sam';
        const activity = await activities.start<Delivery>('delivery', {
          title,
          values: delivery,
        });
        await activity.update({ title, values: { driver: 'Sam' } });
        // @ts-expect-error The Swift has no such value.
        await activity.update({ title, values: { rider: 'Sam' } });
        const [running] = await activities.running<Delivery>('delivery');
        await running?.update({ title, values: delivery });
        const inferred = await activities.start('delivery', {
          title,
          values: { stopsBefore: 3 },
        });
        await inferred.update({ title, values: { stopsBefore: 2 } });
        // @ts-expect-error It was a number.
        await inferred.update({ title, values: { stopsBefore: 'two' } });
        await activity.end({ remove: 'now' });
        // @ts-expect-error Content has a title.
        await activity.end({ text: 'Here' });
        // @ts-expect-error A Date isn't JSON.
        await activities.start('delivery', { title, values: dated });
      };
      expect(compiled).toBeDefined();
    });
  });

  describe('a live activity', () => {
    it('shows other content, for as long as it is shown', async () => {
      const native = stubModule();
      const activity = await app().activities.start('timer', {
        title: 'Pasta',
        text: 'Boiling',
      });
      await expect(
        activity.update({ title: 'Pasta', progress: 1 }),
      ).resolves.toBe(true);
      expect(requestOf(native.update)).toEqual({
        id: 'activity-1',
        content: { title: 'Pasta', progress: 1 },
      });
      native.update.mockImplementation((_request, done: Done) =>
        done({ shown: false }),
      );
      await expect(activity.update({ title: 'Done' })).resolves.toBe(false);
    });

    it('takes no route later, and counts the one it has', async () => {
      const native = stubModule();
      const activity = await app().activities.start('timer', {
        title: 'Pasta',
        route: `/${'a'.repeat(400)}`,
      });
      await expect(
        activity.update({ title: 'Pasta', route: '/b' } as never),
      ).rejects.toThrow('The content.route is not something it can have.');
      await expect(
        activity.update({ title: 'a'.repeat(3700) }),
      ).rejects.toMatchObject({ code: 'too-large' });
      expect(native.update).not.toHaveBeenCalled();
    });

    it('ends with what it shows, or with something else', async () => {
      const native = stubModule();
      const activity = await app().activities.start('timer', {
        title: 'Pasta',
      });
      await activity.end();
      await activity.end({ title: 'Done', remove: 'now' });
      await activity.end({ remove: new Date(5000) });
      expect(
        native.end.mock.calls.map((_, call) => requestOf(native.end, call)),
      ).toEqual([
        { id: 'activity-1', remove: 'later' },
        { id: 'activity-1', remove: 'now', content: { title: 'Done' } },
        { id: 'activity-1', remove: 5000 },
      ]);
      await expect(activity.end({ remove: 'soon' } as never)).rejects.toThrow(
        "remove has to be 'later' or 'now', not \"soon\".",
      );
      await expect(activity.end({ remove: new Date(NaN) })).rejects.toThrow(
        'remove has to be a valid Date.',
      );
      await expect(activity.end({ text: 'Done' } as never)).rejects.toThrow(
        'title has to be text.',
      );
    });

    it('gets the calls in the order the app made them', async () => {
      const waiting: Done[] = [];
      const native = stubModule({
        update: vi.fn((_request: object, done: Done) => waiting.push(done)),
      });
      const activity = await app().activities.start('timer', {
        title: 'Pasta',
      });
      const first = activity.update({ title: 'One' });
      const second = activity.end({ title: 'Two' });
      await expect.poll(() => waiting).toHaveLength(1);
      expect(native.end).not.toHaveBeenCalled();
      waiting[0]!({ error: 'failed' });
      await expect(first).rejects.toMatchObject({ code: 'failed' });
      await second;
      expect(native.end).toHaveBeenCalledOnce();
    });
  });

  describe('running()', () => {
    it('lists the activities the phone shows, each as one object', async () => {
      const listed = [
        { id: 'before', kind: 'timer', route: '/timers/pasta' },
        { id: 'activity-1', kind: 'delivery' },
        { id: 7, kind: 'timer' },
        undefined,
      ];
      const native = stubModule({ running: answering({ activities: listed }) });
      const { activities } = app();
      const started = await activities.start('delivery', { title: 'Sam' });
      const running = await activities.running();
      expect(running.map(({ id, kind, route }) => [id, kind, route])).toEqual([
        ['before', 'timer', '/timers/pasta'],
        ['activity-1', 'delivery', undefined],
      ]);
      expect(running[1]).toBe(started);
      expect(await activities.running('timer')).toEqual([running[0]]);
      expect((await activities.running('timer'))[0]).toBe(running[0]);
      await running[0]!.update({ title: 'Pasta' });
      expect(requestOf(native.update)).toMatchObject({ id: 'before' });

      // One that's gone is forgotten.
      native.running.mockImplementation((done: Done) => done({}));
      await expect(activities.running()).resolves.toEqual([]);
      native.running.mockImplementation((done: Done) =>
        done({ activities: listed }),
      );
      expect((await activities.running())[1]).not.toBe(started);
    });

    it('rejects on a host without the module', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(app().activities.running()).rejects.toMatchObject({
        code: 'unavailable',
      });
    });
  });

  describe('onGone()', () => {
    /**
     * A shell that says once what went.
     */
    const withGone = () => {
      const gone: object[] = [];
      const module = stubModule({
        takeGone: vi.fn((done: Done) => done({ activities: gone.splice(0) })),
      });
      return { gone, module };
    };

    it('hears what went while the app was closed, and what goes later', async () => {
      const { gone } = withGone();
      gone.push({ id: 'a', kind: 'timer', route: '/a', reason: 'dismissed' });
      const { activities, listeners } = app();
      const heard: LiveActivityGone[] = [];
      activities.onGone((activity) => heard.push(activity));
      await settle();
      expect(heard).toEqual([
        { id: 'a', kind: 'timer', route: '/a', reason: 'dismissed' },
      ]);
      gone.push(
        { id: 'b', kind: 'timer', reason: 'ended' },
        { id: 'c', kind: 'timer', reason: 'odd' },
      );
      for (const listener of listeners) listener();
      await settle();
      expect(heard.slice(1)).toEqual([
        { id: 'b', kind: 'timer', reason: 'ended' },
        { id: 'c', kind: 'timer', reason: 'dismissed' },
      ]);
    });

    it('tells every handler, also after one that throws', async () => {
      const { gone } = withGone();
      gone.push({ id: 'a', kind: 'timer', reason: 'ended' });
      const { activities, handleError, listeners } = app();
      const error = new Error('No such order.');
      const last = vi.fn();
      activities.onGone(() => {
        throw error;
      });
      activities.onGone(last);
      await settle();
      expect(handleError).toHaveBeenCalledWith(error);
      expect(last).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(1);
    });

    it('leaves it to the phone while nobody listens', async () => {
      const { gone, module } = withGone();
      gone.push({ id: 'a', kind: 'timer', reason: 'ended' });
      const { activities, listeners } = app();
      const removed = vi.fn();
      activities.onGone(removed)();
      await settle();
      for (const listener of listeners) listener();
      expect(module.takeGone).not.toHaveBeenCalled();
      const handler = vi.fn();
      activities.onGone(handler);
      await settle();
      expect(handler).toHaveBeenCalledOnce();
      expect(removed).not.toHaveBeenCalled();
    });

    it('keeps it for the next handler when the last one went meanwhile', async () => {
      const waiting: Done[] = [];
      stubModule({ takeGone: vi.fn((done: Done) => waiting.push(done)) });
      const { activities } = app();
      const first = vi.fn();
      const remove = activities.onGone(first);
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
      remove();
      waiting[0]!({
        activities: [{ id: 'a', kind: 'timer', reason: 'ended' }],
      });
      await settle();
      const next = vi.fn();
      activities.onGone(next);
      await settle();
      for (const done of waiting.slice(1)) done({});
      await settle();
      expect(first).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledOnce();
    });

    it('goes with the component that gave the handler', async () => {
      const { gone } = withGone();
      const { activities, listeners } = app();
      const handler = vi.fn();
      const component = createEnvironmentInjector(
        [],
        TestBed.inject(EnvironmentInjector),
      );
      runInInjectionContext(component, () => activities.onGone(handler));
      await settle();
      component.destroy();
      gone.push({ id: 'a', kind: 'timer', reason: 'ended' });
      for (const listener of listeners) listener();
      await settle();
      expect(handler).not.toHaveBeenCalled();
      expect(listeners.size).toBe(1);
      TestBed.resetTestingModule();
      await settle();
      expect(listeners.size).toBe(0);
    });

    it('leaves what went to the app the person sees', async () => {
      const { gone, module } = withGone();
      gone.push({ id: 'a', kind: 'timer', reason: 'ended' });
      vi.stubGlobal('lynx', { __globalProps: { headless: true } });
      app().activities.onGone(vi.fn());
      await settle();
      expect(module.takeGone).not.toHaveBeenCalled();
    });

    it('hears what waits on a host without events', async () => {
      for (const options of [{ emitter: null }, { refuses: true }] as const) {
        const { gone } = withGone();
        gone.push({ id: 'a', kind: 'timer', reason: 'ended' });
        const handler = vi.fn();
        app(options).activities.onGone(handler);
        await settle();
        expect(handler).toHaveBeenCalledOnce();
        TestBed.resetTestingModule();
        await settle();
      }
    });
  });
});
