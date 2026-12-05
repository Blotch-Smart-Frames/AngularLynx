import { isMainThread, relayedModule } from '../background-call';
import {
  AT_TARGET,
  GlobalEventTarget,
  setEventProperty,
} from '../global-events/event-target';
import { base64ToBytes, bytesToBase64 } from './base64';
import { LynxBlob } from './blob';
import { isHeldBlob } from './blob-urls';
import { createDOMException } from './dom-exception';

/**
 * `WebSocket` for Lynx's main thread, which has none on either thread in a
 * release app: Lynx passes `WebSocket` to the background bundle as an
 * explicit `undefined`, and its only socket is Lynx DevTool's, which a
 * release app doesn't register (issue #1106).
 *
 * The sockets are the shells' `AngularLynxWebSocket` module's
 * (`WebSocketModule.swift`, `WebSocketModule.kt`): `URLSessionWebSocketTask`
 * on iOS and OkHttp on Android. The main thread calls the module directly,
 * as `lynx.module(name).invoke(...)`, since the shells turn on Lynx's
 * main-thread modules, so a send doesn't wait for the background thread.
 * What the socket does on its own (it opens, a message arrives, it closes
 * or fails) comes back as one global event, `angularLynxWebSocket`, with a
 * `type` and the socket's `id`, which reaches the main thread through the
 * background thread's `GlobalEventEmitter`, relayed (background-call.ts).
 * One listener serves every socket, and it's let go of once the last socket
 * has closed.
 *
 * Bytes cross the bridge as base64, which has no binary type (see words.ts),
 * both ways: the module decodes them with the platform's own decoder, and a
 * message's base64 travels through the relay as a string.
 *
 * It follows the WHATWG WebSockets standard: the four ready states,
 * `binaryType` (`'blob'`, the default, or `'arraybuffer'`), `send()` of a
 * string, an `ArrayBuffer`, a view or a `Blob`, `close()` with its checks
 * on the code and the reason, `bufferedAmount`, the negotiated `protocol`
 * and `extensions`, and `open`, `message`, `error` and `close` events, as
 * `on<type>` handlers and listeners. Where it can't, it says so:
 *
 * - `close()` without a code sends 1000, where a browser sends a close
 *   frame without one (which a server echoes as 1005): OkHttp can't send a
 *   close frame without a code.
 * - A send that would queue more than 16 MiB closes the socket without the
 *   closing handshake, with an `error` and then a `close` event with code
 *   1006, as the standard says of a socket whose buffer is full. It's
 *   OkHttp's limit, which the iOS module applies too.
 * - `bufferedAmount` is the module's queue, the bytes sent and not yet
 *   written to the network, as the task first found it, and what the task
 *   has sent since: it falls between tasks as they're written, as a
 *   browser's does, and never within one. After the socket has closed it
 *   counts only what was sent since.
 * - There's no `MessageEvent` or `CloseEvent` global: the events are the
 *   runtime's own, with those classes' fields.
 *
 * A host without the module (Lynx Explorer, an app embedding Lynx itself)
 * has nothing to open a socket with: the constructor throws a
 * `NotSupportedError` there, rather than return a socket that never opens.
 */

/** The shells' module: see the description. */
export const WEBSOCKET_MODULE = 'AngularLynxWebSocket';

/** The global event the module sends for each socket's events. */
export const WEBSOCKET_EVENT = 'angularLynxWebSocket';

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** The close code of a socket that closed without the closing handshake. */
const ABNORMAL_CLOSURE = 1006;

/** The close code of a socket whose server broke the protocol. */
const PROTOCOL_ERROR = 1002;

/** The longest close reason, in UTF-8 bytes: a control frame's 125, less the code. */
const MAX_REASON_BYTES = 123;

/**
 * A subprotocol's name: a token, as RFC 6455 has `Sec-WebSocket-Protocol`
 * take (RFC 7230's `tchar`).
 */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** A module as main-thread code sees it (`lynx.module(name)`). */
type MainThreadModule = { invoke(method: string, ...args: unknown[]): unknown };

/** What the module sends for a socket, as the `angularLynxWebSocket` event. */
type NativeEvent = {
  readonly type?: string;
  readonly id?: number;
  readonly protocol?: string;
  readonly extensions?: string;
  readonly data?: string;
  readonly binary?: boolean;
  readonly code?: number;
  readonly reason?: string;
  readonly wasClean?: boolean;
  readonly message?: string;
};

