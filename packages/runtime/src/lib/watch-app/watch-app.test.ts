// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  inject,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxNativeModule } from '../native-module/native-module';
import {
  LynxWatchApp,
  WatchAppError,
  type WatchMessage,
  type WatchValue,
} from './watch-app';

type Done = (answer?: unknown) => void;
type Waiting = { readonly id: unknown; readonly json: unknown };

/**
 * The shell's module. It keeps each message until it's read, and hands each
 * request over once, as the shells do.
 */
const stubModule = (
  shell: {
    status?: unknown;
    state?: unknown;
    messages?: Waiting[];
    requests?: Waiting[];
  } = {},
) => {
  const messages = shell.messages ?? [];
  const requests = shell.requests ?? [];
  const module = {
    status: vi.fn((done: Done) =>
      done({
        status: 'status' in shell ? shell.status : 'reachable',
        state: shell.state,
        unread: messages.length > 0,
        asked: requests.length > 0,
      }),
    ),
    setState: vi.fn((_json: string, done: Done) => done({})),
    send: vi.fn((_json: string, done: Done) => done({})),
    request: vi.fn((_json: string, done: Done) =>
      done({ reply: '{"json":"yes"}' }),
    ),
    messages: vi.fn((without: unknown[], done: Done) =>
      // Two at a time, so that a backlog takes more than one call.
      done({
        messages: messages
          .filter(({ id }) => !without.includes(id))
          .slice(0, 2),
      }),
    ),
    read: vi.fn((id: string, done: Done) => {
      messages.splice(
        messages.findIndex((message) => message.id === id),
        1,
      );
      done({});
    }),
    requests: vi.fn((done: Done) => done({ requests: requests.splice(0) })),
    answer: vi.fn((_id: number, _json: string, done: Done) => done({})),
    refuse: vi.fn((_id: number, done: Done) => done({})),
  };
  vi.stubGlobal('NativeModules', { AngularLynxWatchApp: module });
  return { module, messages, requests, shell };
};

/**
 * Gives the host of `stubModule()` the module that keeps an app's values
 * from one start to the next.
 */
const stubStorage = () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string, done: Done) =>
      done({ value: values.get(key) }),
    ),
    setItem: vi.fn((key: string, value: string, done: Done) => {
      values.set(key, value);
      done({});
    }),
    removeItem: vi.fn((key: string, done: Done) => {
      values.delete(key);
      done({});
    }),
  };
  vi.stubGlobal('NativeModules', {
    ...(globalThis as unknown as { NativeModules: object }).NativeModules,
    AngularLynxLocalStorage: storage,
  });
  return { storage, values };
};

const message = (id: string, value: unknown = id): Waiting => ({
  id,
  json: JSON.stringify(value),
});

/**
 * Starts an app with the service. Its host has the emitter unless it's `null`.
 */
const start = (options: { emitter?: null; refuses?: true } = {}) => {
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
  const active = signal(true);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: ErrorHandler, useValue: { handleError } },
      { provide: LynxAppState, useValue: { active } },
      {
        provide: LynxNativeModule,
        useValue: {
          getJSModule: () => (options.emitter === null ? undefined : emitter),
        },
      },
    ],
  });
  const watch = TestBed.inject(LynxWatchApp);
  return {
    watch,
    active,
    handleError,
    listeners,
    emit: () => {
      for (const listener of Array.from(listeners)) listener();
    },
  };
};

/**
 * Lets everything the service has begun come to its end.
 */
const settle = async () => {
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(0);
};

