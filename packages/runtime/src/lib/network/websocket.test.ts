import '@angular/compiler';
import { webSocket } from 'rxjs/webSocket';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from './base64';
import { LynxBlob } from './blob';
import { ɵenableWebSocket } from './enable';
import { installWebSocket } from './index';
import {
  LynxWebSocket,
  resetWebSocketsForTesting,
  utf8Length,
  WEBSOCKET_EVENT,
  WEBSOCKET_MODULE,
} from './websocket';

type NativeEvent = Record<string, unknown>;

/**
 * Stands in for the shells' AngularLynxWebSocket module, as main-thread code
 * calls it, and for the GlobalEventEmitter its events reach. Unit tests run
 * as the background thread, so the emitter is lynx.getJSModule()'s.
 */
const stubShell = () => {
  const calls: unknown[][] = [];
  const queued = new Map<number, number>();
  let listener: ((event: NativeEvent) => void) | undefined;
  const invoke = vi.fn((method: string, ...args: unknown[]) => {
    if (method === 'bufferedAmount') return queued.get(args[0] as number) ?? 0;
    calls.push([method, ...args]);
    return undefined;
  });
  const module = vi.fn(() => ({ invoke }));
  const emitter = {
    addListener: vi.fn((name: string, fn: (event: NativeEvent) => void) => {
      if (name === WEBSOCKET_EVENT) listener = fn;
    }),
    removeListener: vi.fn((name: string, fn: unknown) => {
      if (name === WEBSOCKET_EVENT && fn === listener) listener = undefined;
    }),
  };
  vi.stubGlobal('lynx', {
    module,
    getJSModule: (name: string) =>
      name === 'GlobalEventEmitter' ? emitter : undefined,
  });
  return {
    calls,
    queued,
    module,
    invoke,
    emitter,
    /** Sends a global event from the module, as the background thread hears it. */
    emit: (event: NativeEvent) => listener?.(event),
    listening: () => listener !== undefined,
  };
};

/**
 * Runs the microtasks and tasks the socket is waiting on.
 */
