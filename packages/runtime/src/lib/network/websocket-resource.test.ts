// @vitest-environment jsdom
import '@angular/compiler';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
  type Injector,
  provideZonelessChangeDetection,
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
import {
  webSocketResource,
  WebSocketResourceError,
} from './websocket-resource';

/**
 * A WebSocket the test drives, as the browser's or the runtime's would.
 */
class FakeSocket {
  static readonly sockets: FakeSocket[] = [];
  readyState = 0;
  binaryType: 'blob' | 'arraybuffer' = 'blob';
  readonly sent: unknown[] = [];
  closedWith: number | undefined;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose:
    | ((event: { code: number; reason: string; wasClean: boolean }) => void)
    | null = null;

  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
  ) {
    FakeSocket.sockets.push(this);
  }

  send(data: unknown): void {
    if (this.readyState !== 1) throw new Error('InvalidStateError');
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(data: unknown): void {
    this.onmessage?.({ data });
  }

  end(code: number, wasClean: boolean, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean });
  }
}

/**
 * Runs the resource's effects and the promises its stream settles: a
 * resource still loading keeps the app from being stable, so this doesn't
 * wait for that.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const latest = () => FakeSocket.sockets.at(-1)!;

beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

beforeEach(() => {
  FakeSocket.sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const create = <T>(
  ...args: Parameters<typeof webSocketResource<T>>
): ReturnType<typeof webSocketResource<T>> =>
  TestBed.runInInjectionContext(() => webSocketResource<T>(...args));

describe('webSocketResource', () => {
  it('is loading while it connects, resolved once open, and has each message as its value', async () => {
    const chat = create<{ text: string }>('wss://example.com/chat', {
      protocols: ['chat'],
      parse: (data) => JSON.parse(data as string),
    });
    await settle();
    expect(latest().url).toBe('wss://example.com/chat');
    expect(latest().protocols).toEqual(['chat']);
    expect(chat.status()).toBe('loading');
    expect(chat.readyState()).toBe(0);
    latest().open();
    await settle();
    expect(chat.status()).toBe('resolved');
    expect(chat.readyState()).toBe(1);
    expect(chat.value()).toBeUndefined();
    latest().message('{"text":"hi"}');
    expect(chat.value()).toEqual({ text: 'hi' });
    latest().message('{"text":"again"}');
    expect(chat.value()).toEqual({ text: 'again' });
  });

  it('has the data itself without parse, and the default value before the first message', async () => {
    const feed = create<string>('wss://example.com/feed', {
      defaultValue: 'none yet',
      binaryType: 'arraybuffer',
    });
    await settle();
    expect(latest().binaryType).toBe('arraybuffer');
    expect(feed.value()).toBe('none yet');
    latest().open();
    latest().message('raw');
    await settle();
    expect(feed.value()).toBe('raw');
  });

  it('sends on the open socket, and throws an InvalidStateError without one', async () => {
    const urlSignal = signal<string | undefined>(undefined);
    const chat = create(() => urlSignal());
    await settle();
    expect(chat.status()).toBe('idle');
    expect(chat.readyState()).toBe(3);
    expect(() => chat.send('nobody')).toThrow(/There is no socket/);
    urlSignal.set('wss://example.com/chat');
    await settle();
    latest().open();
    chat.send('hello');
    expect(latest().sent).toEqual(['hello']);
  });

  it('closes the socket and connects again when the URL changes, and closes it for no URL', async () => {
    const room = signal<string | undefined>('general');
    const chat = create(() =>
      room() ? `wss://example.com/rooms/${room()}` : undefined,
    );
    await settle();
    const first = latest();
    first.open();
    first.message('one');
    room.set('random');
    await settle();
    expect(first.closedWith).toBe(1000);
    const second = latest();
    expect(second.url).toBe('wss://example.com/rooms/random');
    // The closed socket's close doesn't change the new one's state.
    first.end(1000, true);
    second.open();
    await settle();
    expect(chat.readyState()).toBe(1);
    room.set(undefined);
    await settle();
    expect(second.closedWith).toBe(1000);
    expect(chat.status()).toBe('idle');
    expect(chat.readyState()).toBe(3);
  });

  it('connects again on reload()', async () => {
    const chat = create('wss://example.com/chat');
    await settle();
    latest().open();
    await settle();
    expect(chat.reload()).toBe(true);
    await settle();
    expect(FakeSocket.sockets).toHaveLength(2);
    expect(FakeSocket.sockets[0]!.closedWith).toBe(1000);
  });

  it('closes the socket when it, or its injector, is destroyed', async () => {
    const chat = create('wss://example.com/chat');
    await settle();
    latest().open();
    chat.destroy();
    expect(latest().closedWith).toBe(1000);

    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    webSocketResource('wss://example.com/other', {
      injector: injector as Injector,
    });
    await settle();
    injector.destroy();
    expect(latest().url).toBe('wss://example.com/other');
    expect(latest().closedWith).toBe(1000);
  });

  it('is an error when it fails to open', async () => {
    const chat = create('wss://example.com/chat');
    await settle();
    latest().end(1006, false);
    await settle();
    expect(chat.status()).toBe('error');
    expect(chat.error()).toBeInstanceOf(WebSocketResourceError);
    expect(chat.error()).toMatchObject({ code: 1006, reason: '' });
    expect(chat.error()?.message).toBe('The WebSocket closed with code 1006.');
  });

  it('is an error when an open socket drops, and keeps its value when the server closes it', async () => {
    const dropped = create('wss://example.com/a');
    await settle();
    latest().open();
    latest().end(1006, false, 'gone');
    await settle();
    expect(dropped.status()).toBe('error');
    expect(dropped.error()?.message).toBe(
      'The WebSocket closed with code 1006: gone.',
    );

    const closed = create('wss://example.com/b');
    await settle();
    latest().open();
    latest().message('last');
    latest().end(1000, true);
    await settle();
    expect(closed.status()).toBe('resolved');
    expect(closed.value()).toBe('last');
    expect(closed.readyState()).toBe(3);

    // One the server closes before it opens resolves with nothing.
    const refused = create('wss://example.com/c');
    await settle();
    latest().end(4000, true);
    await settle();
    expect(refused.status()).toBe('resolved');
    expect(refused.value()).toBeUndefined();
  });

  it('is an error for a message parse throws on, until the next', async () => {
    const chat = create<number>('wss://example.com/chat', {
      parse: (data) => {
        if (data === 'bad') throw new Error('not a number');
        if (data === 'worse') throw 'not even an error';
        return Number(data);
      },
    });
    await settle();
    latest().open();
    latest().message('bad');
    await settle();
    expect(chat.status()).toBe('error');
    expect(chat.error()?.message).toBe('not a number');
    latest().message('worse');
    await settle();
    expect(chat.error()?.message).toBe('not even an error');
    latest().message('7');
    await settle();
    expect(chat.status()).toBe('resolved');
    expect(chat.value()).toBe(7);
  });
});