type Emitter = {
  addListener(name: string, listener: (event: NativeEvent) => void): unknown;
  removeListener(name: string, listener: (event: NativeEvent) => void): unknown;
};

type Listener =
  | ((event: any) => unknown)
  | { handleEvent(event: any): unknown };

/**
 * An event a WebSocket dispatches: `open`, and `error`, which carries
 * nothing more.
 */
class SocketEvent {
  readonly bubbles = false;
  readonly cancelable = false;
  readonly composed = false;
  readonly isTrusted = true;
  readonly timeStamp = Date.now();
  defaultPrevented = false;
  /** `NONE` outside a dispatch. */
  eventPhase = 0;
  target: unknown = undefined;
  currentTarget: unknown = undefined;

  constructor(readonly type: string) {}

  preventDefault(): void {}
  stopPropagation(): void {}
  stopImmediatePropagation(): void {}
  composedPath(): unknown[] {
    return this.target ? [this.target] : [];
  }
}

/**
 * A message, as `MessageEvent` has it.
 */
class SocketMessageEvent extends SocketEvent {
  readonly lastEventId = '';
  readonly ports: readonly unknown[] = [];
  readonly source = null;

  constructor(
    readonly data: string | ArrayBuffer | LynxBlob,
    readonly origin: string,
  ) {
    super('message');
  }
}

/**
 * The socket's end, as `CloseEvent` has it.
 */
class SocketCloseEvent extends SocketEvent {
  constructor(
    readonly wasClean: boolean,
    readonly code: number,
    readonly reason: string,
  ) {
    super('close');
  }
}

/**
 * How many bytes `text` takes in UTF-8, with a lone surrogate counted as the
 * U+FFFD it's sent as.
 */
export const utf8Length = (text: string): number => {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length &&
      (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    ) {
      // A pair is one code point, of 4 bytes.
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
};

/**
 * The bytes of what `send()` takes besides a string, or null for a string.
 */
const bytesOf = (data: unknown): Uint8Array | null => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (isHeldBlob(data)) return data.bytesSync();
  return null;
};

/** The sockets open on this thread, by the id the module knows them by. */
const sockets = new Map<number, (event: NativeEvent) => void>();
let nextSocketId = 1;

/** The module, once a socket has found it. */
let foundModule: MainThreadModule | undefined;

/**
 * The listener that hands each event to its socket, while any socket is
 * open, and the promise of it being added.
 */
let listening: Promise<unknown> | undefined;

/**
 * The main thread's task, as far as bufferedAmount needs to tell them apart
 * (see LynxWebSocket's #queuedThisTask): it moves on with a timer the first
 * read in a task sets, and with each event from the module, which is a task
 * of its own.
 */
let task = 0;
/** Whether a timer will move `task` on once this task ends. */
let taskEnding = false;

const endTask = (): void => {
  task++;
  taskEnding = false;
};

const thisTask = (): number => {
  if (!taskEnding) {
    taskEnding = true;
    setTimeout(endTask, 0);
  }
  return task;
};

const dispatchNative = (event: NativeEvent): void => {
  // The timer, if one waits, still ends this task: it runs after it.
  task++;
  if (typeof event?.id === 'number') sockets.get(event.id)?.(event);
};

const globalEventEmitter = (): Emitter | undefined =>
  isMainThread()
    ? (relayedModule('js', 'GlobalEventEmitter') as Emitter)
    : lynx.getJSModule?.<Emitter>('GlobalEventEmitter');

/**
 * Adds the one listener, if no socket has: it resolves once the background
 * thread holds it, so no event of a socket opened after it is missed.
 */
const listen = (): Promise<unknown> => {
  listening ??= Promise.resolve().then(() => {
    const emitter = globalEventEmitter();
    if (!emitter) throw new Error('No GlobalEventEmitter');
    return emitter.addListener(WEBSOCKET_EVENT, dispatchNative);
  });
  return listening;
};

/**
 * Lets go of the listener once the last socket has closed.
 */
const forget = (id: number): void => {
  sockets.delete(id);
  if (sockets.size > 0 || !listening) return;
  listening = undefined;
  void Promise.resolve()
    .then(() =>
      globalEventEmitter()?.removeListener(WEBSOCKET_EVENT, dispatchNative),
    )
    .catch(() => {
      // The background thread is gone, and its listener with it.
    });
};

