import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxEventSource } from './event-source';
import { LynxReadableStream } from './readable-stream';
import { LynxTextDecoder } from './text-codec';

const URL_ = 'https://example.com/events';

/** A connection the fake server holds open, which a test writes to. */
type Connection = {
  url: string;
  init: RequestInit;
  write(text: string | Uint8Array): void;
  end(): void;
  fail(): void;
  aborted(): boolean;
};

let connections: Connection[];
/** What the next connection's response is, before its body. */
let nextResponse: { status: number; contentType: string; url?: string };

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const fakeFetch = vi.fn(async (url: string, init: RequestInit) => {
  let controller!: {
    enqueue(c: Uint8Array): void;
    close(): void;
    error(e: unknown): void;
  };
  const body = new LynxReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
  });
  const connection: Connection = {
    url,
    init,
    write: (text) =>
      controller.enqueue(
        typeof text === 'string' ? new TextEncoder().encode(text) : text,
      ),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError('connection lost')),
    aborted: () => !!init.signal?.aborted,
  };
  connections.push(connection);
  init.signal?.addEventListener('abort', () => {
    try {
      controller.error(init.signal!.reason);
    } catch {
      // Already closed.
    }
  });
  return {
    status: nextResponse.status,
    url: nextResponse.url ?? url,
    headers: new Headers({ 'content-type': nextResponse.contentType }),
    body,
  } as unknown as Response;
});

/**
 * Collects the events of `source`, as `type: data` strings.
 */
const record = (source: LynxEventSource, ...types: string[]) => {
  const seen: string[] = [];
  for (const type of ['open', 'error', 'message', ...types]) {
    source.addEventListener(type, (event: any) =>
      seen.push(event.data === undefined ? type : `${type}: ${event.data}`),
    );
  }
  return seen;
};

