// @vitest-environment jsdom
import '@angular/compiler';
import {
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  ErrorHandler,
  inject,
  provideZonelessChangeDetection,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
// Aliased: the file's own `take` is the shell's module method.
import { repeat, take as takeEvents } from 'rxjs';
import { LynxShareTarget, type ReceivedShare } from './share-target';

/** A share as the shells send it. */
type NativeShare = Record<string, unknown>;

/** The shares the app hasn't taken, as the shell keeps them. */
let waiting: NativeShare[];
/** The global events the shell would send, by name. */
let listeners: Record<string, () => void>;
let take: ReturnType<typeof vi.fn>;

/**
 * Stands in for an app `ng build --platform` made with `shareTarget`: its
 * AngularLynxShareTarget module and its global events.
 */
const stubHost = (opts: { module?: object; emitter?: object | null } = {}) => {
  vi.stubGlobal('NativeModules', {
    AngularLynxShareTarget: opts.module ?? { take },
  });
  vi.stubGlobal('lynx', {
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' && opts.emitter !== null
        ? (opts.emitter ?? {
            addListener: (event: string, fn: () => void) =>
              (listeners[event] = fn),
            removeListener: (event: string, fn: () => void) => {
              if (listeners[event] === fn) delete listeners[event];
            },
          })
        : undefined,
  });
};

/**
 * Lets the service's calls to the shell, and the microtasks after them, go.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/**
 * The person shares to the app while it's open.
 */
const share = async (shared: NativeShare) => {
  waiting.push(shared);
  listeners['angularLynxShare']!();
  await settle();
};

const start = (...providers: unknown[]) => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), ...(providers as [])],
  });
  return TestBed.inject(LynxShareTarget);
};

/** "hello" as the shells send a file's bytes. */
const HELLO = 'aGVsbG8=';