const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof WatchAppError ? error.code : error),
  );

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LynxWatchApp.status', () => {
  it('says what the shell does, and again when something changes', async () => {
    const { shell } = stubModule({ status: 'no-watch' });
    const { watch, emit } = start();
    expect(watch.status()).toBe('starting');
    await settle();
    expect(watch.status()).toBe('no-watch');
    shell.status = 'out-of-reach';
    emit();
    await settle();
    expect(watch.status()).toBe('out-of-reach');
  });

  it('is read again when the app comes back to the foreground', async () => {
    const { shell } = stubModule({ status: 'no-app' });
    const { watch, active } = start({ emitter: null });
    await settle();
    active.set(false);
    await settle();
    shell.status = 'reachable';
    active.set(true);
    await settle();
    expect(watch.status()).toBe('reachable');
  });

  it('keeps the last answer when events come while it reads', async () => {
    const { module } = stubModule();
    const answers: Done[] = [];
    module.status.mockImplementation((done) => void answers.push(done));
    const { watch, emit } = start();
    await settle();
    emit();
    emit();
    await settle();
    // One at a time, so an older answer can't come after a newer one.
    expect(answers).toHaveLength(1);
    answers.shift()!({ status: 'no-watch' });
    await settle();
    expect(answers).toHaveLength(1);
    answers.shift()!({ status: 'reachable' });
    await settle();
    expect(answers).toHaveLength(0);
    expect(watch.status()).toBe('reachable');
  });

  it.each([undefined, 'on-fire', 3])(
    'is unavailable for a status it does not know: %s',
    async (status) => {
      stubModule({ status });
      const { watch } = start();
      await settle();
      expect(watch.status()).toBe('unavailable');
    },
  );

  it('is unavailable on a host without the module', async () => {
    const { watch } = start({ refuses: true });
    await settle();
    expect(watch.status()).toBe('unavailable');
    expect(await codeOf(watch.setState(1))).toBe('unavailable');
  });

  it('is unavailable in the web preview, whatever its page has', async () => {
    const { module } = stubModule();
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const { watch } = start();
    await settle();
    expect(watch.status()).toBe('unavailable');
    expect(module.status).not.toHaveBeenCalled();
  });

  it('ends starting when the phone never says', async () => {
    const { module, shell } = stubModule({ status: 'starting' });
    const { watch, emit } = start();
    await settle();
    const sent = codeOf(watch.send(1));
    await vi.advanceTimersByTimeAsync(9_000);
    // More of the same doesn't start the wait again.
    emit();
    await vi.advanceTimersByTimeAsync(999);
    expect(watch.status()).toBe('starting');
    expect(module.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(watch.status()).toBe('unavailable');
    module.send.mockImplementation((_json, done) =>
      done({ error: 'unavailable' }),
    );
    await settle();
    expect(await sent).toBe('resolved');
    expect(await codeOf(watch.send(2))).toBe('unavailable');
    // Nor does it go back to starting.
    emit();
    await settle();
    expect(watch.status()).toBe('unavailable');
    // A phone that says it late is still heard, and may start over.
    shell.status = 'reachable';
    emit();
    await settle();
    expect(watch.status()).toBe('reachable');
    shell.status = 'starting';
    emit();
    await settle();
    expect(watch.status()).toBe('starting');
  });

  it('ends starting when the module never answers', async () => {
    const { module } = stubModule();
    module.status.mockImplementation(() => undefined);
    const { watch } = start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(watch.status()).toBe('unavailable');
  });
});

describe('LynxWatchApp.state', () => {
  it("is the watch's latest", async () => {
    const { shell } = stubModule();
    const { watch, emit } = start();
    await settle();
    expect(watch.state()).toBeUndefined();
    shell.state = '{"step":2}';
    emit();
    await settle();
    const state = watch.state();
    expect(state).toEqual({ step: 2 });
    // The same state again is the same value, so nothing is drawn again.
    emit();
    await settle();
    expect(watch.state()).toBe(state);
    // What isn't JSON is ignored.
    shell.state = '{"step":';
    emit();
    await settle();
    expect(watch.state()).toBe(state);
    shell.state = 'null';
    emit();
    await settle();
    expect(watch.state()).toBeNull();
  });
});