/**
 * The shells' module, or undefined where the host has none: no main-thread
 * modules, no `AngularLynxWebSocket`, or one that doesn't answer
 * `bufferedAmount` with a number.
 */
const findModule = (): MainThreadModule | undefined => {
  if (foundModule) return foundModule;
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return undefined;
  try {
    const found = (lynxGlobal.module as (name: string) => unknown)(
      WEBSOCKET_MODULE,
    ) as Partial<MainThreadModule> | undefined;
    if (
      typeof found?.invoke === 'function' &&
      typeof found.invoke('bufferedAmount', 0) === 'number'
    ) {
      foundModule = found as MainThreadModule;
    }
  } catch {
    // A host that throws for a module it doesn't have.
  }
  return foundModule;
};

/**
 * Lets a test start again, as a new app does.
 */
export const resetWebSocketsForTesting = (): void => {
  sockets.clear();
  nextSocketId = 1;
  foundModule = undefined;
  listening = undefined;
  // A fake timer that never ran leaves no task ending.
  endTask();
};

/**
 * Parses the URL as the constructor does, or throws its SyntaxError.
 */
const parseUrl = (url: string | URL): URL => {
  const fail = (why: string): never => {
    throw createDOMException(
      `Failed to construct 'WebSocket': ${why}`,
      'SyntaxError',
    );
  };
  let parsed: URL | undefined;
  try {
    parsed = new URL(String(url));
  } catch {
    fail(
      `The URL '${String(url)}' is invalid. Lynx has no page URL to resolve a relative URL against, so this needs an absolute URL.`,
    );
  }
  const target = parsed as URL;
  // As the standard has it: an http(s) URL means the ws(s) one.
  if (target.protocol === 'http:') target.protocol = 'ws:';
  else if (target.protocol === 'https:') target.protocol = 'wss:';
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') {
    fail(
      `The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '${target.protocol.slice(0, -1)}' is not allowed.`,
    );
  }
  if (target.hash !== '' || String(url).endsWith('#')) {
    fail(
      `The URL contains a fragment identifier ('${target.hash}'). Fragment identifiers are not allowed in WebSocket URLs.`,
    );
  }
  return target;
};

/**
 * The subprotocols, checked as the constructor checks them.
 */
const parseProtocols = (protocols: string | string[] | undefined): string[] => {
  const list =
    protocols === undefined
      ? []
      : typeof protocols === 'string'
        ? [protocols]
        : [...protocols].map(String);
  const seen = new Set<string>();
  for (const protocol of list) {
    if (!TOKEN.test(protocol)) {
      throw createDOMException(
        `Failed to construct 'WebSocket': The subprotocol '${protocol}' is invalid.`,
        'SyntaxError',
      );
    }
    if (seen.has(protocol)) {
      throw createDOMException(
        `Failed to construct 'WebSocket': The subprotocol '${protocol}' is duplicated.`,
        'SyntaxError',
      );
    }
    seen.add(protocol);
  }
  return list;
};

export class LynxWebSocket {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;

  readonly url: string;
  onopen: ((event: SocketEvent) => unknown) | null = null;
  onmessage: ((event: SocketMessageEvent) => unknown) | null = null;
  onerror: ((event: SocketEvent) => unknown) | null = null;
  onclose: ((event: SocketCloseEvent) => unknown) | null = null;

  readonly #target = new GlobalEventTarget(this);
  readonly #module: MainThreadModule;
  readonly #id: number;
  readonly #origin: string;
  /** The subprotocols asked for, one of which the server must choose. */
  readonly #protocols: readonly string[];
  #readyState = CONNECTING;
  #protocol = '';
  #extensions = '';
  #binaryType: 'blob' | 'arraybuffer' = 'blob';
  /** Whether the module has been asked to connect. */
  #connecting = false;
  /** The bytes of the sends made once the socket was closing or closed. */
  #unsent = 0;
  /** The task #queued was read in (see #queuedThisTask), or -1. */
  #queuedTask = -1;
  /**
   * The module's queue as #queuedTask first read it, and the bytes sent
   * since.
   */
  #queued = 0;