describe('LynxShareTarget', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    waiting = [];
    listeners = {};
    take = vi.fn((done: (result: object) => void) =>
      done({ shares: waiting.splice(0) }),
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('hands the share that started the app to the first handler', async () => {
    waiting.push({ title: 'A page', url: 'https://example.com/a', files: [] });
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    expect(handler.mock.calls).toEqual([
      [{ files: [], title: 'A page', url: 'https://example.com/a' }],
    ]);
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("turns the files' base64 into Blobs with their names, types and sizes", async () => {
    stubHost();
    const shares: ReceivedShare[] = [];
    start().onShare((received) => void shares.push(received));
    await settle();

    await share({
      text: 'Look',
      files: [
        { base64: HELLO, name: 'hello.txt', type: 'text/plain' },
        { base64: HELLO, name: 'blob' },
      ],
    });

    expect(shares).toHaveLength(1);
    const [first, second] = shares[0]!.files;
    expect(shares[0]!.text).toBe('Look');
    expect(first).toMatchObject({
      name: 'hello.txt',
      type: 'text/plain',
      size: 5,
    });
    expect(await first!.blob.text()).toBe('hello');
    expect(first!.blob.type).toBe('text/plain');
    // A file the shell knows no type for.
    expect(second).toMatchObject({
      name: 'blob',
      type: 'application/octet-stream',
    });
  });

  it('leaves out what has the wrong type rather than handing it on', async () => {
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    await share({
      title: 4,
      text: null,
      url: {},
      files: [{ base64: 1, name: 'x' }, { name: 'y' }, null],
    });
    await share({ text: 'no files' });

    expect(handler.mock.calls).toEqual([
      [{ files: [] }],
      [{ files: [], text: 'no files' }],
    ]);
  });

  it('calls every handler with a share that arrives while the app is open', async () => {
    stubHost();
    const first = vi.fn();
    const second = vi.fn();
    const target = start();
    target.onShare(first);
    target.onShare(second);
    await settle();

    await share({ text: 'one', files: [] });

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps the shares nothing handled yet for the first handler, once, after its caller finishes', async () => {
    waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
    stubHost();
    const target = start();
    await settle();

    const first = vi.fn();
    const second = vi.fn();
    target.onShare(first);
    target.onShare(second);
    expect(first).not.toHaveBeenCalled();
    await settle();

    expect(first.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
    ]);
    expect(second).not.toHaveBeenCalled();
  });

  it('keeps a kept share for the next handler when its handler is removed before it gets it', async () => {
    waiting.push({ text: 'one', files: [] });
    stubHost();
    const target = start();
    await settle();

    const handler = vi.fn();
    target.onShare(handler)();
    await settle();
    expect(handler).not.toHaveBeenCalled();

    const next = vi.fn();
    target.onShare(next);
    await settle();
    expect(next.mock.calls.map(([got]) => got.text)).toEqual(['one']);
  });

  it('stops calling a handler once the function it returned is called', async () => {
    stubHost();
    const handler = vi.fn();
    const remove = start().onShare(handler);
    await settle();
    await share({ text: 'one', files: [] });

    remove();
    await share({ text: 'two', files: [] });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('removes a handler registered in an injection context when that is destroyed', async () => {
    stubHost();
    const handler = vi.fn();

    @Component({ template: '' })
    class Inbox {
      constructor() {
        inject(LynxShareTarget).onShare(handler);
      }
    }

    start();
    const fixture = TestBed.createComponent(Inbox);
    await settle();
    await share({ text: 'one', files: [] });
    expect(handler).toHaveBeenCalledTimes(1);

    fixture.destroy();
    await share({ text: 'two', files: [] });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("ties a handler to the injector it's given", async () => {
    stubHost();
    const handler = vi.fn();
    const target = start();
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    target.onShare(handler, { injector });
    await settle();
    await share({ text: 'one', files: [] });

    injector.destroy();
    await share({ text: 'two', files: [] });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('lets go of the DestroyRef callback when the handler is removed by hand', () => {
    stubHost();
    const target = start();
    const unregister = vi.fn();
    const onDestroy = vi.fn(() => unregister);
    const injector = {
      get: () => ({ onDestroy }),
    } as unknown as EnvironmentInjector;

    const remove = target.onShare(() => {}, { injector });
    expect(onDestroy).toHaveBeenCalledTimes(1);
    remove();
    remove();

    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it("lets a handler remove itself while it's being called", async () => {
    stubHost();
    const target = start();
    const second = vi.fn();
    const remove = target.onShare(() => remove());
    target.onShare(second);
    await settle();

    await share({ text: 'one', files: [] });
    await share({ text: 'two', files: [] });

    expect(second).toHaveBeenCalledTimes(2);
  });

  it("reports a handler's error and still calls the others", async () => {
    stubHost();
    const handleError = vi.fn();
    const error = new Error('save failed');
    const second = vi.fn();
    const target = start({ provide: ErrorHandler, useValue: { handleError } });
    target.onShare(() => {
      throw error;
    });
    target.onShare(second);
    await settle();

    await share({ text: 'one', files: [] });

    expect(handleError.mock.calls).toEqual([[error]]);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("reports an async handler's rejection without holding up the others", async () => {
    stubHost();
    const handleError = vi.fn();
    const error = new Error('save failed');
    const second = vi.fn();
    const target = start({ provide: ErrorHandler, useValue: { handleError } });
    target.onShare(() => Promise.reject(error));
    target.onShare(second);
    await settle();

    await share({ text: 'one', files: [] });

    expect(second).toHaveBeenCalledTimes(1);
    expect(handleError.mock.calls).toEqual([[error]]);
  });

  it('gives every handler registered as it starts the share that started the app', async () => {
    waiting.push({ text: 'one', files: [] });
    stubHost();
    const first = vi.fn();
    const second = vi.fn();
    const target = start();
    target.onShare(first);
    target.onShare(second);
    await settle();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('leaves the shares in the shell once its injector is destroyed, for the next app to take', async () => {
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();
    const stale = listeners['angularLynxShare']!;
    TestBed.resetTestingModule();

    waiting.push({ text: 'for the next app', files: [] });
    stale();
    await settle();

    expect(handler).not.toHaveBeenCalled();
    expect(waiting).toHaveLength(1);
    const next = vi.fn();
    start().onShare(next);
    await settle();
    expect(next.mock.calls[0]![0].text).toBe('for the next app');
  });

  it("takes its listener off the shell's event once its injector is destroyed", async () => {
    stubHost();
    start();
    await settle();
    expect(listeners['angularLynxShare']).toBeDefined();

    TestBed.resetTestingModule();
    await settle();

    // The emitter, and the relay to it, no longer keep the old service.
    expect(listeners['angularLynxShare']).toBeUndefined();
  });

  it('takes again while the shell says more shares are left', async () => {
    waiting.push(
      { text: 'one', files: [] },
      { text: 'two', files: [] },
      { text: 'three', files: [] },
    );
    // A shell that hands back one share at a time, as the iOS one does for
    // a backlog of large ones.
    take.mockImplementation((done: (result: object) => void) =>
      done({ shares: waiting.splice(0, 1), more: waiting.length > 0 }),
    );
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    expect(handler.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
      'three',
    ]);
    expect(take).toHaveBeenCalledTimes(3);
  });

  it('leaves the rest of a backlog in the shell until a handler is registered', async () => {
    waiting.push(
      { text: 'one', files: [] },
      { text: 'two', files: [] },
      { text: 'three', files: [] },
    );
    take.mockImplementation((done: (result: object) => void) =>
      done({ shares: waiting.splice(0, 1), more: waiting.length > 0 }),
    );
    stubHost();
    const target = start();
    await settle();
    expect(take).toHaveBeenCalledTimes(1);
    expect(waiting).toHaveLength(2);
    // The shell's events, such as the app coming to the front again, don't
    // read more of the backlog before a handler wants it.
    listeners['angularLynxShare']!();
    listeners['angularLynxShare']!();
    await settle();
    expect(take).toHaveBeenCalledTimes(1);

    const handler = vi.fn();
    const later = vi.fn();
    target.onShare(handler);
    target.onShare(later);
    await settle();

    // The whole backlog waited for the first handler, so it gets it alone.
    expect(handler.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
      'three',
    ]);
    expect(later).not.toHaveBeenCalled();
  });

  it('leaves shares that arrive one at a time in the shell while one waits for a handler', async () => {
    waiting.push({ text: 'one', files: [] });
    stubHost();
    const target = start();
    await settle();
    expect(take).toHaveBeenCalledTimes(1);

    // Each arrives on its own, with an event, and the shell has no more.
    await share({ text: 'two', files: [] });
    await share({ text: 'three', files: [] });
    expect(take).toHaveBeenCalledTimes(1);
    expect(waiting).toHaveLength(2);

    const handler = vi.fn();
    target.onShare(handler);
    await settle();
    expect(handler.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
      'three',
    ]);
  });

  it('never takes twice at once, and takes again for an event that came during a take', async () => {
    let answer: (() => void) | undefined;
    let inFlight = 0;
    let most = 0;
    take.mockImplementation((done: (result: object) => void) => {
      inFlight++;
      most = Math.max(most, inFlight);
      answer = () => {
        inFlight--;
        done({ shares: waiting.splice(0) });
      };
    });
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();
    expect(take).toHaveBeenCalledTimes(1);

    // The shell's events while the startup take hasn't answered.
    waiting.push({ text: 'one', files: [] });
    listeners['angularLynxShare']!();
    listeners['angularLynxShare']!();
    await settle();
    expect(take).toHaveBeenCalledTimes(1);

    answer!();
    await settle();
    answer!();
    await settle();

    expect(most).toBe(1);
    expect(take).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
    ]);
  });

  it('gives a share that arrives while a backlog drains to every handler registered by then', async () => {
    waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
    let answer: (() => void) | undefined;
    take.mockImplementation((done: (result: object) => void) => {
      answer = () =>
        done({ shares: waiting.splice(0, 1), more: waiting.length > 0 });
    });
    stubHost();
    const target = start();
    await settle();
    answer!(); // 'one' waits for a handler; 'two' stays in the shell.
    await settle();

    const first = vi.fn();
    const second = vi.fn();
    target.onShare(first);
    await settle(); // The first handler resumes the take for 'two'.
    target.onShare(second);
    // A new share arrives while that take hasn't answered.
    waiting.push({ text: 'new', files: [] });
    listeners['angularLynxShare']!();
    await settle();
    answer!(); // 'two', the backlog, with more for 'new'.
    await settle();
    answer!(); // 'new'
    await settle();

    expect(first.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
      'new',
    ]);
    // 'two' came in the page the event arrived during, and the shell doesn't
    // mark where the backlog ends, so that page goes to both.
    expect(second.mock.calls.map(([received]) => received.text)).toEqual([
      'two',
      'new',
    ]);
  });

  it('gives the rest of a backlog to one subscriber when the one it waited for ends', async () => {
    waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
    let answer: (() => void) | undefined;
    take.mockImplementation((done: (result: object) => void) => {
      answer = () =>
        done({ shares: waiting.splice(0, 1), more: waiting.length > 0 });
    });
    stubHost();
    const target = start();
    await settle();
    answer!(); // 'one' waits for a subscriber; 'two' stays in the shell.
    await settle();

    // take(1) ends the first subscription on 'one', and repeat() makes a
    // new one, behind the second subscriber.
    const first = vi.fn();
    const second = vi.fn();
    target.shares.pipe(takeEvents(1), repeat(2)).subscribe(first);
    target.shares.subscribe(second);
    await settle(); // 'one', and the take resumed for 'two'.
    answer!(); // 'two', which waited for the subscription that has ended.
    await settle();

    expect(first.mock.calls.map(([got]) => got.text)).toEqual(['one']);
    expect(second.mock.calls.map(([got]) => got.text)).toEqual(['two']);
  });

  it('keeps the rest of a backlog when the one it waited for ends and none is left', async () => {
    waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
    let answer: (() => void) | undefined;
    take.mockImplementation((done: (result: object) => void) => {
      answer = () =>
        done({ shares: waiting.splice(0, 1), more: waiting.length > 0 });
    });
    stubHost();
    const target = start();
    await settle();
    answer!(); // 'one' waits for a subscriber; 'two' stays in the shell.
    await settle();

    const first = vi.fn();
    target.shares.pipe(takeEvents(1)).subscribe(first);
    await settle(); // 'one', and the take resumed for 'two'.
    answer!(); // 'two', with nothing subscribed.
    await settle();
    const later = vi.fn();
    target.shares.subscribe(later);
    await settle();

    expect(first.mock.calls.map(([got]) => got.text)).toEqual(['one']);
    expect(later.mock.calls.map(([got]) => got.text)).toEqual(['two']);
  });

  it('gives every handler the page a take brings when an event came while the shell answered', async () => {
    // The shell answers each take with the page it's told to, when told.
    const pages: object[] = [
      { shares: [{ text: 'one', files: [] }], more: true },
      // The backlog's 'two', and 'new', which arrived during the take.
      {
        shares: [
          { text: 'two', files: [] },
          { text: 'new', files: [] },
        ],
      },
      { shares: [] },
    ];
    let answer: (() => void) | undefined;
    take.mockImplementation((done: (result: object) => void) => {
      const page = pages.shift();
      answer = () => done(page!);
    });
    stubHost();
    const target = start();
    await settle();
    answer!(); // 'one' waits for a handler, the rest in the shell.
    await settle();

    const first = vi.fn();
    const second = vi.fn();
    target.onShare(first); // Resumes the take for the backlog.
    await settle();
    target.onShare(second);
    listeners['angularLynxShare']!(); // 'new' arrives during the take.
    await settle();
    answer!();
    await settle();
    answer!();
    await settle();

    expect(first.mock.calls.map(([received]) => received.text)).toEqual([
      'one',
      'two',
      'new',
    ]);
    expect(second.mock.calls.map(([received]) => received.text)).toEqual([
      'two',
      'new',
    ]);
  });

  it('receives nothing on a host without the module, such as Lynx Explorer', async () => {
    stubHost({ module: {} });
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    listeners['angularLynxShare']!();
    await settle();

    expect(handler).not.toHaveBeenCalled();
  });

  it('takes nothing from a module that answers without shares', async () => {
    take.mockImplementation((done: (result?: object) => void) => done());
    stubHost();
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    expect(take).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });

  it('still takes the share that started the app where global events cannot be heard', async () => {
    waiting.push({ text: 'one', files: [] });
    stubHost({
      emitter: {
        addListener: () => {
          throw new Error('no background thread');
        },
      },
    });
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('takes it on a host without a GlobalEventEmitter too', async () => {
    waiting.push({ text: 'one', files: [] });
    stubHost({ emitter: null });
    const handler = vi.fn();
    start().onShare(handler);
    await settle();

    expect(handler).toHaveBeenCalledTimes(1);
  });

  describe('shares', () => {
    it('emits the share that started the app to every subscriber there is as it starts', async () => {
      waiting.push({ url: 'https://example.com/a', files: [] });
      stubHost();
      const target = start();
      const first = vi.fn();
      const second = vi.fn();
      target.shares.subscribe(first);
      target.shares.subscribe(second);
      await settle();

      expect(first.mock.calls).toEqual([
        [{ files: [], url: 'https://example.com/a' }],
      ]);
      expect(second).toHaveBeenCalledTimes(1);
    });

    it('emits each share to every subscriber until its subscription ends', async () => {
      stubHost();
      const target = start();
      const first = vi.fn();
      const second = vi.fn();
      const subscription = target.shares.subscribe(first);
      target.shares.subscribe(second);
      await settle();

      await share({ text: 'one', files: [] });
      subscription.unsubscribe();
      await share({ text: 'two', files: [] });

      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(2);
    });

    it('keeps a backlog that came before any subscriber for the first one, once the code subscribing has finished', async () => {
      waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
      take.mockImplementation((done: (result: object) => void) =>
        done({ shares: waiting.splice(0, 1), more: waiting.length > 0 }),
      );
      stubHost();
      const target = start();
      await settle();

      const first = vi.fn();
      const later = vi.fn();
      target.shares.subscribe(first);
      target.shares.subscribe(later);
      expect(first).not.toHaveBeenCalled();
      await settle();

      expect(first.mock.calls.map(([received]) => received.text)).toEqual([
        'one',
        'two',
      ]);
      expect(later).not.toHaveBeenCalled();
    });

    it('emits a share once to a subscription that resubscribes as it hears it', async () => {
      stubHost();
      const received = vi.fn();
      const target = start();
      // take(1) ends the subscription and repeat() makes a new one, both
      // while the share is being handed over: the new one waits for the next.
      target.shares.pipe(takeEvents(1), repeat(3)).subscribe(received);
      await settle();

      await share({ text: 'one', files: [] });
      expect(received).toHaveBeenCalledTimes(1);
      await share({ text: 'two', files: [] });
      expect(received).toHaveBeenCalledTimes(2);
    });

    it('skips a subscriber that an earlier one unsubscribed as it heard the share', async () => {
      stubHost();
      const target = start();
      const second = vi.fn();
      target.shares.subscribe(() => subscription.unsubscribe());
      const subscription = target.shares.subscribe(second);
      await settle();

      await share({ text: 'one', files: [] });

      expect(second).not.toHaveBeenCalled();
    });

    it('keeps the rest of the waiting shares for the subscription that follows one that ends', async () => {
      waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
      stubHost();
      const target = start();
      await settle();

      const received = vi.fn();
      target.shares.pipe(takeEvents(1), repeat(2)).subscribe(received);
      await settle();

      expect(received.mock.calls.map(([got]) => got.text)).toEqual([
        'one',
        'two',
      ]);
    });

    it('keeps the waiting shares for a later subscriber when the first ends before taking them all', async () => {
      waiting.push({ text: 'one', files: [] }, { text: 'two', files: [] });
      stubHost();
      const target = start();
      await settle();

      const earliest = vi.fn();
      target.shares.pipe(takeEvents(1)).subscribe(earliest);
      await settle();
      const later = vi.fn();
      target.shares.subscribe(later);
      await settle();

      expect(earliest.mock.calls.map(([got]) => got.text)).toEqual(['one']);
      expect(later.mock.calls.map(([got]) => got.text)).toEqual(['two']);
    });

    it('ends a subscription made in a component with takeUntilDestroyed()', async () => {
      stubHost();
      const received = vi.fn();
      @Component({ template: '' })
      class Inbox {
        constructor() {
          inject(LynxShareTarget)
            .shares.pipe(takeUntilDestroyed())
            .subscribe(received);
        }
      }
      start();
      const fixture = TestBed.createComponent(Inbox);
      await settle();
      await share({ text: 'one', files: [] });
      fixture.destroy();
      await share({ text: 'two', files: [] });

      expect(received).toHaveBeenCalledTimes(1);
    });

    it('completes its subscribers when the app is destroyed, and completes a late one at once', async () => {
      stubHost();
      const target = start();
      const complete = vi.fn();
      target.shares.subscribe({ complete });

      TestBed.resetTestingModule();
      expect(complete).toHaveBeenCalledTimes(1);

      const late = vi.fn();
      target.shares.subscribe({ complete: late });
      expect(late).toHaveBeenCalledTimes(1);
    });
  });
});