describe('LynxWatchApp.setState and send', () => {
  it('wait until the phone knows the watch, then pass the JSON on', async () => {
    const { module } = stubModule();
    const { watch } = start();
    const value = { name: 'Soup', steps: ['Chop'] };
    const done = Promise.all([watch.setState(value), watch.send(value)]);
    // What was sent is what it held at the call.
    value.steps.push('Boil');
    expect(module.setState).not.toHaveBeenCalled();
    await settle();
    await done;
    const json = '{"name":"Soup","steps":["Chop"]}';
    expect(module.setState.mock.calls[0]![0]).toBe(json);
    expect(module.send.mock.calls[0]![0]).toBe(json);
  });

  it("reject with the shell's code, and failed for one it doesn't know", async () => {
    const { module } = stubModule();
    const { watch } = start();
    await settle();
    const answer = (error: unknown, text?: unknown) =>
      module.send.mockImplementationOnce((_json, done) =>
        done({ error, message: text }),
      );
    answer('no-app');
    await expect(watch.send(1)).rejects.toThrow(
      "The watch app isn't installed on the watch.",
    );
    answer('failed', 'No space left.');
    await expect(watch.send(1)).rejects.toMatchObject({
      name: 'WatchAppError',
      code: 'failed',
      message: 'No space left.',
    });
    answer('toString', '');
    expect(await codeOf(watch.send(1))).toBe('failed');
  });

  it('refuse what JSON would leave out or change', async () => {
    const { module } = stubModule();
    const { watch } = start();
    await settle();
    /**
     * Past the types, as from a value typed any.
     */
    const send = (value: unknown) => watch.send(value as string);
    const refused: readonly [unknown, string][] = [
      [undefined, 'the value is undefined'],
      [Number.NaN, 'the value is NaN'],
      [{ n: Infinity }, '"n" is Infinity'],
      [[undefined], '"0" is undefined'],
      [{ when: new Date(0) }, '"when" is Date'],
      [new Map(), 'the value is Map'],
      [{ f: () => 1 }, '"f" is function'],
      [{ s: Symbol('s') }, '"s" is symbol'],
      [{ big: 1n }, '"big" is bigint'],
    ];
    for (const [value, message] of refused) {
      const error = await codeOf(send(value));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toContain(message);
    }
    const loop: Record<string, unknown> = {};
    loop['loop'] = loop;
    expect(await codeOf(send(loop))).toBeInstanceOf(TypeError);
    expect(module.send).not.toHaveBeenCalled();
    // A field that's undefined is one that isn't there.
    await send({ a: undefined, b: null, c: [false, 1.5] });
    expect(module.send.mock.calls[0]![0]).toBe('{"b":null,"c":[false,1.5]}');
  });

  it('take 32 KiB of JSON, counted in bytes', async () => {
    const { module } = stubModule();
    const { watch } = start();
    await settle();
    // Two bytes each, and the quotes.
    const most = 'é'.repeat(16 * 1024 - 1);
    await watch.setState(most);
    expect(module.setState).toHaveBeenCalledTimes(1);
    expect(await codeOf(watch.setState(`${most}e`))).toBe('too-large');
    expect(await codeOf(watch.send(`${most}e`))).toBe('too-large');
    expect(await codeOf(watch.request(`${most}e`))).toBe('too-large');
    expect(module.setState).toHaveBeenCalledTimes(1);
  });

  it('take an interface without a cast, and only what JSON can hold', () => {
    // oxlint-disable-next-line typescript/consistent-type-definitions -- an interface is what the types have to take
    interface Step {
      text: string;
      minutes?: number;
    }
    // oxlint-disable-next-line typescript/consistent-type-definitions -- an interface is what the types have to take
    interface Recipe {
      readonly name: string;
      readonly steps: readonly Step[];
      note: string | undefined;
    }
    /**
     * Checked by the compiler, and never run.
     */
    const check = (watch: LynxWatchApp, recipe: Recipe, any: WatchValue) => {
      void watch.setState(recipe);
      void watch.send([recipe]);
      void watch.request({ recipe, done: true });
      void watch.setState(any);
      watch.onRequest(() => recipe);
      watch.onRequest(async (value) => (value === 1 ? recipe : null));
      watch.onRequest((value) => value);
      // @ts-expect-error A Date isn't JSON.
      void watch.setState({ recipe, when: new Date() });
      // @ts-expect-error Nor is a function.
      void watch.send({ f: () => 1 });
      // @ts-expect-error Nor is nothing.
      void watch.request(undefined);
      // @ts-expect-error An answer has the same rules.
      watch.onRequest(async () => ({ when: new Date() }));
      // @ts-expect-error And there has to be one.
      watch.onRequest(() => {});
    };
    expect(check).toBeTypeOf('function');
  });
});