const flush = async () => {
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/**
 * Collects a socket's events, as `type` or `type: detail` strings.
 */
const record = (socket: LynxWebSocket) => {
  const seen: string[] = [];
  socket.addEventListener('open', () => seen.push('open'));
  socket.addEventListener('error', () => seen.push('error'));
  socket.addEventListener('message', (event: { data: unknown }) =>
    seen.push(`message: ${String(event.data)}`),
  );
  socket.addEventListener(
    'close',
    (event: { code: number; reason: string; wasClean: boolean }) =>
      seen.push(`close: ${event.code} ${event.reason} ${event.wasClean}`),
  );
  return seen;
};

let shell: ReturnType<typeof stubShell>;

/**
 * A socket the module has been asked to connect, and has opened.
 */
const openSocket = async (
  url = 'wss://example.com/live',
  protocols?: string[],
) => {
  const socket = new LynxWebSocket(url, protocols);
  await flush();
  shell.emit({
    type: 'open',
    id: 1,
    protocol: protocols?.[0] ?? '',
    extensions: '',
  });
  return socket;
};

beforeEach(() => {
  resetWebSocketsForTesting();
  shell = stubShell();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('LynxWebSocket', () => {
  it('connects once the listener is in place, and opens', async () => {
    const socket = new LynxWebSocket('wss://example.com/live', [
      'chat',
      'chat.v2',
    ]);
    const seen = record(socket);
    expect(socket.readyState).toBe(LynxWebSocket.CONNECTING);
    expect(socket.url).toBe('wss://example.com/live');
    expect(shell.calls).toEqual([]);
    await flush();
    expect(shell.module).toHaveBeenCalledWith(WEBSOCKET_MODULE);
    expect(shell.calls).toEqual([
      ['connect', 1, 'wss://example.com/live', ['chat', 'chat.v2']],
    ]);
    shell.emit({
      type: 'open',
      id: 1,
      protocol: 'chat',
      extensions: 'x-example',
    });
    expect(seen).toEqual(['open']);
    expect(socket.readyState).toBe(WebSocket.OPEN);
    expect(socket.protocol).toBe('chat');
    expect(socket.extensions).toBe('x-example');
  });

  it('has the ready states as statics and on each socket', () => {
    expect([
      LynxWebSocket.CONNECTING,
      LynxWebSocket.OPEN,
      LynxWebSocket.CLOSING,
      LynxWebSocket.CLOSED,
    ]).toEqual([0, 1, 2, 3]);
    const socket = new LynxWebSocket('ws://example.com');
    expect([
      socket.CONNECTING,
      socket.OPEN,
      socket.CLOSING,
      socket.CLOSED,
    ]).toEqual([0, 1, 2, 3]);
  });

  it('takes one subprotocol as a string, and none', async () => {
    new LynxWebSocket('ws://example.com/a', 'chat');
    new LynxWebSocket(new URL('ws://example.com/b'));
    await flush();
    expect(shell.calls).toEqual([
      ['connect', 1, 'ws://example.com/a', ['chat']],
      ['connect', 2, 'ws://example.com/b', []],
    ]);
  });

  it('turns an http(s) URL into a ws(s) one', () => {
    expect(new LynxWebSocket('http://example.com/a').url).toBe(
      'ws://example.com/a',
    );
    expect(new LynxWebSocket('https://example.com/a').url).toBe(
      'wss://example.com/a',
    );
  });

  it.each([
    ['example.com/live', /needs an absolute URL/],
    ['ftp://example.com/live', /'ftp' is not allowed/],
    ['wss://example.com/live#part', /Fragment identifiers are not allowed/],
    ['wss://example.com/live#', /Fragment identifiers are not allowed/],
  ])('throws a SyntaxError for %s', (url, message) => {
    expect(() => new LynxWebSocket(url)).toThrow(message);
    try {
      new LynxWebSocket(url);
    } catch (error) {
      expect((error as Error).name).toBe('SyntaxError');
    }
  });

  it('throws a SyntaxError for an invalid or repeated subprotocol', () => {
    expect(() => new LynxWebSocket('ws://example.com', 'two words')).toThrow(
      "The subprotocol 'two words' is invalid.",
    );
    expect(() => new LynxWebSocket('ws://example.com', ['a', 'a'])).toThrow(
      "The subprotocol 'a' is duplicated.",
    );
    expect(() => new LynxWebSocket('ws://example.com', [''])).toThrow(
      'is invalid',
    );
  });

  it.each([
    ['no main-thread modules', () => vi.stubGlobal('lynx', {})],
    ['no lynx', () => vi.stubGlobal('lynx', undefined)],
    [
      'no module by that name',
      () => vi.stubGlobal('lynx', { module: () => undefined }),
    ],
    [
      'a module lookup that throws',
      () =>
        vi.stubGlobal('lynx', {
          module: () => {
            throw new Error('no module');
          },
        }),
    ],
    [
      'a module without bufferedAmount',
      () => vi.stubGlobal('lynx', { module: () => ({ invoke: () => null }) }),
    ],
  ])('throws a NotSupportedError where the host has %s', (_why, host) => {
    host();
    let thrown: unknown;
    try {
      new LynxWebSocket('wss://example.com');
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).name).toBe('NotSupportedError');
    expect((thrown as Error).message).toContain('AngularLynxWebSocket');
  });

  it('finds the module once', () => {
    new LynxWebSocket('ws://example.com');
    new LynxWebSocket('ws://example.com');
    expect(shell.module).toHaveBeenCalledTimes(1);
  });

  it('sends text, and binary as base64, from an ArrayBuffer, a view or a Blob', async () => {
    const socket = await openSocket();
    socket.send('hé');
    socket.send(new Uint8Array([1, 2, 3]).buffer);
    socket.send(new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 3));
    socket.send(new DataView(new Uint8Array([9]).buffer));
    socket.send(new LynxBlob(['ab']) as unknown as Blob);
    socket.send(42 as unknown as string);
    expect(shell.calls.slice(1)).toEqual([
      ['sendText', 1, 'hé'],
      ['sendBinary', 1, bytesToBase64(new Uint8Array([1, 2, 3]))],
      ['sendBinary', 1, bytesToBase64(new Uint8Array([1, 2]))],
      ['sendBinary', 1, bytesToBase64(new Uint8Array([9]))],
      ['sendBinary', 1, bytesToBase64(new Uint8Array([97, 98]))],
      ['sendText', 1, '42'],
    ]);
  });

  it('sends a message of more than 1 MB whole', async () => {
    const socket = await openSocket();
    const big = new Uint8Array(1_500_000).map((_, i) => i % 251);
    socket.send(big);
    const [, , sent] = shell.calls.at(-1)!;
    expect(Buffer.from(sent as string, 'base64').equals(Buffer.from(big))).toBe(
      true,
    );
    socket.binaryType = 'arraybuffer';
    let received: ArrayBuffer | undefined;
    socket.onmessage = (event) => {
      received = event.data as ArrayBuffer;
    };
    shell.emit({ type: 'message', id: 1, binary: true, data: sent });
    expect(new Uint8Array(received!)).toEqual(big);
  });

  it('throws an InvalidStateError for a send before it opens', () => {
    const socket = new LynxWebSocket('ws://example.com');
    let thrown: unknown;
    try {
      socket.send('early');
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).name).toBe('InvalidStateError');
  });

  it("reads bufferedAmount from the module's queue, once a task", async () => {
    const socket = new LynxWebSocket('ws://example.com');
    // Before the module is asked to connect, nothing is queued.
    expect(socket.bufferedAmount).toBe(0);
    await flush();
    shell.emit({ type: 'open', id: 1 });
    shell.queued.set(1, 2048);
    expect(socket.bufferedAmount).toBe(2048);
    // The module writes on its own thread, but the queue reads as it was
    // when the task first read it, as the standard has it.
    shell.queued.set(1, 0);
    expect(socket.bufferedAmount).toBe(2048);
    await flush();
    expect(socket.bufferedAmount).toBe(0);
    await flush();
    shell.queued.set(1, Number.NaN);
    expect(socket.bufferedAmount).toBe(0);
  });

  // OkHttp writes on its own thread, and on a fast network (the Android
  // emulator's loopback) it can write a send before the next line runs
  // (issue #1211).
  it('counts a send in bufferedAmount until the task ends, however soon the module writes it', async () => {
    const socket = await openSocket();
    await flush();
    shell.queued.set(1, 10);
    const write = shell.invoke.getMockImplementation()!;
    shell.invoke.mockImplementation((method: string, ...args: unknown[]) => {
      // Written at once, the backlog with it.
      if (method === 'sendBinary' || method === 'sendText') {
        shell.queued.set(1, 0);
      }
      return write(method, ...args);
    });

    socket.send(new Uint8Array(1500));
    expect(socket.bufferedAmount).toBe(10 + 1500);
    socket.send('é');
    expect(socket.bufferedAmount).toBe(10 + 1500 + 2);
    await flush();
    expect(socket.bufferedAmount).toBe(0);
  });

  it("reads the module's queue again for a message, which is a task of its own", async () => {
    const socket = await openSocket();
    shell.queued.set(1, 100);
    expect(socket.bufferedAmount).toBe(100);
    shell.queued.set(1, 0);
    const read: number[] = [];
    socket.onmessage = () => read.push(socket.bufferedAmount);
    shell.emit({ type: 'message', id: 1, data: 'hi' });
    expect(read).toEqual([0]);
  });

  it('drops a send once it is closing or closed, and counts it in bufferedAmount', async () => {
    const socket = await openSocket();
    shell.queued.set(1, 10);
    socket.close();
    socket.send('é');
    socket.send(new Uint8Array(4));
    expect(socket.bufferedAmount).toBe(10 + 2 + 4);
    shell.emit({
      type: 'close',
      id: 1,
      code: 1000,
      reason: '',
      wasClean: true,
    });
    socket.send('abc');
    expect(socket.bufferedAmount).toBe(2 + 4 + 3);
    expect(shell.calls.filter(([method]) => method === 'sendText')).toEqual([]);
  });

  it('delivers text, and binary as a Blob or an ArrayBuffer by binaryType', async () => {
    const socket = await openSocket('wss://example.com:8443/live');
    const events: { data: unknown; origin: string }[] = [];
    socket.onmessage = (event) => events.push(event);
    expect(socket.binaryType).toBe('blob');
    shell.emit({ type: 'message', id: 1, data: 'hi' });
    shell.emit({
      type: 'message',
      id: 1,
      binary: true,
      data: btoa('\x01\x02\x03'),
    });
    socket.binaryType = 'arraybuffer';
    shell.emit({
      type: 'message',
      id: 1,
      binary: true,
      data: btoa('\x01\x02\x03'),
    });
    // A value binaryType doesn't have is ignored.
    socket.binaryType = 'text' as 'blob';
    expect(socket.binaryType).toBe('arraybuffer');
    shell.emit({ type: 'message', id: 1 });
    expect(events[0]!.data).toBe('hi');
    expect(events[0]!.origin).toBe('wss://example.com:8443');
    expect(events[1]!.data).toBeInstanceOf(LynxBlob);
    expect(
      new Uint8Array(await (events[1]!.data as LynxBlob).arrayBuffer()),
    ).toEqual(new Uint8Array([1, 2, 3]));
    expect(events[2]!.data).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(events[2]!.data as ArrayBuffer)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(events[3]!.data).toBe('');
  });

  it('closes with a code and a reason, through CLOSING to CLOSED', async () => {
    const socket = await openSocket();
    const seen = record(socket);
    socket.close(4000, 'done');
    expect(socket.readyState).toBe(LynxWebSocket.CLOSING);
    expect(shell.calls.at(-1)).toEqual(['close', 1, 4000, 'done']);
    // A second close does nothing.
    socket.close();
    expect(shell.calls.filter(([method]) => method === 'close')).toHaveLength(
      1,
    );
    // A message the server sent before it read the close is dropped, as a
    // browser drops what arrives once it's closing.
    shell.emit({ type: 'message', id: 1, data: 'late' });
    shell.emit({
      type: 'close',
      id: 1,
      code: 4000,
      reason: 'done',
      wasClean: true,
    });
    expect(socket.readyState).toBe(LynxWebSocket.CLOSED);
    expect(seen).toEqual(['close: 4000 done true']);
    socket.close();
    expect(shell.calls.filter(([method]) => method === 'close')).toHaveLength(
      1,
    );
  });

  it('closes with 1000 when no code is given', async () => {
    const socket = await openSocket();
    socket.close();
    expect(shell.calls.at(-1)).toEqual(['close', 1, 1000, '']);
  });

  it.each([999, 1001, 2999, 5000])(
    'throws an InvalidAccessError for close code %s',
    async (code) => {
      const socket = await openSocket();
      let thrown: unknown;
      try {
        socket.close(code);
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error).name).toBe('InvalidAccessError');
      expect(socket.readyState).toBe(LynxWebSocket.OPEN);
    },
  );

  it('throws a SyntaxError for a reason of more than 123 bytes', async () => {
    const socket = await openSocket();
    expect(() => socket.close(1000, 'é'.repeat(62))).toThrow('123 UTF-8 bytes');
    socket.close(1000, 'é'.repeat(61) + 'a');
    expect(socket.readyState).toBe(LynxWebSocket.CLOSING);
  });

  it('reports a failure as an error and then a close', async () => {
    const socket = await openSocket();
    const seen = record(socket);
    shell.emit({ type: 'error', id: 1, message: 'connection reset' });
    shell.emit({
      type: 'close',
      id: 1,
      code: 1006,
      reason: '',
      wasClean: false,
    });
    expect(seen).toEqual(['error', 'close: 1006  false']);
  });

  it('reads a close without a code or reason as 1006', async () => {
    const socket = await openSocket();
    const seen = record(socket);
    shell.emit({ type: 'close', id: 1 });
    expect(seen).toEqual(['close: 1006  false']);
  });

  it('gives up on a connection closed before the module was asked', async () => {
    const socket = new LynxWebSocket('ws://example.com');
    const seen = record(socket);
    socket.close();
    expect(socket.readyState).toBe(LynxWebSocket.CLOSING);
    await flush();
    expect(shell.calls).toEqual([]);
    expect(seen).toEqual(['error', 'close: 1006  false']);
    expect(socket.readyState).toBe(LynxWebSocket.CLOSED);
  });

  it('asks the module to give up on a connection closed while it connects', async () => {
    const socket = new LynxWebSocket('ws://example.com');
    await flush();
    socket.close();
    expect(shell.calls.at(-1)).toEqual(['close', 1, 1000, '']);
    // The module reports it failed, and an open that crossed it is ignored.
    shell.emit({ type: 'open', id: 1 });
    expect(socket.readyState).toBe(LynxWebSocket.CLOSING);
  });

  it('fails the socket where the listener cannot be added', async () => {
    vi.stubGlobal('lynx', {
      module: shell.module,
      getJSModule: () => undefined,
    });
    const socket = new LynxWebSocket('ws://example.com');
    const seen = record(socket);
    await flush();
    expect(seen).toEqual(['error', 'close: 1006  false']);
    expect(shell.calls).toEqual([]);
  });

  it('fails only once when closed before the listener could be added', async () => {
    vi.stubGlobal('lynx', {
      module: shell.module,
      getJSModule: () => undefined,
    });
    const socket = new LynxWebSocket('ws://example.com');
    const seen = record(socket);
    socket.close();
    await flush();
    expect(seen).toEqual(['error', 'close: 1006  false']);
  });

  it('fails the socket on the main thread when the background thread cannot be reached', async () => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    vi.stubGlobal('lynx', {
      module: shell.module,
      getJSContext: () => {
        throw new Error('no background thread');
      },
    });
    const socket = new LynxWebSocket('ws://example.com');
    const seen = record(socket);
    await flush();
    expect(seen).toEqual(['error', 'close: 1006  false']);
  });

  it('fails the socket, and lets go of it, when the module throws on connect', async () => {
    shell.invoke.mockImplementation((method: string) => {
      if (method === 'connect') throw new Error('no such method');
      return 0;
    });
    const socket = new LynxWebSocket('ws://example.com');
    const seen = record(socket);
    await flush();
    expect(seen).toEqual(['error', 'close: 1006  false']);
    expect(socket.readyState).toBe(LynxWebSocket.CLOSED);
    expect(shell.listening()).toBe(false);
  });

  it('fails the connection when the server chooses none of the subprotocols asked for', async () => {
    const socket = new LynxWebSocket('ws://example.com', ['chat', 'chat.v2']);
    const seen = record(socket);
    await flush();
    shell.emit({ type: 'open', id: 1, protocol: '', extensions: '' });
    expect(seen).toEqual(['error', 'close: 1006  false']);
    expect(socket.readyState).toBe(LynxWebSocket.CLOSED);
    expect(socket.protocol).toBe('');
    expect(shell.calls.at(-1)).toEqual(['close', 1, 1002, '']);
    await flush();
    expect(shell.listening()).toBe(false);
  });

  it('fails the connection when the server chooses a subprotocol not asked for', async () => {
    const unasked = new LynxWebSocket('ws://example.com/a');
    const other = new LynxWebSocket('ws://example.com/b', ['chat']);
    const seen = [record(unasked), record(other)];
    await flush();
    shell.emit({ type: 'open', id: 1, protocol: 'chat' });
    shell.emit({ type: 'open', id: 2, protocol: 'chat.v2' });
    expect(seen).toEqual([
      ['error', 'close: 1006  false'],
      ['error', 'close: 1006  false'],
    ]);
    expect(shell.calls.filter(([method]) => method === 'close')).toEqual([
      ['close', 1, 1002, ''],
      ['close', 2, 1002, ''],
    ]);
  });

  it('hands each event to its own socket, with one listener for them all', async () => {
    const first = new LynxWebSocket('ws://example.com/1');
    const second = new LynxWebSocket('ws://example.com/2');
    const seenFirst = record(first);
    const seenSecond = record(second);
    await flush();
    expect(shell.emitter.addListener).toHaveBeenCalledTimes(1);
    shell.emit({ type: 'open', id: 2 });
    shell.emit({ type: 'message', id: 2, data: 'two' });
    // An event for no socket, or without an id, is dropped.
    shell.emit({ type: 'message', id: 9, data: 'nobody' });
    shell.emit({ type: 'message', data: 'nobody' });
    (shell.emit as (event: unknown) => void)(null);
    expect(seenFirst).toEqual([]);
    expect(seenSecond).toEqual(['open', 'message: two']);
    expect(first.readyState).toBe(LynxWebSocket.CONNECTING);
  });

  it('lets go of the listener once the last socket has closed, and adds it again', async () => {
    const first = await openSocket();
    const second = new LynxWebSocket('ws://example.com/2');
    await flush();
    shell.emit({ type: 'close', id: 1, code: 1000, wasClean: true });
    await flush();
    expect(shell.emitter.removeListener).not.toHaveBeenCalled();
    shell.emit({ type: 'close', id: 2, code: 1000, wasClean: true });
    await flush();
    expect(shell.emitter.removeListener).toHaveBeenCalledTimes(1);
    expect(shell.listening()).toBe(false);
    expect(first.readyState).toBe(second.readyState);
    new LynxWebSocket('ws://example.com/3');
    await flush();
    expect(shell.emitter.addListener).toHaveBeenCalledTimes(2);
    expect(shell.calls.at(-1)).toEqual([
      'connect',
      3,
      'ws://example.com/3',
      [],
    ]);
  });

  it('ignores the background thread going before the listener is let go of', async () => {
    await openSocket();
    vi.stubGlobal('lynx', {
      module: shell.module,
      getJSModule: () => ({
        removeListener: () => {
          throw new Error('gone');
        },
      }),
    });
    shell.emit({ type: 'close', id: 1, code: 1000, wasClean: true });
    await flush();
  });

  it('ignores an event type it does not know', async () => {
    const socket = await openSocket();
    const seen = record(socket);
    shell.emit({ type: 'pong', id: 1 });
    expect(seen).toEqual([]);
  });

  it('runs on<type> handlers first, then listeners, and reports a handler that throws', async () => {
    const socket = new LynxWebSocket('ws://example.com');
    const order: string[] = [];
    socket.addEventListener('open', () => order.push('listener'));
    socket.onopen = () => {
      order.push('onopen');
      throw new Error('handler failed');
    };
    const errors: unknown[] = [];
    const queue = vi
      .spyOn(globalThis, 'queueMicrotask')
      .mockImplementation((task) => {
        try {
          task();
        } catch (error) {
          errors.push(error);
        }
      });
    await flush();
    shell.emit({ type: 'open', id: 1 });
    queue.mockRestore();
    expect(order).toEqual(['onopen', 'listener']);
    expect(errors).toEqual([new Error('handler failed')]);
  });

  it('sets the event target while it dispatches, and puts back what it found', async () => {
    const socket = await openSocket();
    const event = { type: 'custom' } as {
      type: string;
      target?: unknown;
      currentTarget?: unknown;
      eventPhase?: number;
    };
    let during: unknown[] = [];
    socket.addEventListener('custom', (e: typeof event) => {
      during = [e.target, e.currentTarget, e.eventPhase];
    });
    socket.dispatchEvent(event);
    expect(during).toEqual([socket, socket, 2]);
    expect(event.target).toBe(socket);
    expect('currentTarget' in event).toBe(false);
    expect('eventPhase' in event).toBe(false);
    // What an outer dispatch set stays.
    const nested = { type: 'custom', currentTarget: 'outer', eventPhase: 3 };
    socket.dispatchEvent(nested);
    expect(nested.currentTarget).toBe('outer');
    expect(nested.eventPhase).toBe(3);
  });

  it('removes a listener, and its events have the standard fields', async () => {
    const socket = new LynxWebSocket('ws://example.com');
    const listener = vi.fn();
    socket.addEventListener('open', listener);
    socket.removeEventListener('open', listener);
    let open: Record<string, unknown> | undefined;
    socket.onopen = (event) => {
      open = event as unknown as Record<string, unknown>;
      (event as { preventDefault(): void }).preventDefault();
      (event as { stopPropagation(): void }).stopPropagation();
      (
        event as { stopImmediatePropagation(): void }
      ).stopImmediatePropagation();
    };
    await flush();
    shell.emit({ type: 'open', id: 1 });
    expect(listener).not.toHaveBeenCalled();
    expect(open).toMatchObject({
      type: 'open',
      bubbles: false,
      cancelable: false,
      isTrusted: true,
    });
    expect((open!['composedPath'] as () => unknown[]).call(open)).toEqual([
      socket,
    ]);
    const lone = new (Object.getPrototypeOf(open!).constructor)('lone') as {
      composedPath(): unknown[];
    };
    expect(lone.composedPath()).toEqual([]);
  });

  it('counts UTF-8 bytes as they are sent', () => {
    expect(utf8Length('a')).toBe(1);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
    expect(utf8Length('😀')).toBe(4);
    // A lone surrogate is sent as U+FFFD.
    expect(utf8Length('\ud83d')).toBe(3);
    expect(utf8Length('\ud83da')).toBe(4);
    expect(utf8Length('\ude00')).toBe(3);
  });
});

