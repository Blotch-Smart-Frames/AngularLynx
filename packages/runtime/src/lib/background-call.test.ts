import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as BackgroundCallModule from './background-call';

type Listener = (event: { data: string }) => unknown;

/**
 * A fake thread context that records listeners and dispatched events, so a test
 * can play the other thread.
 */
const fakeContext = () => {
  const listeners: Record<string, Listener> = {};
  const dispatched: Array<{ type: string; data: string }> = [];
  return {
    listeners,
    dispatched,
    context: {
      addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
      dispatchEvent: (event: { type: string; data: string }) =>
        dispatched.push(event),
    },
  };
};

/**
 * Fresh-imports the module with the given thread + lynx globals in place. It
 * installs its listeners at module load, so they must be stubbed first.
 */
const load = async (opts: {
  mainThread?: boolean;
  lynx?: unknown;
}): Promise<typeof BackgroundCallModule> => {
  vi.resetModules();
  if (opts.mainThread !== undefined) {
    vi.stubGlobal('__MAIN_THREAD__', opts.mainThread);
  }
  vi.stubGlobal('lynx', opts.lynx);
  return import('./background-call');
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('callOnBackground()', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('on the background thread', () => {
    it('runs accessibilityAnnounce directly and resolves when Lynx is done', async () => {
      const accessibilityAnnounce = vi.fn((_opts, done: () => void) => done());
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { accessibilityAnnounce },
      });

      await callOnBackground('accessibilityAnnounce', 'Saved');

      expect(accessibilityAnnounce).toHaveBeenCalledWith(
        { content: 'Saved' },
        expect.any(Function),
      );
    });

    it('treats a missing __MAIN_THREAD__ as the background thread', async () => {
      const setObserverFrameRate = vi.fn();
      const { callOnBackground } = await load({
        lynx: { setObserverFrameRate },
      });

      await callOnBackground('setObserverFrameRate', { forPageRect: 10 });

      expect(setObserverFrameRate).toHaveBeenCalledWith({ forPageRect: 10 });
    });

    it('rejects with a clear error when the API is missing', async () => {
      const { callOnBackground } = await load({ mainThread: false, lynx: {} });

      await expect(callOnBackground('addFont', 'A', 'a.ttf')).rejects.toThrow(
        'lynx.addFont is not available in this environment',
      );
    });

    it('rejects when lynx is not defined', async () => {
      const { callOnBackground } = await load({ mainThread: false });

      await expect(callOnBackground('resumeExposure')).rejects.toThrow(
        'lynx.resumeExposure is not available in this environment',
      );
    });

    it('resolves addFont when Lynx reports no error', async () => {
      const addFont = vi.fn((_font, done: (err?: unknown) => void) => done());
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { addFont },
      });

      await callOnBackground('addFont', 'Inter', 'inter.ttf');

      expect(addFont).toHaveBeenCalledWith(
        { 'font-family': 'Inter', src: 'inter.ttf' },
        expect.any(Function),
      );
    });

    it("resolves addFont once the shell has replaced the app's packaged font", async () => {
      const calls: string[] = [];
      let replaced = (): void => {};
      const replaceBundledFont = vi.fn((_family: string, done: () => void) => {
        calls.push('replaceBundledFont');
        replaced = done;
      });
      vi.stubGlobal('NativeModules', {
        AngularLynxShell: { replaceBundledFont },
      });
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: {
          addFont: (_font: unknown, done: () => void) => {
            calls.push('addFont');
            done();
          },
        },
      });

      const added = callOnBackground('addFont', 'Inter', 'inter.ttf').then(() =>
        calls.push('resolved'),
      );
      await vi.waitFor(() => expect(replaceBundledFont).toHaveBeenCalled());

      expect(replaceBundledFont).toHaveBeenCalledWith(
        'Inter',
        expect.any(Function),
      );
      expect(calls).toEqual(['addFont', 'replaceBundledFont']);
      replaced();
      await added;
      expect(calls).toEqual(['addFont', 'replaceBundledFont', 'resolved']);
    });

    it("rejects addFont when the shell can't load the font to replace the packaged one", async () => {
      vi.stubGlobal('NativeModules', {
        AngularLynxShell: {
          replaceBundledFont: (_family: string, done: (e: string) => void) =>
            done("Couldn't load the font added as Inter"),
        },
      });
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { addFont: (_font: unknown, done: () => void) => done() },
      });

      await expect(
        callOnBackground('addFont', 'Inter', 'inter.ttf'),
      ).rejects.toThrow("Couldn't load the font added as Inter");
    });

    it('resolves addFont once the iOS shell has loaded the font', async () => {
      const loadFont = vi.fn(
        (_family: string, _src: string, done: (e: string) => void) => done(''),
      );
      vi.stubGlobal('NativeModules', { AngularLynxShell: { loadFont } });
      const addFont = vi.fn((_font: unknown, done: () => void) => done());
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { addFont },
      });

      await callOnBackground('addFont', 'Inter', 'url("inter.ttf")');

      expect(loadFont).toHaveBeenCalledWith(
        'Inter',
        'url("inter.ttf")',
        expect.any(Function),
      );
      expect(addFont).toHaveBeenCalledBefore(loadFont);
    });

    it("rejects addFont when the iOS shell can't load the font", async () => {
      vi.stubGlobal('NativeModules', {
        AngularLynxShell: {
          loadFont: (_f: string, _s: string, done: (e: string) => void) =>
            done("Couldn't load the font added as Inter"),
        },
      });
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { addFont: (_font: unknown, done: () => void) => done() },
      });

      await expect(
        callOnBackground('addFont', 'Inter', 'url("inter.ttf")'),
      ).rejects.toThrow("Couldn't load the font added as Inter");
    });

    it('resolves addFont in a shell without either method, as one ejected earlier', async () => {
      vi.stubGlobal('NativeModules', { AngularLynxShell: {} });
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { addFont: (_font: unknown, done: () => void) => done() },
      });

      await expect(
        callOnBackground('addFont', 'Inter', 'inter.ttf'),
      ).resolves.toBeUndefined();
    });

    it('rejects addFont with the error Lynx reports', async () => {
      const failure = new Error('bad font');
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: {
          addFont: (_font: unknown, done: (e: unknown) => void) =>
            done(failure),
        },
      });

      await expect(callOnBackground('addFont', 'A', 'a.ttf')).rejects.toBe(
        failure,
      );
    });

    it('passes stopExposure an empty object when given no options', async () => {
      const stopExposure = vi.fn();
      const { callOnBackground } = await load({
        mainThread: false,
        lynx: { stopExposure },
      });

      await callOnBackground('stopExposure');
      await callOnBackground('stopExposure', { sendEvent: false });

      expect(stopExposure.mock.calls).toEqual([[{}], [{ sendEvent: false }]]);
    });

    it("answers the OS version from this thread's SystemInfo", async () => {
      const { callOnBackground } = await load({ mainThread: false, lynx: {} });

      await expect(callOnBackground('osVersion')).resolves.toBeUndefined();

      vi.stubGlobal('SystemInfo', { osVersion: '26.1' });
      await expect(callOnBackground('osVersion')).resolves.toBe('26.1');
    });

    it("runs the main thread's fetch on this thread's fetch, and aborts it by ID", async () => {
      let signal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              signal = init.signal!;
              signal.addEventListener('abort', () => reject(signal!.reason));
            }),
        ),
      );
      const { callOnBackground } = await load({ mainThread: false, lynx: {} });

      const pending = callOnBackground('fetch', 3, {
        url: 'https://example.com/',
        method: 'GET',
        headers: [],
        body: null,
        options: {},
      });
      await callOnBackground('abortFetch', 3);

      expect(signal!.aborted).toBe(true);
      await expect(pending).rejects.toBeDefined();
    });
    it("streams the main thread's fetch to this thread's listener when it runs in place", async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          status: 200,
          statusText: 'OK',
          url: '',
          redirected: false,
          headers: new Headers({ 'content-type': 'text/plain' }),
          text: async () => 'whole',
        })),
      );
      const { callOnBackground, listenToFetchStream } = await load({
        mainThread: false,
        lynx: {},
      });
      const messages: unknown[] = [];
      const stop = listenToFetchStream(5, (message) => messages.push(message));

      const head = await callOnBackground('fetchStream', 5, {
        url: 'https://example.com/',
        method: 'GET',
        headers: [],
        body: null,
        options: {},
      });

      expect(head.body).toBeNull();
      expect(messages).toEqual([
        { id: 5, text: 'whole' },
        { id: 5, end: true },
      ]);
      stop();
      // With no listener and no main thread to reach, the messages go nowhere.
      await expect(
        callOnBackground('fetchStream', 5, {
          url: 'https://example.com/',
          method: 'GET',
          headers: [],
          body: null,
          options: {},
        }),
      ).resolves.toMatchObject({ status: 200 });
      expect(messages).toHaveLength(2);
    });

    it('keeps a newer listener for the same request when an older one stops', async () => {
      const { listenToFetchStream } = await load({
        mainThread: false,
        lynx: {},
      });
      const first = vi.fn();
      const second = vi.fn();
      const stopFirst = listenToFetchStream(6, first);
      const stopSecond = listenToFetchStream(6, second);
      stopFirst();
      stopSecond();
      stopSecond();
      expect(first).not.toHaveBeenCalled();
      expect(second).not.toHaveBeenCalled();
    });
  });

  describe('the background thread relay', () => {
    const loadBackground = async (lynx: Record<string, unknown> = {}) => {
      const core = fakeContext();
      await load({
        mainThread: false,
        lynx: { getCoreContext: () => core.context, ...lynx },
      });
      return core;
    };

    const send = async (
      core: ReturnType<typeof fakeContext>,
      message: unknown,
    ) => {
      await core.listeners['AngularLynx.BackgroundCall']!({
        data: JSON.stringify(message),
      });
      return core.dispatched.map((e) => ({
        type: e.type,
        ...JSON.parse(e.data),
      }));
    };

    it('runs a call from the main thread and replies with the result', async () => {
      const resumeExposure = vi.fn();
      const core = await loadBackground({ resumeExposure });

      const replies = await send(core, {
        id: 3,
        name: 'resumeExposure',
        args: [],
      });

      expect(resumeExposure).toHaveBeenCalled();
      expect(replies).toEqual([
        { type: 'AngularLynx.BackgroundCallResult', id: 3 },
      ]);
    });

    it('waits for an asynchronous result before replying', async () => {
      let done: () => void = () => {};
      const core = await loadBackground({
        accessibilityAnnounce: (_opts: unknown, cb: () => void) => (done = cb),
      });

      const reply = send(core, {
        id: 1,
        name: 'accessibilityAnnounce',
        args: ['Hi'],
      });
      expect(core.dispatched).toHaveLength(0);
      done();

      expect(await reply).toEqual([
        { type: 'AngularLynx.BackgroundCallResult', id: 1 },
      ]);
    });

    it("sends a streamed fetch's messages to the main thread, after its head", async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          status: 200,
          statusText: 'OK',
          url: '',
          redirected: false,
          headers: new Headers({ 'content-type': 'text/plain' }),
          text: async () => 'whole',
        })),
      );
      const core = await loadBackground();

      const replies = await send(core, {
        id: 2,
        name: 'fetchStream',
        args: [
          9,
          {
            url: 'https://example.com/',
            method: 'GET',
            headers: [],
            body: null,
            options: {},
          },
        ],
      });

      expect(replies).toEqual([
        { type: 'AngularLynx.FetchStream', id: 9, text: 'whole' },
        { type: 'AngularLynx.FetchStream', id: 9, end: true },
        {
          type: 'AngularLynx.BackgroundCallResult',
          id: 2,
          value: {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/',
            redirected: false,
            headers: [['content-type', 'text/plain']],
            body: null,
          },
        },
      ]);
    });

    it('replies with the error message when the call fails', async () => {
      const core = await loadBackground();

      const replies = await send(core, { id: 4, name: 'addFont', args: [] });

      expect(replies).toEqual([
        {
          type: 'AngularLynx.BackgroundCallResult',
          id: 4,
          error: 'lynx.addFont is not available in this environment',
        },
      ]);
    });

    it('replies with an error that is not an Error as a string', async () => {
      const core = await loadBackground({
        addFont: (_font: unknown, done: (e: unknown) => void) =>
          done('font server down'),
      });

      const replies = await send(core, {
        id: 5,
        name: 'addFont',
        args: ['A', 'a.ttf'],
      });

      expect(replies[0].error).toBe('font server down');
    });

    it('replies with an error for an unknown call', async () => {
      const core = await loadBackground();

      const replies = await send(core, { id: 6, name: 'nope', args: [] });

      expect(replies[0].error).toBe('Unknown background call: nope');
    });

    it('subscribes to session storage and forwards each change', async () => {
      let notify: (value: unknown) => void = () => {};
      const subscribeSessionStorage = vi.fn(
        (_key: string, cb: (value: unknown) => void) => {
          notify = cb;
          return 11;
        },
      );
      const unsubscribeSessionStorage = vi.fn();
      const core = await loadBackground({
        subscribeSessionStorage,
        unsubscribeSessionStorage,
      });

      await send(core, {
        id: 7,
        name: 'subscribeSessionStorage',
        args: ['theme', 2],
      });
      notify({ mode: 'dark' });
      await send(core, {
        id: 8,
        name: 'unsubscribeSessionStorage',
        args: [2],
      });

      expect(subscribeSessionStorage).toHaveBeenCalledWith(
        'theme',
        expect.any(Function),
      );
      expect(
        core.dispatched
          .filter((e) => e.type === 'AngularLynx.SessionStorageChange')
          .map((e) => JSON.parse(e.data)),
      ).toEqual([{ relayId: 2, value: { mode: 'dark' } }]);
      expect(unsubscribeSessionStorage).toHaveBeenCalledWith('theme', 11);
    });

    it('ignores an unsubscribe for a subscription it never made', async () => {
      const unsubscribeSessionStorage = vi.fn();
      const core = await loadBackground({ unsubscribeSessionStorage });

      await send(core, {
        id: 9,
        name: 'unsubscribeSessionStorage',
        args: [99],
      });

      expect(unsubscribeSessionStorage).not.toHaveBeenCalled();
    });

    it('installs nothing when getCoreContext throws', async () => {
      await expect(
        load({
          mainThread: false,
          lynx: {
            getCoreContext: () => {
              throw new Error('no context');
            },
          },
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('on the main thread', () => {
    const loadMain = async () => {
      const js = fakeContext();
      const mod = await load({
        mainThread: true,
        lynx: { getJSContext: () => js.context },
      });
      const sent = () => js.dispatched.map((e) => JSON.parse(e.data));
      const reply = (message: unknown) =>
        js.listeners['AngularLynx.BackgroundCallResult']!({
          data: JSON.stringify(message),
        });
      return { mod, js, sent, reply };
    };

    it('sends the call to the background thread and resolves with its reply', async () => {
      const { mod, sent, reply } = await loadMain();

      const call = mod.callOnBackground('accessibilityAnnounce', 'Saved');
      const [message] = sent();
      reply({ id: message.id, value: 'ok' });

      expect(message).toEqual({
        id: message.id,
        name: 'accessibilityAnnounce',
        args: ['Saved'],
      });
      await expect(call).resolves.toBe('ok');
    });

    it('rejects with the error the background thread reports', async () => {
      const { mod, sent, reply } = await loadMain();

      const call = mod.callOnBackground('addFont', 'A', 'a.ttf');
      reply({ id: sent()[0].id, error: 'bad font' });

      await expect(call).rejects.toThrow('bad font');
    });

    it("hands each streamed fetch's message to the listener for its request", async () => {
      const { mod, js } = await loadMain();
      const messages: unknown[] = [];
      const stop = mod.listenToFetchStream(4, (message) =>
        messages.push(message),
      );
      const stream = (message: unknown) =>
        js.listeners['AngularLynx.FetchStream']!({
          data: JSON.stringify(message),
        });

      stream({ id: 4, text: 'one' });
      // Another request's, which nothing here listens for.
      stream({ id: 8, text: 'other' });
      stop();
      stream({ id: 4, end: true });

      expect(messages).toEqual([{ id: 4, text: 'one' }]);
    });

    it('ignores a reply to a call it is not waiting for', async () => {
      const { reply } = await loadMain();

      expect(() => reply({ id: 123 })).not.toThrow();
    });

    it("rejects when it can't reach the background thread", async () => {
      const { callOnBackground } = await load({ mainThread: true, lynx: {} });

      await expect(
        callOnBackground('setObserverFrameRate', {}),
      ).rejects.toThrow(
        "Can't reach the background thread to call lynx.setObserverFrameRate in this environment",
      );
    });

    it('delivers session storage changes to the subscribed listener', async () => {
      const { mod, js, sent } = await loadMain();
      const listener = vi.fn();

      const relayId = mod.subscribeSessionStorageFromMainThread(
        'theme',
        listener,
      );
      js.listeners['AngularLynx.SessionStorageChange']!({
        data: JSON.stringify({ relayId, value: { mode: 'dark' } }),
      });

      expect(sent()[0]).toMatchObject({
        name: 'subscribeSessionStorage',
        args: ['theme', relayId],
      });
      expect(listener).toHaveBeenCalledWith({ mode: 'dark' });
    });

    it('unsubscribes through the background thread', async () => {
      const { mod, js, sent } = await loadMain();
      const listener = vi.fn();
      const relayId = mod.subscribeSessionStorageFromMainThread(
        'theme',
        listener,
      );

      mod.unsubscribeSessionStorageFromMainThread(relayId);
      mod.unsubscribeSessionStorageFromMainThread(relayId);
      js.listeners['AngularLynx.SessionStorageChange']!({
        data: JSON.stringify({ relayId, value: 1 }),
      });

      expect(sent().map((m) => m.name)).toEqual([
        'subscribeSessionStorage',
        'unsubscribeSessionStorage',
      ]);
      expect(listener).not.toHaveBeenCalled();
    });

    it("drops the listener when the subscription can't reach the background thread", async () => {
      const mod = await load({ mainThread: true, lynx: {} });
      const listener = vi.fn();

      const relayId = mod.subscribeSessionStorageFromMainThread(
        'theme',
        listener,
      );
      await flush();
      mod.unsubscribeSessionStorageFromMainThread(relayId);

      // Nothing to unsubscribe from, so nothing throws or is sent.
      expect(listener).not.toHaveBeenCalled();
    });

    it('swallows an unsubscribe the background thread rejects', async () => {
      const { mod, sent, reply } = await loadMain();
      const relayId = mod.subscribeSessionStorageFromMainThread('k', vi.fn());

      mod.unsubscribeSessionStorageFromMainThread(relayId);
      reply({ id: sent()[1].id, error: 'gone' });
      await flush();

      expect(sent()).toHaveLength(2);
    });

    it('installs nothing when getJSContext throws', async () => {
      await expect(
        load({
          mainThread: true,
          lynx: {
            getJSContext: () => {
              throw new Error('no context');
            },
          },
        }),
      ).resolves.toBeDefined();
    });
  });

  it('installs nothing when lynx is not defined', async () => {
    await expect(load({ mainThread: true })).resolves.toBeDefined();
  });

  // The testing library's environment emulates both threads in one realm,
  // where the runtime loads once, on the main thread, and gives them new
  // contexts after each test (issue #198).
  describe("in the testing library's environment", () => {
    /**
     * A main thread and a background thread whose contexts deliver to each
     * other, as Lynx's do: the main thread dispatches on its JS context to the
     * background thread, which dispatches on its core context back.
     */
    const threadPair = () => {
      const on = {
        main: {} as Record<string, Listener[]>,
        background: {} as Record<string, Listener[]>,
      };
      const context = (
        thread: 'main' | 'background',
        other: 'main' | 'background',
      ) => ({
        addEventListener: (type: string, fn: Listener) => {
          (on[thread][type] ??= []).push(fn);
        },
        dispatchEvent: ({ type, data }: { type: string; data: string }) => {
          on[other][type]?.forEach((fn) => fn({ data }));
        },
      });
      return {
        on,
        js: context('main', 'background'),
        core: context('background', 'main'),
      };
    };

    /**
     * Loads the module on the main thread of an environment whose threads
     * `pair()` connects, as the testing library's `lynxTestingEnv` does.
     */
    const loadInEnvironment = async (
      pair: () => ReturnType<typeof threadPair>,
      lynx: Record<string, unknown> = {},
    ) => {
      vi.stubGlobal('lynxTestingEnv', {
        backgroundThread: {
          globalThis: { lynx: { getCoreContext: () => pair().core } },
        },
      });
      return load({
        mainThread: true,
        lynx: { getJSContext: () => pair().js, ...lynx },
      });
    };

    it('answers a call on the background thread of the same copy', async () => {
      const pair = threadPair();
      const resumeExposure = vi.fn();
      const mod = await loadInEnvironment(() => pair, { resumeExposure });

      await mod.callOnBackground('resumeExposure');

      expect(resumeExposure).toHaveBeenCalledOnce();
    });

    it('installs each half on a context once, however many calls it makes', async () => {
      const pair = threadPair();
      const mod = await loadInEnvironment(() => pair);
      vi.stubGlobal('SystemInfo', { osVersion: '26.1' });

      await mod.callOnBackground('osVersion');
      await expect(mod.callOnBackground('osVersion')).resolves.toBe('26.1');

      expect(pair.on.background['AngularLynx.BackgroundCall']).toHaveLength(1);
      expect(pair.on.main['AngularLynx.BackgroundCallResult']).toHaveLength(1);
      expect(pair.on.main['AngularLynx.SessionStorageChange']).toHaveLength(1);
      expect(pair.on.main['AngularLynx.Callback']).toHaveLength(1);
    });

    it('installs both halves on the new contexts a reset gives the threads', async () => {
      let pair = threadPair();
      const mod = await loadInEnvironment(() => pair);
      vi.stubGlobal('SystemInfo', { osVersion: '26.1' });
      await mod.callOnBackground('osVersion');

      pair = threadPair();

      await expect(mod.callOnBackground('osVersion')).resolves.toBe('26.1');
    });

    it('sends the call as anywhere else when the environment has another shape', async () => {
      const js = fakeContext();
      vi.stubGlobal('lynxTestingEnv', {});
      const mod = await load({
        mainThread: true,
        lynx: { getJSContext: () => js.context },
      });

      const call = mod.callOnBackground('resumeExposure');
      const [message] = js.dispatched.map((e) => JSON.parse(e.data));
      js.listeners['AngularLynx.BackgroundCallResult']!({
        data: JSON.stringify({ id: message.id }),
      });

      await expect(call).resolves.toBeUndefined();
    });

    it("doesn't answer in place in an app's bundle, where the build says it never runs in one", async () => {
      // So the background thread's half isn't in the main-thread script.
      vi.stubGlobal('__LYNX_TESTING_ENV__', false);
      const pair = threadPair();
      const resumeExposure = vi.fn();
      const mod = await loadInEnvironment(() => pair, { resumeExposure });

      void mod.callOnBackground('resumeExposure');
      await flush();

      expect(resumeExposure).not.toHaveBeenCalled();
      expect(pair.on.background['AngularLynx.BackgroundCall']).toBeUndefined();
    });
  });

  // NativeModules, JS modules and prefetching exist only on the background
  // thread, and Angular runs on the main thread, so LynxNativeModule and
  // LynxResourcePrefetch relay their calls (issue #81).
  describe('relaying modules and callbacks', () => {
    const loadBackground = async (lynx: Record<string, unknown> = {}) => {
      const core = fakeContext();
      const mod = await load({
        mainThread: false,
        lynx: { getCoreContext: () => core.context, ...lynx },
      });
      const send = async (name: string, args: unknown[]) => {
        await core.listeners['AngularLynx.BackgroundCall']!({
          data: JSON.stringify({ id: 1, name, args }),
        });
        const reply = core.dispatched.find(
          (e) => e.type === 'AngularLynx.BackgroundCallResult',
        );
        return JSON.parse(reply!.data);
      };
      const callbacks = () =>
        core.dispatched
          .filter((e) => e.type === 'AngularLynx.Callback')
          .map((e) => JSON.parse(e.data));
      return { core, mod, send, callbacks };
    };

    const loadMain = async () => {
      const js = fakeContext();
      const mod = await load({
        mainThread: true,
        lynx: { getJSContext: () => js.context },
      });
      const sent = () =>
        js.dispatched
          .filter((e) => e.type === 'AngularLynx.BackgroundCall')
          .map((e) => JSON.parse(e.data));
      const callBack = (id: number, args: unknown[]) =>
        js.listeners['AngularLynx.Callback']!({
          data: JSON.stringify({ id, args }),
        });
      return { js, mod, sent, callBack };
    };

    describe('on the background thread', () => {
      it('releases nothing, as its functions go to the module as they are', async () => {
        const { mod } = await loadBackground();
        const callback = () => {};

        expect(mod.relayFunctions(callback)).toBe(callback);
        expect(() => mod.releaseFunction(callback)).not.toThrow();
      });

      it('requests and cancels resource prefetches', async () => {
        const requestResourcePrefetch = vi.fn((_data, done) =>
          done({ code: 0 }),
        );
        const cancelResourcePrefetch = vi.fn((_data, done) =>
          done({ code: 1 }),
        );
        const { mod } = await loadBackground({
          requestResourcePrefetch,
          cancelResourcePrefetch,
        });
        const data = { data: [{ uri: 'a.jpg', type: 'image' }] };

        await expect(
          mod.callOnBackground('requestResourcePrefetch', data),
        ).resolves.toEqual({ code: 0 });
        await expect(
          mod.callOnBackground('cancelResourcePrefetch', data),
        ).resolves.toEqual({ code: 1 });
        expect(requestResourcePrefetch).toHaveBeenCalledWith(
          data,
          expect.any(Function),
        );
      });

      it("resolves a bridge call with the bridge's first value", async () => {
        const call = vi.fn((_name, _params, done) => done('id-1', 'ignored'));
        vi.stubGlobal('NativeModules', { bridge: { call, on: vi.fn() } });
        const { send } = await loadBackground();

        const reply = await send('nativeBridgeCall', ['getId', { a: 1 }]);

        expect(call).toHaveBeenCalledWith(
          'getId',
          { a: 1 },
          expect.any(Function),
        );
        expect(reply).toEqual({ id: 1, value: 'id-1' });
      });

      it('resolves a bridge call undefined without a bridge', async () => {
        const { mod } = await loadBackground();

        await expect(
          mod.callOnBackground('nativeBridgeCall', 'getId', {}),
        ).resolves.toBeUndefined();
      });

      it("sends a bridge event to the main thread's callback", async () => {
        let listener: (...args: unknown[]) => void = () => {};
        vi.stubGlobal('NativeModules', {
          bridge: {
            call: vi.fn(),
            on: (_name: string, fn: (...args: unknown[]) => void) =>
              (listener = fn),
          },
        });
        const { send, callbacks } = await loadBackground();

        await send('nativeBridgeOn', [
          'onDeepLink',
          { __angularLynxCallback: 4 },
        ]);
        listener('app://home', 2);

        expect(callbacks()).toEqual([{ id: 4, args: ['app://home', 2] }]);
      });

      // Lynx's bridge has no off(), so each listener handed to it stays for
      // good: LynxNativeModule.events() gives a new one each time an event's
      // subscriptions all end and another starts (issue #1491).
      it('gives the bridge one listener for each event, and takes a released one off it', async () => {
        const on = vi.fn();
        vi.stubGlobal('NativeModules', { bridge: { call: vi.fn(), on } });
        const { send, callbacks } = await loadBackground();
        await send('nativeBridgeOn', [
          'onDeepLink',
          { __angularLynxCallback: 4 },
        ]);
        await send('releaseFunctions', [[4]]);
        await send('nativeBridgeOn', [
          'onDeepLink',
          { __angularLynxCallback: 5 },
        ]);
        await send('nativeBridgeOn', ['onPush', { __angularLynxCallback: 6 }]);

        on.mock.calls[0]![1]('app://home');

        expect(on.mock.calls.map(([name]) => name)).toEqual([
          'onDeepLink',
          'onPush',
        ]);
        expect(callbacks()).toEqual([{ id: 5, args: ['app://home'] }]);
      });

      it('calls a listener given twice twice, as the bridge would', async () => {
        const on = vi.fn();
        vi.stubGlobal('NativeModules', { bridge: { call: vi.fn(), on } });
        const { send, callbacks } = await loadBackground();
        for (let i = 0; i < 2; i++) {
          await send('nativeBridgeOn', [
            'onDeepLink',
            { __angularLynxCallback: 4 },
          ]);
        }

        on.mock.calls[0]![1]('app://home');

        expect(callbacks()).toEqual([
          { id: 4, args: ['app://home'] },
          { id: 4, args: ['app://home'] },
        ]);
      });

      it('keeps a bridge listener this thread passed, which has no ID to release, while one released as the event runs reaches nothing', async () => {
        const on = vi.fn();
        vi.stubGlobal('NativeModules', { bridge: { call: vi.fn(), on } });
        const { mod, send, callbacks } = await loadBackground();
        // Called on this thread, the relay runs the handler with the
        // function as it is.
        const own = vi.fn(() => mod.callOnBackground('releaseFunctions', [4]));
        await mod.callOnBackground('nativeBridgeOn', 'onDeepLink', own);
        await send('nativeBridgeOn', [
          'onDeepLink',
          { __angularLynxCallback: 4 },
        ]);
        await send('nativeBridgeOn', [
          'onDeepLink',
          { __angularLynxCallback: 5 },
        ]);

        on.mock.calls[0]![1]('first');
        on.mock.calls[0]![1]('second');

        expect(own.mock.calls).toEqual([['first'], ['second']]);
        expect(callbacks()).toEqual([
          { id: 5, args: ['first'] },
          { id: 5, args: ['second'] },
        ]);
      });

      it("sends nothing from a callback's stand-in once the main thread lets go of it", async () => {
        let done: (value: number) => void = () => {};
        vi.stubGlobal('NativeModules', {
          DeviceModule: {
            watch: (callback: (value: number) => void) => (done = callback),
          },
        });
        const { send, callbacks } = await loadBackground();
        await send('callModule', [
          'native',
          'DeviceModule',
          'watch',
          [{ __angularLynxCallback: 7 }],
        ]);
        done(1);

        await send('releaseFunctions', [[7]]);
        done(2);

        expect(callbacks()).toEqual([{ id: 7, args: [1] }]);
      });

      it('calls a native module method on the module, with stand-ins for callbacks', async () => {
        const device = {
          level: 0.5,
          getBatteryLevel(this: { level: number }, done: (v: number) => void) {
            done(this.level);
          },
        };
        vi.stubGlobal('NativeModules', { DeviceModule: device });
        const { send, callbacks } = await loadBackground();

        const reply = await send('callModule', [
          'native',
          'DeviceModule',
          'getBatteryLevel',
          [{ __angularLynxCallback: 7 }],
        ]);

        expect(reply).toEqual({ id: 1 });
        expect(callbacks()).toEqual([{ id: 7, args: [0.5] }]);
      });

      it("replies with a native module method's return value, awaiting a promise", async () => {
        vi.stubGlobal('NativeModules', {
          Info: { version: async () => '4.1' },
        });
        const { send } = await loadBackground();

        const reply = await send('callModule', [
          'native',
          'Info',
          'version',
          [],
        ]);

        expect(reply).toEqual({ id: 1, value: '4.1' });
      });

      it('replies with an error for a native module the host lacks', async () => {
        const { send } = await loadBackground();

        const reply = await send('callModule', ['native', 'Nope', 'run', []]);

        expect(reply.error).toBe('NativeModules: Nope.run is not available');
      });

      it('calls a JS module method, reusing one stand-in per callback', async () => {
        const listeners: Array<(...args: unknown[]) => void> = [];
        const emitter = {
          addListener: (_event: string, fn: (...args: unknown[]) => void) =>
            listeners.push(fn),
        };
        const { send, callbacks } = await loadBackground({
          getJSModule: (name: string) =>
            name === 'GlobalEventEmitter' ? emitter : undefined,
        });

        for (let i = 0; i < 2; i++) {
          await send('callModule', [
            'js',
            'GlobalEventEmitter',
            'addListener',
            ['ping', { __angularLynxCallback: 2 }],
          ]);
        }
        listeners[0]!(['pong']);

        expect(listeners[0]).toBe(listeners[1]);
        expect(callbacks()).toEqual([{ id: 2, args: [['pong']] }]);
      });

      it('replies with an error for a JS module that is not registered', async () => {
        const { send } = await loadBackground({ getJSModule: () => undefined });

        const reply = await send('callModule', ['js', 'Nope', 'emit', []]);

        expect(reply.error).toBe(
          'lynx.getJSModule: Nope.emit is not available',
        );
      });

      it('replies with an error when there is no JS module registry', async () => {
        const { send } = await loadBackground();

        const reply = await send('callModule', ['js', 'Nope', 'emit', []]);

        expect(reply.error).toContain('is not available');
      });

      it('drops callback arguments JSON cannot copy', async () => {
        let listener: (...args: unknown[]) => void = () => {};
        vi.stubGlobal('NativeModules', {
          bridge: {
            call: vi.fn(),
            on: (_name: string, fn: (...args: unknown[]) => void) =>
              (listener = fn),
          },
        });
        const { send, callbacks } = await loadBackground();
        await send('nativeBridgeOn', ['evt', { __angularLynxCallback: 1 }]);
        const circular: Record<string, unknown> = {};
        circular['self'] = circular;

        expect(() => listener(circular)).not.toThrow();
        expect(callbacks()).toEqual([]);
      });

      it('registers a JS module whose methods call back to the main thread', async () => {
        const registerModule = vi.fn();
        const { send, callbacks } = await loadBackground({ registerModule });

        await send('registerJSModule', [
          'shared',
          {
            count: 3,
            items: [1, { __angularLynxCallback: 6 }],
            ping: { __angularLynxCallback: 5 },
          },
        ]);
        const [name, module] = registerModule.mock.calls[0]!;
        module.ping('a');
        module.items[1]('b');

        expect(name).toBe('shared');
        expect(module.count).toBe(3);
        expect(callbacks()).toEqual([
          { id: 5, args: ['a'] },
          { id: 6, args: ['b'] },
        ]);
      });

      it('registers a module made on this thread as it is', async () => {
        const registerModule = vi.fn();
        const { mod } = await loadBackground({ registerModule });
        const module = { values: [1, 2], nested: { a: 1 }, run: () => {} };

        await mod.callOnBackground('registerJSModule', 'own', module);

        expect(registerModule.mock.calls[0]![1]).toBe(module);
      });

      it("replies with an error when the result can't be sent", async () => {
        const circular: Record<string, unknown> = {};
        circular['self'] = circular;
        vi.stubGlobal('NativeModules', { Graph: { get: () => circular } });
        const { send } = await loadBackground();

        const reply = await send('callModule', ['native', 'Graph', 'get', []]);

        expect(reply.error).toContain(
          "The result of callModule can't be sent to the main thread",
        );
      });

      it('replies with what a native method passes its callback, sending no callback', async () => {
        const getItem = vi.fn((key: string, done: (result: unknown) => void) =>
          setTimeout(() => done({ value: `${key}!` }), 0),
        );
        vi.stubGlobal('NativeModules', { Store: { getItem } });
        const { send, callbacks } = await loadBackground();

        const reply = await send('callNativeModuleAsync', [
          'Store',
          'getItem',
          ['token'],
        ]);

        expect(reply).toEqual({ id: 1, value: { value: 'token!' } });
        expect(getItem.mock.contexts[0]).toEqual({ getItem });
        expect(callbacks()).toEqual([]);
      });

      it('replies with an error for a callback method the host lacks', async () => {
        vi.stubGlobal('NativeModules', { Store: {} });
        const { send } = await loadBackground();

        const reply = await send('callNativeModuleAsync', [
          'Store',
          'getItem',
          ['token'],
        ]);

        expect(reply.error).toBe(
          'NativeModules: Store.getItem is not available',
        );
      });
    });

    describe('on the main thread', () => {
      it('sends a function as a marker and calls it when the background thread does', async () => {
        const { mod, callBack } = await loadMain();
        const listener = vi.fn();

        const marker = mod.relayFunctions(listener) as {
          __angularLynxCallback: number;
        };
        callBack(marker.__angularLynxCallback, ['a', 1]);

        expect(listener).toHaveBeenCalledWith('a', 1);
      });

      it('gives a function the same marker every time, so removing a listener works', async () => {
        const { mod } = await loadMain();
        const listener = () => {};

        expect(mod.relayFunctions(listener)).toEqual(
          mod.relayFunctions(listener),
        );
        expect(mod.relayFunctions(() => {})).not.toEqual(
          mod.relayFunctions(listener),
        );
      });

      it('relays functions inside arrays and plain objects, called on their object', async () => {
        const { mod, callBack } = await loadMain();
        const options = {
          tag: 'x',
          success(this: { tag: string }) {
            seen.push(this.tag);
          },
        };
        const seen: string[] = [];

        const relayed = mod.relayFunctions(['name', options, 4, null]) as [
          string,
          { tag: string; success: { __angularLynxCallback: number } },
          number,
          null,
        ];
        callBack(relayed[1].success.__angularLynxCallback, []);

        expect(relayed[0]).toBe('name');
        expect(relayed[1].tag).toBe('x');
        expect(relayed[2]).toBe(4);
        expect(seen).toEqual(['x']);
      });

      it('ignores a callback it never sent', async () => {
        const { callBack } = await loadMain();

        expect(() => callBack(999, [])).not.toThrow();
      });

      it("sends a module's methods, including its class's, bound to it", async () => {
        const { mod, callBack } = await loadMain();
        class Counter {
          count = 1;
          label = { text: 'n' };
          increment(by: number) {
            this.count += by;
          }
        }
        const counter = new Counter();

        const relayed = mod.relayModuleObject(counter) as Record<
          string,
          { __angularLynxCallback: number }
        >;
        callBack(relayed['increment']!.__angularLynxCallback, [2]);

        expect(Object.keys(relayed).sort()).toEqual([
          'count',
          'increment',
          'label',
        ]);
        expect(relayed['count']).toBe(1);
        expect(counter.count).toBe(3);
      });

      it("sends a module's calls through a proxy that returns their result", async () => {
        const { mod, sent, js } = await loadMain();
        const device = mod.relayedModule('native', 'DeviceModule') as {
          getBatteryLevel(done: (level: number) => void): Promise<unknown>;
        };
        const done = vi.fn();

        const result = device.getBatteryLevel(done);
        const [message] = sent();
        js.listeners['AngularLynx.BackgroundCallResult']!({
          data: JSON.stringify({ id: message.id, value: 'ok' }),
        });

        expect(message.name).toBe('callModule');
        expect(message.args.slice(0, 3)).toEqual([
          'native',
          'DeviceModule',
          'getBatteryLevel',
        ]);
        expect(message.args[3]).toEqual([
          { __angularLynxCallback: expect.any(Number) },
        ]);
        await expect(result).resolves.toBe('ok');
      });

      it('returns the same proxy and methods for the same module', async () => {
        const { mod } = await loadMain();
        const a = mod.relayedModule('js', 'Emitter') as Record<string, unknown>;
        const b = mod.relayedModule('js', 'Emitter') as Record<string, unknown>;

        expect(a).toBe(b);
        expect(a['emit']).toBe(b['emit']);
        expect(mod.relayedModule('native', 'Emitter')).not.toBe(a);
      });

      it("isn't mistaken for a promise", async () => {
        const { mod } = await loadMain();
        const proxy = mod.relayedModule('native', 'DeviceModule') as Record<
          string | symbol,
          unknown
        >;

        expect(proxy['then']).toBeUndefined();
        expect(proxy[Symbol.toPrimitive]).toBeUndefined();
        await expect(Promise.resolve(proxy)).resolves.toBe(proxy);
      });
    });

    // Removing a relayed listener used to leave the main thread holding the
    // function, and everything it closes over, for the page's lifetime
    // (issue #995).
    describe('letting go of removed listeners', () => {
      // V8 runs a full collection when asked, which shows whether anything
      // still holds a function. The flag has to be set before the context
      // that reads `gc` is made.
      setFlagsFromString('--expose-gc');
      const gc = runInNewContext('gc') as () => void;

      /**
       * Lynx's EventEmitter (lynx-core's eventEmitter.ts): each addListener
       * holds the listener once more, and each removeListener lets go of one.
       */
      const lynxEmitter = () => {
        const events = new Map<string, Array<(...args: any[]) => void>>();
        return {
          events,
          addListener: (event: string, fn: (...args: any[]) => void) => {
            events.set(event, [...(events.get(event) ?? []), fn]);
          },
          removeListener: (event: string, fn: (...args: any[]) => void) => {
            const listeners = events.get(event) ?? [];
            const index = listeners.indexOf(fn);
            if (index >= 0) listeners.splice(index, 1);
          },
          removeAllListeners: (event?: string) => {
            if (event === undefined) events.clear();
            else events.delete(event);
          },
          emit: (event: string, args: unknown[]) => {
            for (const fn of events.get(event) ?? []) fn(...args);
          },
        };
      };

      /**
       * Both halves of the relay in one copy, wired to each other, with the
       * background thread's GlobalEventEmitter, as the testing library's
       * environment has them.
       */
      const loadBoth = async () => {
        const on = {
          main: {} as Record<string, Listener>,
          background: {} as Record<string, Listener>,
        };
        const calls: Array<{ name: string; args: unknown[] }> = [];
        const js = {
          addEventListener: (type: string, fn: Listener) => {
            on.main[type] = fn;
          },
          dispatchEvent: ({ type, data }: { type: string; data: string }) => {
            if (type === 'AngularLynx.BackgroundCall') {
              calls.push(JSON.parse(data));
            }
            void on.background[type]?.({ data });
          },
        };
        const core = {
          addEventListener: (type: string, fn: Listener) => {
            on.background[type] = fn;
          },
          dispatchEvent: ({ type, data }: { type: string; data: string }) =>
            void on.main[type]?.({ data }),
        };
        const emitter = lynxEmitter();
        // A module that answers each request through the callback sent
        // with it, and keeps the callback, as a native module may.
        const sender = {
          held: [] as Array<(...args: unknown[]) => void>,
          send(request: string, callback: (...args: unknown[]) => void) {
            this.held.push(callback);
            callback(`answer ${request}`);
          },
        };
        vi.stubGlobal('lynxTestingEnv', {
          backgroundThread: {
            globalThis: { lynx: { getCoreContext: () => core } },
          },
        });
        const mod = await load({
          mainThread: true,
          lynx: {
            getJSContext: () => js,
            getCoreContext: () => core,
            getJSModule: (name: string) =>
              name === 'GlobalEventEmitter'
                ? emitter
                : name === 'Sender'
                  ? sender
                  : undefined,
          },
        });
        const proxy = mod.relayedModule('js', 'GlobalEventEmitter') as {
          addListener(
            event: string,
            fn: (...args: any[]) => void,
          ): Promise<void>;
          removeListener(
            event: string,
            fn: (...args: any[]) => void,
          ): Promise<void>;
          removeAllListeners(event?: string): Promise<void>;
          emit(event: string, args: unknown[]): Promise<void>;
        };
        const senderProxy = mod.relayedModule('js', 'Sender') as {
          send(
            request: string,
            callback: (...args: any[]) => void,
          ): Promise<void>;
        };
        return { mod, proxy, emitter, calls, sender, senderProxy };
      };

      /**
       * A listener holding a large object, and a WeakRef to the object, to
       * see whether the relay keeps it after the listener has gone.
       */
      const heavyListener = (seen: unknown[]) => {
        const payload = { bytes: new Uint8Array(10_000) };
        const listener = (value: unknown) => {
          if (payload.bytes.length > 0) seen.push(value);
        };
        return { listener, payload: new WeakRef(payload) };
      };

      /**
       * Collects once the WeakRefs made in this turn may be cleared.
       */
      const collect = async () => {
        await flush();
        gc();
      };

      it("lets the main thread's function be collected once it's removed", async () => {
        const { proxy, emitter } = await loadBoth();
        const seen: unknown[] = [];
        let { listener, payload } = heavyListener(seen);

        await proxy.addListener('ping', listener);
        await proxy.emit('ping', ['a']);
        await flush();
        await proxy.removeListener('ping', listener);
        listener = undefined as never;
        await collect();

        expect(seen).toEqual(['a']);
        expect(emitter.events.get('ping')).toEqual([]);
        expect(payload.deref()).toBeUndefined();
      });

      it('keeps a function its emitter still holds for another event, or twice', async () => {
        const { proxy } = await loadBoth();
        const seen: unknown[] = [];
        const listener = (value: unknown) => seen.push(value);

        await proxy.addListener('ping', listener);
        await proxy.addListener('ping', listener);
        await proxy.addListener('pong', listener);
        await proxy.removeListener('ping', listener);
        await proxy.removeListener('pong', listener);
        await proxy.emit('ping', ['still']);
        await flush();
        await proxy.removeListener('ping', listener);
        await proxy.emit('ping', ['gone']);
        await flush();

        expect(seen).toEqual(['still']);
      });

      it('sends the functions it lets go of, so the background thread drops their stand-ins', async () => {
        const { proxy, emitter, calls } = await loadBoth();
        const listener = () => {};

        await proxy.addListener('ping', listener);
        const added = emitter.events.get('ping')![0];
        await proxy.removeListener('ping', listener);
        await proxy.addListener('ping', listener);
        const addedAgain = emitter.events.get('ping')![0];

        const [add, remove, again] = calls.map((call) => call.args);
        const marker = (args: unknown[]) => (args[3] as unknown[])[1];
        expect(add).toHaveLength(4);
        expect(remove![4]).toEqual([
          (marker(remove!) as { __angularLynxCallback: number })
            .__angularLynxCallback,
        ]);
        // Added again, it's a new function to both threads.
        expect(marker(again!)).not.toEqual(marker(add!));
        expect(addedAgain).not.toBe(added);
      });

      it('lets go of the listeners removeAllListeners() removes', async () => {
        const { proxy, mod } = await loadBoth();
        const seen: unknown[] = [];
        let ping = heavyListener(seen);
        let pong = heavyListener(seen);
        const other = mod.relayedModule('js', 'Other') as typeof proxy;
        const kept = (value: unknown) => seen.push(`kept ${value}`);

        await proxy.addListener('ping', ping.listener);
        await proxy.addListener('pong', pong.listener);
        await other.addListener('ping', kept).catch(() => {});
        await proxy.removeAllListeners('ping');
        const pingRef = ping.payload;
        ping = undefined as never;
        await collect();
        expect(pingRef.deref()).toBeUndefined();
        expect(pong.payload.deref()).toBeDefined();

        await proxy.removeAllListeners();
        const pongRef = pong.payload;
        pong = undefined as never;
        await collect();
        expect(pongRef.deref()).toBeUndefined();

        // Other modules' listeners, and calls that remove nothing, keep theirs.
        await proxy.removeAllListeners();
        await proxy.removeAllListeners(7 as never);
        expect(mod.relayFunctions(kept)).toEqual(mod.relayFunctions(kept));
      });

      it('keeps a function that also went where the relay cannot follow', async () => {
        const { proxy, mod } = await loadBoth();
        const seen: unknown[] = [];
        let { listener, payload } = heavyListener(seen);

        await proxy.addListener('ping', listener);
        mod.relayFunctions(listener);
        await proxy.removeListener('ping', listener);
        listener = undefined as never;
        await collect();

        expect(payload.deref()).toBeDefined();
      });

      it('keeps a pinned function that is then added and removed', async () => {
        const { proxy, mod } = await loadBoth();
        const seen: unknown[] = [];
        let { listener, payload } = heavyListener(seen);

        const marker = mod.relayFunctions(listener);
        await proxy.addListener('ping', listener);
        await proxy.removeListener('ping', listener);
        listener = undefined as never;
        await collect();

        expect(payload.deref()).toBeDefined();
        expect(marker).toBeDefined();
      });

      it('lets go of a listener removed without being added', async () => {
        const { proxy, calls } = await loadBoth();

        await proxy.removeListener('ping', () => {});

        expect(calls[0]!.args[4]).toEqual([expect.any(Number)]);
      });

      it('drops the stand-ins even when the module is missing', async () => {
        const { mod } = await loadBoth();
        const missing = mod.relayedModule('js', 'Missing') as {
          addListener(event: string, fn: () => void): Promise<void>;
          removeListener(event: string, fn: () => void): Promise<void>;
        };
        const listener = () => {};

        await expect(missing.addListener('ping', listener)).rejects.toThrow(
          'lynx.getJSModule: Missing.addListener is not available',
        );
        await expect(missing.removeListener('ping', listener)).rejects.toThrow(
          'lynx.getJSModule: Missing.removeListener is not available',
        );
      });

      it('lets a released callback be collected, and drops its stand-in, so a later call reaches nothing', async () => {
        const { mod, sender, senderProxy, calls } = await loadBoth();
        const seen: unknown[] = [];
        let { listener, payload } = heavyListener(seen);

        await senderProxy.send('one', listener);
        await flush();
        mod.releaseFunction(listener);
        listener = undefined as never;
        await collect();
        sender.held[0]!('late');
        await flush();

        expect(seen).toEqual(['answer one']);
        expect(payload.deref()).toBeUndefined();
        expect(calls.at(-1)).toMatchObject({
          name: 'releaseFunctions',
          args: [[expect.any(Number)]],
        });
      });

      it('keeps a callback until it is released', async () => {
        const { sender, senderProxy } = await loadBoth();
        const seen: unknown[] = [];
        let { listener, payload } = heavyListener(seen);

        await senderProxy.send('one', listener);
        listener = undefined as never;
        await collect();
        sender.held[0]!('again');
        await flush();

        expect(payload.deref()).toBeDefined();
        expect(seen).toEqual(['answer one', 'again']);
      });

      it('keeps a released function its emitter still holds, until removeListener lets go of it', async () => {
        const { mod, proxy, emitter, senderProxy, calls } = await loadBoth();
        const seen: unknown[] = [];
        const listener = (value: unknown) => seen.push(value);

        await proxy.addListener('ping', listener);
        await senderProxy.send('one', listener);
        mod.releaseFunction(listener);
        await proxy.emit('ping', ['still']);
        await flush();
        await proxy.removeListener('ping', listener);

        expect(seen).toEqual(['answer one', 'still']);
        expect(calls.map((call) => call.name)).not.toContain(
          'releaseFunctions',
        );
        expect(calls.at(-1)!.args[4]).toEqual([expect.any(Number)]);
        expect(emitter.events.get('ping')).toEqual([]);
      });

      it('sends the function again as a new one once it is released', async () => {
        const { mod } = await loadBoth();
        const callback = () => {};

        const first = mod.relayFunctions(callback);
        mod.releaseFunction(callback);

        expect(mod.relayFunctions(callback)).not.toEqual(first);
      });

      it('relays other functions given to addListener as it always has', async () => {
        const { proxy, calls } = await loadBoth();
        const context = { handle: () => {} };

        await (proxy.addListener as (...args: unknown[]) => Promise<void>)(
          'ping',
          () => {},
          context,
        );
        await (proxy.addListener as (...args: unknown[]) => Promise<void>)(
          'ping',
          'not a function',
        );

        expect((calls[0]!.args[3] as unknown[])[2]).toEqual({
          handle: { __angularLynxCallback: expect.any(Number) },
        });
        expect((calls[1]!.args[3] as unknown[])[1]).toBe('not a function');
      });
    });

    it('leaves functions alone off the main thread', async () => {
      const { mod } = await loadBackground();
      const fn = () => {};
      const module = { fn };

      expect(mod.relayFunctions(fn)).toBe(fn);
      expect(mod.relayModuleObject(module)).toBe(module);
    });
  });
});