describe('LynxEventSource', () => {
  beforeEach(() => {
    connections = [];
    nextResponse = { status: 200, contentType: 'text/event-stream' };
    fakeFetch.mockClear();
    vi.stubGlobal('fetch', fakeFetch);
    vi.stubGlobal('TextDecoder', LynxTextDecoder);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('connects with Accept: text/event-stream, and opens', async () => {
    const source = new LynxEventSource(URL_);
    expect(source.readyState).toBe(LynxEventSource.CONNECTING);
    expect(source.url).toBe(URL_);
    expect(source.withCredentials).toBe(false);
    const seen = record(source);
    await flush();

    expect(connections[0]!.init.headers).toEqual({
      accept: 'text/event-stream',
    });
    expect(connections[0]!.init.cache).toBe('no-store');
    expect(source.readyState).toBe(LynxEventSource.OPEN);
    expect(seen).toEqual(['open']);
    source.close();
  });

  it('dispatches messages, with data lines joined, across chunks and line endings', async () => {
    const source = new LynxEventSource(URL_);
    const seen = record(source);
    await flush();
    const connection = connections[0]!;
    connection.write('data: one\n\n');
    connection.write('data: two\r\ndata: lines\r');
    connection.write('\n\r\n');
    connection.write('da');
    connection.write('ta:no space\r\rdata\n\n');
    await flush();

    expect(seen).toEqual([
      'open',
      'message: one',
      'message: two\nlines',
      'message: no space',
      'message: ',
    ]);
    source.close();
  });

  it('reads named events, comments, ids and a character a chunk splits', async () => {
    const source = new LynxEventSource(URL_);
    const ticks: { data: string; lastEventId: string; origin: string }[] = [];
    source.addEventListener('tick', (event: any) => ticks.push(event));
    const messages: string[] = [];
    source.onmessage = (event) => messages.push(event.data);
    await flush();
    const connection = connections[0]!;
    const bytes = new TextEncoder().encode('é');
    connection.write(': a comment\nevent: tick\nid: 7\ndata: ');
    connection.write(bytes.slice(0, 1));
    connection.write(bytes.slice(1));
    connection.write('\n\nunknown: field\ndata: plain\n\n');
    await flush();

    expect(
      ticks.map(({ data, lastEventId, origin }) => ({
        data,
        lastEventId,
        origin,
      })),
    ).toEqual([{ data: 'é', lastEventId: '7', origin: 'https://example.com' }]);
    expect(messages).toEqual(['plain']);
    source.close();
  });

  it('drops a leading byte order mark, and an event the stream ends before finishing', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    const seen = record(source);
    await vi.advanceTimersByTimeAsync(0);
    connections[0]!.write('﻿data: first\n\ndata: unfinished\n');
    connections[0]!.end();
    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toEqual(['open', 'message: first', 'error']);
    expect(source.readyState).toBe(LynxEventSource.CONNECTING);
    source.close();
  });

  it('reconnects after the stream ends, with Last-Event-ID and the retry time it set', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    const seen = record(source);
    await vi.advanceTimersByTimeAsync(0);
    connections[0]!.write('retry: 500\nid: 41\ndata: a\n\n');
    connections[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.readyState).toBe(LynxEventSource.CONNECTING);

    await vi.advanceTimersByTimeAsync(499);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
    expect(connections[1]!.init.headers).toEqual({
      accept: 'text/event-stream',
      'last-event-id': '41',
    });
    connections[1]!.write('data: b\n\n');
    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toEqual(['open', 'message: a', 'error', 'open', 'message: b']);
    source.close();
  });

  it('reconnects after 3 seconds when the connection drops, or the request fails', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    await vi.advanceTimersByTimeAsync(0);
    connections[0]!.fail();
    await vi.advanceTimersByTimeAsync(2999);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);

    fakeFetch.mockRejectedValueOnce(new TypeError('offline'));
    connections[1]!.end();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fakeFetch).toHaveBeenCalledTimes(3);
    expect(source.readyState).toBe(LynxEventSource.CONNECTING);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fakeFetch).toHaveBeenCalledTimes(4);
    source.close();
  });

  it('ignores a retry that isn’t digits, and an id with a NUL', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    await vi.advanceTimersByTimeAsync(0);
    connections[0]!.write(
      'retry: 1e3\nid: 1\ndata: a\n\nid: a\0b\ndata: b\n\n',
    );
    connections[0]!.end();
    await vi.advanceTimersByTimeAsync(3000);
    expect(connections[1]!.init.headers).toEqual({
      accept: 'text/event-stream',
      'last-event-id': '1',
    });
    source.close();
  });

  it('fails for good, with no reconnection, when the response isn’t a 200 text/event-stream', async () => {
    vi.useFakeTimers();
    for (const response of [
      { status: 204, contentType: 'text/event-stream' },
      { status: 500, contentType: 'text/event-stream' },
      { status: 200, contentType: 'application/json' },
    ]) {
      nextResponse = response;
      fakeFetch.mockClear();
      const source = new LynxEventSource(URL_);
      const seen = record(source);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual(['error']);
      expect(source.readyState).toBe(LynxEventSource.CLOSED);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fakeFetch).toHaveBeenCalledTimes(1);
    }
  });

  it('accepts a content type with parameters', async () => {
    nextResponse = {
      status: 200,
      contentType: 'Text/Event-Stream; charset=utf-8',
    };
    const source = new LynxEventSource(URL_);
    await flush();
    expect(source.readyState).toBe(LynxEventSource.OPEN);
    source.close();
  });

  it('closes: aborts the request, and neither dispatches nor reconnects', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    const seen = record(source);
    await vi.advanceTimersByTimeAsync(0);
    source.close();
    expect(source.readyState).toBe(LynxEventSource.CLOSED);
    expect(connections[0]!.aborted()).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toEqual(['open']);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('can be closed by an error listener, while it waits to reconnect', async () => {
    vi.useFakeTimers();
    const source = new LynxEventSource(URL_);
    source.onerror = () => source.close();
    await vi.advanceTimersByTimeAsync(0);
    connections[0]!.end();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    expect(source.readyState).toBe(LynxEventSource.CLOSED);
  });

  it('sends credentials with withCredentials', async () => {
    const source = new LynxEventSource(URL_, { withCredentials: true });
    await flush();
    expect(source.withCredentials).toBe(true);
    expect(connections[0]!.init.credentials).toBe('include');
    source.close();
  });

  it('takes its origin from the response’s URL after a redirect', async () => {
    nextResponse = {
      status: 200,
      contentType: 'text/event-stream',
      url: 'https://events.example.org:8443/stream',
    };
    const source = new LynxEventSource(URL_);
    const origins: string[] = [];
    source.onmessage = (event) => origins.push(event.origin);
    await flush();
    connections[0]!.write('data: x\n\n');
    await flush();
    expect(origins).toEqual(['https://events.example.org:8443']);
    source.close();
  });

  it('gives events itself as target, to on<type> handlers and listeners alike', async () => {
    const source = new LynxEventSource(URL_);
    const targets: unknown[] = [];
    source.onopen = (event) => targets.push(event.target);
    source.addEventListener('open', (event: any) =>
      targets.push(event.currentTarget),
    );
    await flush();
    expect(targets).toEqual([source, source]);
    source.close();
  });

  it('throws a SyntaxError for a URL it can’t parse', () => {
    expect(() => new LynxEventSource('/relative')).toThrow(
      expect.objectContaining({ name: 'SyntaxError' }),
    );
  });

  it('has the standard ready-state constants', () => {
    expect([
      LynxEventSource.CONNECTING,
      LynxEventSource.OPEN,
      LynxEventSource.CLOSED,
    ]).toEqual([0, 1, 2]);
  });
});