  constructor(url: string | URL, protocols?: string | string[]) {
    const target = parseUrl(url);
    const list = parseProtocols(protocols);
    const found = findModule();
    if (!found) {
      throw createDOMException(
        "Failed to construct 'WebSocket': this host has no WebSocket on Lynx's main thread. Apps built with `ng build --platform` (or served with `ng serve --platform`) have one, the shell's AngularLynxWebSocket module; Lynx Explorer and other hosts do not.",
        'NotSupportedError',
      );
    }
    this.url = target.href;
    // `ws:` and `wss:` aren't special schemes, so URL has no origin for them.
    this.#origin = `${target.protocol}//${target.host}`;
    this.#module = found;
    this.#protocols = list;
    this.#id = nextSocketId++;
    sockets.set(this.#id, (event) => this.#onNative(event));
    // From a task, as a browser connects: the constructor returns first, and
    // the module's events wait for the listener that hands them over.
    // A listener that can't be added, or a module that throws on connect,
    // fails the socket, as a connection that can't be made does.
    listen()
      .then(() => {
        if (this.#readyState !== CONNECTING) return;
        this.#connecting = true;
        this.#module.invoke('connect', this.#id, this.url, list);
      })
      .catch(() => this.#fail());
  }

  get readyState(): number {
    return this.#readyState;
  }

  get protocol(): string {
    return this.#protocol;
  }

  get extensions(): string {
    return this.#extensions;
  }

  get binaryType(): 'blob' | 'arraybuffer' {
    return this.#binaryType;
  }

  set binaryType(value: 'blob' | 'arraybuffer') {
    // An enum attribute ignores a value it doesn't have, as Web IDL says.
    if (value === 'blob' || value === 'arraybuffer') this.#binaryType = value;
  }

  /**
   * The bytes sent and not yet written to the network: the module's queue
   * (see #queuedThisTask), and once the socket is closing or closed, what
   * was sent since.
   */
  get bufferedAmount(): number {
    if (this.#readyState === CLOSED || !this.#connecting) return this.#unsent;
    return this.#queuedThisTask() + this.#unsent;
  }

  /**
   * The module's queue as this task first found it, and what the task has
   * sent since. The standard's `bufferedAmount` is the bytes sent and not
   * yet written "as of the last time the event loop reached step 1": the
   * start of the task, plus its own sends. The module's count falls as its
   * own thread writes (OkHttp's queueSize(), the iOS module's count of
   * sends not yet complete), which can be before the line after send()
   * runs: a script that sent 1.5 MB read 0 on the Android emulator, and
   * thought nothing waited (issue #1211). So it's read once a task, before
   * the task's first send, and each send adds its bytes.
   */
  #queuedThisTask(): number {
    const now = thisTask();
    if (this.#queuedTask !== now) {
      this.#queuedTask = now;
      const queued = Number(this.#module.invoke('bufferedAmount', this.#id));
      this.#queued = Number.isFinite(queued) ? queued : 0;
    }
    return this.#queued;
  }

  addEventListener(
    type: string,
    listener: Listener | null,
    options?: boolean | { once?: boolean; signal?: AbortSignal },
  ): void {
    this.#target.addEventListener(type, listener, options as never);
  }

  removeEventListener(
    type: string,
    listener: Listener | null,
    options?: boolean,
  ): void {
    this.#target.removeEventListener(type, listener, options);
  }

  dispatchEvent(event: { type: string }): boolean {
    // As LynxEventSource's: `on<type>` runs first, at the target.
    const currentTarget = Object.getOwnPropertyDescriptor(
      event,
      'currentTarget',
    );
    const phase = Object.getOwnPropertyDescriptor(event, 'eventPhase');
    setEventProperty(event, 'target', this);
    setEventProperty(event, 'currentTarget', this);
    setEventProperty(event, 'eventPhase', AT_TARGET);
    try {
      const handler = (this as any)[`on${event.type}`];
      if (typeof handler === 'function') {
        try {
          handler.call(this, event);
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    } finally {
      if (currentTarget) {
        Object.defineProperty(event, 'currentTarget', currentTarget);
      } else {
        delete (event as { currentTarget?: unknown }).currentTarget;
      }
      if (phase) {
        Object.defineProperty(event, 'eventPhase', phase);
      } else {
        delete (event as { eventPhase?: unknown }).eventPhase;
      }
    }
    return this.#target.dispatchEvent(event);
  }

  /**
   * Sends a message: text as a string, binary as an `ArrayBuffer`, a view
   * of one or a `Blob`. Before the socket opens it throws an
   * `InvalidStateError`; once it's closing or closed the message is dropped,
   * and counted in `bufferedAmount`, as the standard says.
   */
  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.#readyState === CONNECTING) {
      throw createDOMException(
        "Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.",
        'InvalidStateError',
      );
    }
    const bytes = bytesOf(data);
    const text = bytes ? '' : String(data);
    const size = bytes ? bytes.byteLength : utf8Length(text);
    if (this.#readyState !== OPEN) {
      this.#unsent += size;
      return;
    }
    // Read before the module has it (see #queuedThisTask).
    this.#queuedThisTask();
    this.#queued += size;
    if (bytes) {
      this.#module.invoke('sendBinary', this.#id, bytesToBase64(bytes));
    } else {
      this.#module.invoke('sendText', this.#id, text);
    }
  }

  /**
   * Starts the closing handshake, with `code` (1000, or 3000 to 4999) and
   * `reason` (at most 123 bytes of UTF-8). Before the socket opens, it
   * gives up on the connection: an `error` and a `close` with code 1006.
   */
  close(code?: number, reason?: string): void {
    if (
      code !== undefined &&
      code !== 1000 &&
      !(code >= 3000 && code <= 4999)
    ) {
      throw createDOMException(
        `Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. ${code} is neither.`,
        'InvalidAccessError',
      );
    }
    const why = reason === undefined ? '' : String(reason);
    if (utf8Length(why) > MAX_REASON_BYTES) {
      throw createDOMException(
        "Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.",
        'SyntaxError',
      );
    }
    if (this.#readyState === CLOSING || this.#readyState === CLOSED) return;
    const connecting = this.#readyState === CONNECTING;
    this.#readyState = CLOSING;
    if (connecting && !this.#connecting) {
      // The module was never asked: give up here, in a task.
      setTimeout(() => this.#fail(), 0);
      return;
    }
    // Before it opens, the module gives up on the connection and reports
    // it as a failure.
    this.#module.invoke('close', this.#id, Math.trunc(code ?? 1000), why);
  }

  #onNative(event: NativeEvent): void {
    switch (event.type) {
      case 'open': {
        if (this.#readyState !== CONNECTING) return;
        const protocol = String(event.protocol ?? '');
        if (!this.#negotiated(protocol)) {
          // OkHttp doesn't check the server's choice, so the runtime does,
          // for both platforms: close the socket the module opened, and
          // report the connection as failed.
          this.#readyState = CLOSING;
          this.#module.invoke('close', this.#id, PROTOCOL_ERROR, '');
          this.#fail();
          return;
        }
        this.#readyState = OPEN;
        this.#protocol = protocol;
        this.#extensions = String(event.extensions ?? '');
        this.dispatchEvent(new SocketEvent('open'));
        return;
      }
      case 'message':
        if (this.#readyState !== OPEN) return;
        this.dispatchEvent(
          new SocketMessageEvent(this.#messageData(event), this.#origin),
        );
        return;
      case 'error':
        this.dispatchEvent(new SocketEvent('error'));
        return;
      case 'close':
        this.#closed(
          !!event.wasClean,
          Number(event.code ?? ABNORMAL_CLOSURE),
          String(event.reason ?? ''),
        );
        return;
      default:
      // An event a newer shell sends, which this runtime doesn't know.
    }
  }

  /**
   * Whether the server's subprotocol is one the socket asked for, or none
   * when it asked for none: the standard fails the connection otherwise.
   */
  #negotiated(protocol: string): boolean {
    return protocol === ''
      ? this.#protocols.length === 0
      : this.#protocols.includes(protocol);
  }

  #messageData(event: NativeEvent): string | ArrayBuffer | LynxBlob {
    const data = String(event.data ?? '');
    if (!event.binary) return data;
    const bytes = base64ToBytes(data);
    return this.#binaryType === 'arraybuffer'
      ? bytes.buffer
      : new LynxBlob([bytes]);
  }

  /**
   * Fails the connection: an `error`, then a `close` with code 1006. A
   * close() that gave up before the listener failed fails it only once.
   */
  #fail(): void {
    if (this.#readyState === CLOSED) return;
    this.dispatchEvent(new SocketEvent('error'));
    this.#closed(false, ABNORMAL_CLOSURE, '');
  }

  /**
   * Called once: a socket that has closed is let go of, so it hears from the
   * module no more.
   */
  #closed(wasClean: boolean, code: number, reason: string): void {
    this.#readyState = CLOSED;
    forget(this.#id);
    this.dispatchEvent(new SocketCloseEvent(wasClean, code, reason));
  }
}