describe('LynxWatchApp.request', () => {
  it('resolves with what the watch answers', async () => {
    const { module } = stubModule();
    const { watch } = start();
    await settle();
    expect(await watch.request({ need: 'timer' })).toBe('yes');
    expect(module.request.mock.calls[0]![0]).toBe('{"need":"timer"}');
    module.request.mockImplementationOnce((_json, done) =>
      done({ reply: '{"json":null}' }),
    );
    expect(await watch.request(1)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, 'not json', 'null', '{"error":"broken"}'])(
    'fails for an answer without a value: %s',
    async (reply) => {
      const { module } = stubModule();
      module.request.mockImplementation((_json, done) => done({ reply }));
      const { watch } = start();
      await settle();
      expect(await codeOf(watch.request(1))).toBe('failed');
    },
  );

  it('ends each of several once, also when an answer comes late', async () => {
    const { module } = stubModule();
    const answers: Done[] = [];
    module.request.mockImplementation((_json, done) => void answers.push(done));
    const { watch } = start();
    await settle();
    const ends = vi.fn();
    const first = codeOf(watch.request(1).finally(ends));
    const second = watch.request(2);
    await settle();
    // Each gets its own answer, whichever comes first.
    answers[1]!({ reply: '{"json":"second"}' });
    expect(await second).toBe('second');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(ends).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe('no-answer');
    answers[0]!({ reply: '{"json":"late"}' });
    answers[1]!({ reply: '{"json":"again"}' });
    await settle();
    expect(ends).toHaveBeenCalledTimes(1);
    expect(await second).toBe('second');
  });
});

describe('LynxWatchApp.onMessage', () => {
  it('hands over what waited, in order, and deletes each once read', async () => {
    const { module, messages } = stubModule({
      messages: [message('a'), message('b'), message('c')],
    });
    const { watch, emit } = start();
    const got: string[] = [];
    let saved!: () => void;
    watch.onMessage(async ({ id }) => {
      got.push(id);
      if (id === 'a') await new Promise<void>((resolve) => (saved = resolve));
    });
    await settle();
    // Still being saved: neither deleted, nor followed by the next.
    expect(got).toEqual(['a']);
    expect(module.read).not.toHaveBeenCalled();
    messages.push(message('d'));
    emit();
    await settle();
    expect(got).toEqual(['a']);
    saved();
    await settle();
    expect(got).toEqual(['a', 'b', 'c', 'd']);
    expect(module.read.mock.calls.map(([id]) => id)).toEqual(got);
    expect(messages).toEqual([]);
  });

  it('leaves one a handler failed on for the next start', async () => {
    const { module, messages } = stubModule({
      messages: [message('a'), message('b'), message('c')],
    });
    const { watch, handleError, emit } = start();
    const other = vi.fn();
    watch.onMessage(({ id }) => {
      if (id === 'a') throw new Error('Broken.');
      return id === 'b' ? Promise.reject(new Error('Offline.')) : undefined;
    });
    watch.onMessage(other);
    await settle();
    expect(handleError.mock.calls.map(([error]) => error.message)).toEqual([
      'Broken.',
      'Offline.',
    ]);
    // The other handler still gets each one, and the good one is read.
    expect(other).toHaveBeenCalledTimes(3);
    expect(module.read.mock.calls.map(([id]) => id)).toEqual(['c']);
    // Not again and again in this app, but in the next.
    emit();
    await settle();
    expect(other).toHaveBeenCalledTimes(3);
    expect(messages.map(({ id }) => id)).toEqual(['a', 'b']);
    const next = vi.fn();
    start().watch.onMessage(next);
    await settle();
    expect(next.mock.calls).toEqual([
      [{ id: 'a', value: 'a' }],
      [{ id: 'b', value: 'b' }],
    ]);
  });

  it("goes on when the app's ErrorHandler throws too", async () => {
    const { module } = stubModule({ messages: [message('a'), message('b')] });
    const { watch, handleError } = start();
    handleError.mockImplementation((error) => {
      throw error;
    });
    watch.onMessage(({ id }) => {
      if (id === 'a') throw new Error('Broken.');
    });
    await settle();
    expect(module.read.mock.calls.map(([id]) => id)).toEqual(['b']);
  });

  it('leaves one that was being read when the app was destroyed', async () => {
    const { module, messages } = stubModule({ messages: [message('a')] });
    const { watch } = start();
    let saved!: () => void;
    watch.onMessage(() => new Promise<void>((resolve) => (saved = resolve)));
    await settle();
    TestBed.resetTestingModule();
    saved();
    await vi.advanceTimersByTimeAsync(0);
    expect(module.read).not.toHaveBeenCalled();
    expect(messages).toHaveLength(1);
  });

  it("doesn't hand over again what the shell couldn't delete", async () => {
    const { module } = stubModule({ messages: [message('a'), message('b')] });
    module.read.mockImplementationOnce((_id, done) =>
      done({ error: 'failed' }),
    );
    const { watch } = start();
    const handler = vi.fn();
    watch.onMessage(handler);
    await settle();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("deletes what isn't JSON, and stops at what has no id", async () => {
    const { module } = stubModule({
      messages: [{ id: 'a', json: '{' }, { id: 'b', json: 7 }, message('c')],
    });
    const { watch, emit } = start();
    const handler = vi.fn();
    watch.onMessage(handler);
    await settle();
    expect(handler.mock.calls).toEqual([[{ id: 'c', value: 'c' }]]);
    expect(module.read).toHaveBeenCalledTimes(3);
    module.messages.mockImplementation((_without, done) =>
      done({ messages: [{ json: '1' }] }),
    );
    module.status.mockImplementation((done) =>
      done({ status: 'reachable', unread: true }),
    );
    emit();
    await settle();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('stops when the handler is removed, by hand or with its owner', async () => {
    const { messages } = stubModule({ messages: [message('a'), message('b')] });
    const { watch, emit } = start();
    const first: WatchMessage[] = [];
    const remove = watch.onMessage((got) => {
      first.push(got);
      remove();
    });
    await settle();
    expect(first).toHaveLength(1);
    expect(messages).toHaveLength(1);

    const owner = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const second = vi.fn();
    const removeSecond = runInInjectionContext(owner, () =>
      watch.onMessage(second),
    );
    await settle();
    expect(second).toHaveBeenCalledTimes(1);
    owner.destroy();
    messages.push(message('c'));
    emit();
    await settle();
    expect(second).toHaveBeenCalledTimes(1);
    removeSecond();
    expect(messages).toHaveLength(1);
  });

  it('warns once, in development, that messages wait unread', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { shell } = stubModule({ messages: [message('a')] });
    const { emit } = start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(warn).not.toHaveBeenCalled();
    shell.status = 'no-app';
    emit();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('LynxWatchApp.onMessage()');
  });

  it("doesn't warn in production, or once something reads them", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubModule({ messages: [message('a')] });
    const { watch } = start();
    await settle();
    watch.onMessage(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    stubModule({ messages: [message('a')] });
    vi.stubGlobal('ngDevMode', false);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a message that fails every time', () => {
  /**
   * What a handler does that can't read the message `bad`.
   */
  const failOnBad = ({ id }: WatchMessage) => {
    if (id === 'bad') throw new Error('What is this?');
  };

  it('is dropped at its tenth start, and holds up none in between', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { messages } = stubModule({ messages: [message('bad')] });
    const { values } = stubStorage();
    for (let run = 1; run <= 10; run++) {
      messages.push(message(`good ${run}`));
      const { watch, handleError, emit } = start();
      const handler = vi.fn(failOnBad);
      watch.onMessage(handler);
      await settle();
      // More that comes in the same run isn't another try.
      emit();
      await settle();
      expect(handler.mock.calls.map(([{ id }]) => id)).toEqual([
        'bad',
        `good ${run}`,
      ]);
      expect(handleError).toHaveBeenCalledTimes(1);
      expect(messages).toHaveLength(run < 10 ? 1 : 0);
      expect(warn).toHaveBeenCalledTimes(run < 10 ? 0 : 1);
    }
    expect(warn.mock.calls[0]![0]).toMatch(/dropped a message .* 10 starts/);
    expect(warn.mock.calls[0]![0]).not.toContain('bad');
    expect(values.size).toBe(0);
  });

  it('is dropped without a word in production', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('ngDevMode', false);
    const { messages } = stubModule({ messages: [message('bad')] });
    stubStorage();
    for (let run = 1; run <= 10; run++) {
      start().watch.onMessage(failOnBad);
      await settle();
    }
    expect(messages).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('starts from none again once it was read', async () => {
    const { messages } = stubModule({ messages: [message('bad')] });
    const { storage, values } = stubStorage();
    start().watch.onMessage(failOnBad);
    await settle();
    expect(Array.from(values.values())).toEqual(['[["bad",1]]']);
    start().watch.onMessage(() => undefined);
    await settle();
    expect(messages).toEqual([]);
    expect(values.size).toBe(0);
    // One that never failed has nothing to forget.
    messages.push(message('good'));
    start().watch.onMessage(() => undefined);
    await settle();
    expect(storage.removeItem).toHaveBeenCalledTimes(1);
  });

  it('is counted for no more messages than the phone keeps', async () => {
    stubModule({
      messages: Array.from({ length: 201 }, (_, i) => message(`${i}`)),
    });
    const { values } = stubStorage();
    start().watch.onMessage(() => Promise.reject(new Error('Broken.')));
    await settle();
    const counted = JSON.parse(Array.from(values.values())[0]!) as [
      string,
      number,
    ][];
    // The one that failed longest ago is forgotten.
    expect(counted).toHaveLength(200);
    expect(counted[0]).toEqual(['1', 1]);
    expect(counted[199]).toEqual(['200', 1]);
  });

  it("goes on when the tries can't be read or kept", async () => {
    const { messages } = stubModule({
      messages: [message('bad'), message('good')],
    });
    const { storage } = stubStorage();
    storage.getItem.mockImplementation((_key, done) => done({ error: 'No.' }));
    storage.setItem.mockImplementation((_key, _value, done) =>
      done({ error: 'No space left.' }),
    );
    const { watch, handleError } = start();
    watch.onMessage(failOnBad);
    await settle();
    expect(messages.map(({ id }) => id)).toEqual(['bad']);
    expect(handleError).toHaveBeenCalledTimes(1);
  });
});

describe('a handler that takes its time', () => {
  const setUp = () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const shell = stubModule({ messages: [message('slow'), message('next')] });
    const { values } = stubStorage();
    const app = start();
    const got: string[] = [];
    let end!: { resolve: () => void; reject: (error: Error) => void };
    app.watch.onMessage(({ id }) => {
      got.push(id);
      if (id !== 'slow') return undefined;
      return new Promise<void>(
        (resolve, reject) => (end = { resolve, reject }),
      );
    });
    return {
      ...shell,
      ...app,
      warn,
      values,
      got,
      resolve: () => end.resolve(),
      reject: (error: Error) => end.reject(error),
    };
  };

  it("holds up the next message for half a minute, and isn't done with its own", async () => {
    const { got, messages, values, warn, handleError } = setUp();
    await settle();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(got).toEqual(['slow']);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual(['slow', 'next']);
    expect(messages.map(({ id }) => id)).toEqual(['slow']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('more than 30 seconds');
    // One that never ends is dropped in time, as one that throws is.
    expect(Array.from(values.values())).toEqual(['[["slow",1]]']);
    expect(handleError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('has read it when it ends after all', async () => {
    const { got, messages, values, resolve, emit } = setUp();
    await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    // Something else that comes doesn't bring it again.
    emit();
    await settle();
    resolve();
    await settle();
    expect(messages).toEqual([]);
    expect(values.size).toBe(0);
    expect(got).toEqual(['slow', 'next']);
  });

  it("hasn't when it fails after all, and the ErrorHandler hears why", async () => {
    const { module, messages, reject, handleError } = setUp();
    await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    reject(new Error('Offline.'));
    await settle();
    expect(handleError.mock.calls).toEqual([[new Error('Offline.')]]);
    expect(messages.map(({ id }) => id)).toEqual(['slow']);
    expect(module.read).toHaveBeenCalledTimes(1);
  });

  it('leaves it for the next app when this one ends first', async () => {
    const { module, resolve, warn } = setUp();
    await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(module.read).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(module.read).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('is waited for no longer once the app has ended', async () => {
    const { got, warn, values } = setUp();
    await settle();
    TestBed.resetTestingModule();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(got).toEqual(['slow']);
    expect(warn).not.toHaveBeenCalled();
    expect(values.size).toBe(0);
  });
});

describe('two handlers', () => {
  it('have read a message once both have, and both get it again', async () => {
    const { messages } = stubModule({ messages: [message('a')] });
    const { watch } = start();
    let saved!: () => void;
    watch.onMessage(() => undefined);
    watch.onMessage(() => new Promise<void>((resolve) => (saved = resolve)));
    await settle();
    expect(messages).toHaveLength(1);
    saved();
    await settle();
    expect(messages).toEqual([]);

    messages.push(message('b'));
    const works = vi.fn();
    for (let run = 1; run <= 2; run++) {
      const next = start();
      next.watch.onMessage(works);
      next.watch.onMessage(() => {
        throw new Error('Broken.');
      });
      await settle();
      expect(works).toHaveBeenCalledTimes(run);
    }
  });
});

describe('the component that gave the functions', () => {
  it('takes both along when it is destroyed', async () => {
    const { module, messages, requests } = stubModule();
    const { emit } = start();
    const onMessage = vi.fn();
    const onRequest = vi.fn(() => 'yes');
    @Component({ template: '' })
    class Kitchen {
      readonly #watch = inject(LynxWatchApp);

      constructor() {
        this.#watch.onMessage(onMessage);
        this.#watch.onRequest(onRequest);
      }
    }
    const fixture = TestBed.createComponent(Kitchen);
    messages.push(message('a'));
    requests.push(message('1'));
    emit();
    await settle();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(module.answer).toHaveBeenCalledTimes(1);

    fixture.destroy();
    messages.push(message('b'));
    requests.push(message('2'));
    emit();
    await settle();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onRequest).toHaveBeenCalledTimes(1);
    // Both wait for whoever comes next.
    expect(messages).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });
});

describe('LynxWatchApp.onRequest', () => {
  it('answers with what the function gives, at once or later', async () => {
    const { module, requests } = stubModule({ requests: [message('1', 'hi')] });
    const { watch, emit } = start();
    watch.onRequest((value) => ({ got: value }));
    await settle();
    expect(module.answer.mock.calls[0]!.slice(0, 2)).toEqual([
      '1',
      '{"got":"hi"}',
    ]);
    watch.onRequest(async (value) => [value, 'later']);
    requests.push(message('2', 'yo'));
    emit();
    await settle();
    // The one given last answers, alone.
    expect(module.answer).toHaveBeenCalledTimes(2);
    expect(module.answer.mock.calls[1]!.slice(0, 2)).toEqual([
      '2',
      '["yo","later"]',
    ]);
  });

  it('leaves them in the shell while nothing answers', async () => {
    const { module, requests, messages } = stubModule({
      requests: [message('1')],
    });
    const { watch } = start();
    await settle();
    expect(module.requests).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(messages).toEqual([]);
    const first = watch.onRequest(() => 'first');
    const second = watch.onRequest(() => 'second');
    second();
    await settle();
    expect(module.answer.mock.calls[0]![1]).toBe('"first"');
    first();
  });

  it('refuses when the function throws or gives what JSON has not', async () => {
    const { module } = stubModule({
      requests: [message('1'), message('2'), { id: '3', json: '{' }],
    });
    const { watch, handleError } = start();
    watch.onRequest((value) => {
      if (value === '1') throw new Error('Broken.');
      return undefined as unknown as string;
    });
    await settle();
    // One doesn't wait for another, so in no order.
    expect(new Set(module.refuse.mock.calls.map(([id]) => id))).toEqual(
      new Set(['1', '2', '3']),
    );
    expect(module.answer).not.toHaveBeenCalled();
    expect(handleError).toHaveBeenCalledTimes(3);
  });

  it('refuses when the function has gone by the time it is asked', async () => {
    const { module } = stubModule({ requests: [message('1')] });
    const { watch } = start();
    let remove = (): void => undefined;
    module.requests.mockImplementation((done) => {
      remove();
      done({ requests: [message('1'), undefined] });
    });
    remove = watch.onRequest(() => 'late');
    await settle();
    expect(module.refuse).toHaveBeenCalledTimes(2);
  });
});

describe('a shell that answers without a list', () => {
  it('has nothing waiting', async () => {
    const { module } = stubModule({ messages: [message('a')] });
    module.messages.mockImplementation((_without, done) => done({}));
    module.requests.mockImplementation((done) => done());
    const { watch, handleError } = start();
    const handler = vi.fn();
    watch.onMessage(handler);
    watch.onRequest(handler);
    await settle();
    expect(handler).not.toHaveBeenCalled();
    expect(handleError).not.toHaveBeenCalled();
  });
});

describe('an app without a screen', () => {
  it('sends, and leaves what comes in for the one the person opens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { module } = stubModule({
      state: '"state"',
      messages: [message('a')],
      requests: [message('1')],
    });
    vi.stubGlobal('lynx', { __globalProps: { headless: true } });
    const { watch } = start();
    watch.onMessage(() => undefined);
    watch.onRequest(() => 1);
    await watch.setState(1).then(settle);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(module.setState).toHaveBeenCalledTimes(1);
    expect(watch.state()).toBe('state');
    expect(module.messages).not.toHaveBeenCalled();
    expect(module.requests).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('an app that is destroyed', () => {
  it('stops listening, and takes nothing the next one should get', async () => {
    const { module, messages, requests } = stubModule();
    const answers: Done[] = [];
    module.status.mockImplementation((done) => void answers.push(done));
    const { watch, listeners, emit } = start();
    watch.onMessage(() => undefined);
    watch.onRequest(() => 1);
    await settle();
    expect(listeners.size).toBe(1);
    messages.push(message('a'));
    requests.push(message('1'));
    TestBed.resetTestingModule();
    emit();
    for (const answer of answers) {
      answer({ status: 'reachable', unread: true, asked: true });
    }
    watch.onRequest(() => 2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(listeners.size).toBe(0);
    expect(watch.status()).toBe('starting');
    expect(messages).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });
});
