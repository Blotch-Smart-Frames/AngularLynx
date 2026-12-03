import {
  type Injector,
  resource,
  type ResourceRef,
  type ResourceStreamItem,
  type Signal,
  signal,
  type WritableSignal,
} from '@angular/core';
import { createDOMException } from './dom-exception';
import { ɵenableWebSocket } from './enable';

/** What a message's `data` is: text, or binary as `binaryType` says. */
export type WebSocketMessageData = string | ArrayBuffer | Blob;

/**
 * The URL {@link webSocketResource} connects to: a fixed one, or a function
 * of signals that returns one, or `undefined` for no socket.
 */
export type WebSocketResourceUrl =
  | string
  | URL
  | (() => string | URL | undefined);

/** What {@link webSocketResource} takes besides its URL. */
export type WebSocketResourceOptions<T> = {
  /** The subprotocols to ask the server for, as `new WebSocket()` takes them. */
  readonly protocols?: string | string[];
  /**
   * What a binary message's data is: `'arraybuffer'`, or `'blob'`, the
   * default, as on a `WebSocket`.
   */
  readonly binaryType?: 'blob' | 'arraybuffer';
  /**
   * Turns each message's data into the resource's value, such as
   * `JSON.parse`. Without it, the value is the data itself. One that throws
   * puts the resource in its `error` state until the next message.
   */
  readonly parse?: (data: WebSocketMessageData) => T;
  /** The value before the first message arrives. */
  readonly defaultValue?: NoInfer<T>;
  /**
   * The injector whose destruction closes the socket, for a call outside
   * an injection context.
   */
  readonly injector?: Injector;
};

/**
 * A socket's latest message as a resource ({@link webSocketResource}).
 * `value()` is the latest message, `status()` is `loading` while it
 * connects, `resolved` once it's open and `error` once it failed or closed
 * without the closing handshake, and `error()` says why.
 */
export type WebSocketResourceRef<T> = ResourceRef<T> & {
  /**
   * The socket's `readyState`: `WebSocket.CONNECTING`, `OPEN`, `CLOSING` or
   * `CLOSED`, and `CLOSED` while there's no URL.
   */
  readonly readyState: Signal<number>;
  /**
   * Sends a message on the open socket: text, or binary as an
   * `ArrayBuffer`, a view or a `Blob`.
   *
   * @throws A `DOMException` named `InvalidStateError` while the socket
   *   isn't open, as `WebSocket.send()` does before it opens.
   */
  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void;
};

/**
 * Why a socket's resource is in its `error` state: it failed, or it closed
 * without the closing handshake (`code` 1006), as when the network drops or
 * the server goes away.
 */
export class WebSocketResourceError extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
  ) {
    super(
      `The WebSocket closed with code ${code}${reason ? `: ${reason}` : ''}.`,
    );
    this.name = 'WebSocketResourceError';
  }
}

/** The close code of a socket that closed without the closing handshake. */
const ABNORMAL_CLOSURE = 1006;
const CLOSED = 3;

/**
 * Opens a `WebSocket` as a resource: its latest message is the value, and
 * `send()` sends on it. It's the signal-based way to use a socket in an
 * Angular app, as `httpResource()` is for a request, built on Angular's
 * `resource({ stream })`.
 *
 * The URL is reactive: a function that reads signals connects again when
 * what it returns changes, after closing the socket it had, and returning
 * `undefined` closes it and leaves the resource `idle`. `reload()` connects
 * again to the same URL. Destroying the resource, or the injector it was
 * made in (a component's, when it's made in a field or a constructor),
 * closes the socket with 1000.
 *
 * It works wherever `WebSocket` does: on Lynx's main thread over the shells'
 * module (the build keeps the module in an app that names
 * `webSocketResource`), in the web preview and in tests.
 *
 * @usageNotes
 * ```ts
 * readonly room = signal('general');
 * readonly chat = webSocketResource<ChatMessage>(
 *   () => `wss://chat.example.com/rooms/${this.room()}`,
 *   { parse: (data) => JSON.parse(data as string) },
 * );
 *
 * post(text: string) {
 *   this.chat.send(JSON.stringify({ text }));
 * }
 * ```
 *
 * @param url - The socket's URL, or a function of signals that returns it,
 *   or `undefined` for no socket.
 * @param options - Its subprotocols, how to read a message, and the rest.
 * @returns The resource.
 */
export const webSocketResource: {
  <T = WebSocketMessageData>(
    url: WebSocketResourceUrl,
    options: WebSocketResourceOptions<T> & {
      readonly defaultValue: NoInfer<T>;
    },
  ): WebSocketResourceRef<T>;
  <T = WebSocketMessageData>(
    url: WebSocketResourceUrl,
    options?: WebSocketResourceOptions<T>,
  ): WebSocketResourceRef<T | undefined>;
} = <T>(
  url: WebSocketResourceUrl,
  options: WebSocketResourceOptions<T> = {},
): WebSocketResourceRef<T | undefined> => {
  // The module that calls this needn't name WebSocket itself.
  ɵenableWebSocket();
  const readyState = signal(CLOSED);
  let socket: WebSocket | undefined;
  const parse = options.parse ?? ((data) => data as T);
  const ref = resource<T | undefined, string | URL | undefined>({
    params: typeof url === 'function' ? url : () => url,
    defaultValue: options.defaultValue,
    injector: options.injector,
    stream: ({ params, abortSignal }) =>
      new Promise<Signal<ResourceStreamItem<T | undefined>>>(
        (resolve, reject) => {
          const value: WritableSignal<ResourceStreamItem<T | undefined>> =
            signal({ value: options.defaultValue });
          const opened = new WebSocket(params, options.protocols);
          socket = opened;
          if (options.binaryType) opened.binaryType = options.binaryType;
          const sync = () => {
            if (socket === opened) readyState.set(opened.readyState);
          };
          sync();
          let open = false;
          opened.onopen = () => {
            open = true;
            sync();
            resolve(value);
          };
          opened.onmessage = (event: MessageEvent) => {
            try {
              value.set({ value: parse(event.data as WebSocketMessageData) });
            } catch (error) {
              value.set({
                error:
                  error instanceof Error ? error : new Error(String(error)),
              });
            }
          };
          opened.onclose = (event: CloseEvent) => {
            sync();
            if (event.wasClean && event.code !== ABNORMAL_CLOSURE) {
              // A socket the server closed keeps its last value.
              if (!open) resolve(value);
              return;
            }
            const error = new WebSocketResourceError(event.code, event.reason);
            if (open) value.set({ error });
            else reject(error);
          };
          // A new URL, reload() or destroy() closes this socket, before the
          // next one, if any, is opened.
          abortSignal.addEventListener('abort', () => {
            socket = undefined;
            readyState.set(CLOSED);
            opened.close(1000);
          });
        },
      ),
  });
  return Object.assign(ref, {
    readyState: readyState.asReadonly(),
    send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
      if (!socket) {
        throw createDOMException(
          "Failed to execute 'send' on 'WebSocket': There is no socket: the resource has no URL, or is closed.",
          'InvalidStateError',
        );
      }
      socket.send(data as string);
    },
  }) as WebSocketResourceRef<T | undefined>;
};