describe("rxjs's webSocket()", () => {
  it('opens, sends and receives JSON through a LynxWebSocket', async () => {
    const subject = webSocket<{ text: string }>({
      url: 'wss://example.com/live',
      WebSocketCtor: LynxWebSocket as unknown as typeof WebSocket,
    });
    const received: unknown[] = [];
    let completed = false;
    subject.subscribe({
      next: (value) => received.push(value),
      complete: () => {
        completed = true;
      },
    });
    subject.next({ text: 'queued before open' });
    await flush();
    shell.emit({ type: 'open', id: 1 });
    expect(shell.calls.slice(1)).toEqual([
      ['sendText', 1, '{"text":"queued before open"}'],
    ]);
    shell.emit({ type: 'message', id: 1, data: '{"text":"hi"}' });
    expect(received).toEqual([{ text: 'hi' }]);
    shell.emit({
      type: 'close',
      id: 1,
      code: 1000,
      reason: '',
      wasClean: true,
    });
    expect(completed).toBe(true);
  });

  it('closes the socket with a code when it errors, and errors on an unclean close', async () => {
    const subject = webSocket({
      url: 'wss://example.com/live',
      WebSocketCtor: LynxWebSocket as unknown as typeof WebSocket,
    });
    subject.subscribe({ error: () => {} });
    await flush();
    shell.emit({ type: 'open', id: 1 });
    subject.error({ code: 4001, reason: 'bye' });
    expect(shell.calls.at(-1)).toEqual(['close', 1, 4001, 'bye']);

    const failing = webSocket({
      url: 'wss://example.com/other',
      WebSocketCtor: LynxWebSocket as unknown as typeof WebSocket,
    });
    let failure: unknown;
    failing.subscribe({
      error: (error) => {
        failure = error;
      },
    });
    await flush();
    shell.emit({ type: 'open', id: 2 });
    shell.emit({ type: 'error', id: 2 });
    shell.emit({ type: 'close', id: 2, code: 1006, wasClean: false });
    expect(failure).toMatchObject({ type: 'error' });
  });

  it("finds the main thread's WebSocket by itself, once the runtime has installed it", async () => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    vi.stubGlobal('__WEB__', false);
    vi.stubGlobal('WebSocket', undefined);
    // The relay to the background thread, as the main thread reaches the
    // GlobalEventEmitter: answered here.
    vi.stubGlobal('lynx', {
      module: shell.module,
      getJSContext: () => ({ dispatchEvent: () => {} }),
    });
    ɵenableWebSocket();
    expect(globalThis.WebSocket).toBe(LynxWebSocket);
    const subject = webSocket('wss://example.com/live');
    subject.subscribe();
    expect(shell.module).toHaveBeenCalledWith(WEBSOCKET_MODULE);
  });
});

describe('ɵenableWebSocket', () => {
  it('installs WebSocket and Blob on the main thread only where they are missing', () => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    vi.stubGlobal('__WEB__', false);
    vi.stubGlobal('WebSocket', undefined);
    vi.stubGlobal('Blob', undefined);
    ɵenableWebSocket();
    expect(globalThis.WebSocket).toBe(LynxWebSocket);
    expect(globalThis.Blob).toBe(LynxBlob);
    const own = class {};
    const target: Record<string, unknown> = { WebSocket: own };
    installWebSocket(target);
    expect(target['WebSocket']).toBe(own);
  });

  it('does nothing on the background thread or in the web preview', () => {
    vi.stubGlobal('WebSocket', undefined);
    ɵenableWebSocket();
    expect(globalThis.WebSocket).toBeUndefined();
    vi.stubGlobal('__MAIN_THREAD__', true);
    vi.stubGlobal('__WEB__', true);
    ɵenableWebSocket();
    expect(globalThis.WebSocket).toBeUndefined();
  });
});
