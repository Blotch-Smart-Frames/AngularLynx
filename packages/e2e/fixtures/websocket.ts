import { Component, effect, inject, signal, untracked } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxAppState,
  webSocketResource,
} from '@blotch/angular-lynx';
import { webSocket } from 'rxjs/webSocket';
import { environment } from '../environments/environment';

/** More than the 1 MB a URLSessionWebSocketTask takes by default. */
const BIG_BYTES = 1_500_000;

/**
 * Bytes whose echo can't pass by chance: each its index, mod a prime.
 */
const bigMessage = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(BIG_BYTES).map((_, index) => index % 251);

/**
 * Whether `bytes` are bigMessage()'s.
 */
const isBigMessage = (bytes: Uint8Array): boolean =>
  bytes.length === BIG_BYTES &&
  bytes.every((byte, index) => byte === index % 251);

/**
 * `WebSocket` on Lynx's main thread (issue #1106), over the shells'
 * `AngularLynxWebSocket` module, against the static server's echo socket
 * (environment.socketUrl, src/echo-socket.ts), which native/websocket.yaml
 * checks. Each line starts as `tap` and ends as what happened:
 *
 * - "Socket": `new WebSocket()` opens, echoes text, then 1.5 MB of binary
 *   (more than iOS's default 1 MB, both ways) as an `ArrayBuffer`, and
 *   closes with 4000, through the four ready states, read with `on<type>`
 *   handlers and listeners.
 * - "Server close": the server closes the socket itself with 4001.
 * - "Blob": a binary message is a `Blob` by default.
 * - "Rx": rxjs's `webSocket()`, which finds the global `WebSocket` itself,
 *   echoes JSON.
 * - "Resource": `webSocketResource()` has the echo as its value.
 * - "Hold" opens a socket the app keeps while the flow sends it to the home
 *   screen; "Back" says what it does once the app is back: it echoes, or it
 *   reports its close, as iOS may end a suspended app's connections.
 *
 * A page of its own, opened from the audio page's "Open socket".
 */
@Component({
  selector: 'app-websocket',
  imports: [LYNX_ELEMENTS],
  template: `
    <text flatten="false" style="margin-top: 16px;" (bindtap)="roundTrip()"
      >Socket: {{ socket() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="serverClose()"
      >Server close: {{ serverClosed() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="blob()"
      >Blob: {{ blobbed() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="rx()"
      >Rx: {{ viaRx() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="startResource()"
      >Resource: {{ resourceLine() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="hold()"
      >Hold: {{ held() }}</text
    >
    <text flatten="false" style="margin-top: 8px;">Back: {{ back() }}</text>
  `,
})
export class WebSocketRoute {
  readonly socket = signal('tap');
  readonly serverClosed = signal('tap');
  readonly blobbed = signal('tap');
  readonly viaRx = signal('tap');
  readonly held = signal('tap');
  readonly back = signal('none');
  readonly #resourceUrl = signal<string | undefined>(undefined);
  readonly echo = webSocketResource<string>(() => this.#resourceUrl());
  readonly resourceLine = signal('tap');
  #held?: WebSocket;

  constructor() {
    effect(() => {
      const status = this.echo.status();
      const value = this.echo.value();
      untracked(() => {
        if (!this.#resourceUrl()) return;
        if (status === 'resolved' && value === undefined) {
          this.echo.send('from a resource');
        }
        this.resourceLine.set(
          status === 'error'
            ? `error ${this.echo.error()?.message}`
            : `${status} ${value ?? ''}`.trim(),
        );
      });
    });
    const appState = inject(LynxAppState);
    let left = false;
    effect(() => {
      const active = appState.active();
      untracked(() => {
        if (!this.#held) return;
        if (!active) {
          left = true;
          return;
        }
        if (!left) return;
        left = false;
        const socket = this.#held;
        if (socket.readyState !== WebSocket.OPEN) {
          this.back.set(`closed ${socket.readyState}`);
          return;
        }
        socket.onmessage = (event: MessageEvent) =>
          this.back.set(`echoed ${String(event.data)}`);
        socket.send('back');
      });
    });
  }

  roundTrip(): void {
    const states: number[] = [];
    const steps: string[] = [];
    const report = () => this.socket.set(steps.join(', '));
    try {
      const socket = new WebSocket(environment.socketUrl, ['e2e']);
      socket.binaryType = 'arraybuffer';
      states.push(socket.readyState);
      socket.addEventListener('open', () => {
        states.push(socket.readyState);
        steps.push(`open ${socket.protocol}`);
        report();
        socket.send('hello');
      });
      socket.onmessage = (event: MessageEvent) => {
        if (typeof event.data === 'string') {
          steps.push(`text ${event.data}`);
          report();
          socket.send(bigMessage());
          return;
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        steps.push(
          `binary ${bytes.length} ${isBigMessage(bytes) ? 'ok' : 'wrong'}`,
        );
        report();
        socket.close(4000, 'done');
        states.push(socket.readyState);
      };
      socket.onerror = () => {
        steps.push('error');
        report();
      };
      socket.onclose = (event: CloseEvent) => {
        states.push(socket.readyState);
        steps.push(
          `closed ${event.code} ${event.reason} ${event.wasClean ? 'clean' : 'unclean'}`,
          `states ${states.join('')}`,
        );
        report();
      };
    } catch (error) {
      this.socket.set(`${(error as Error).name} ${(error as Error).message}`);
    }
  }

  serverClose(): void {
    try {
      const socket = new WebSocket(environment.socketUrl);
      socket.onopen = () => socket.send('close:4001:bye');
      socket.onclose = (event: CloseEvent) =>
        this.serverClosed.set(
          `${event.code} ${event.reason} ${event.wasClean ? 'clean' : 'unclean'}`,
        );
    } catch (error) {
      this.serverClosed.set((error as Error).name);
    }
  }

  blob(): void {
    try {
      const socket = new WebSocket(environment.socketUrl);
      socket.onopen = () => socket.send(new Uint8Array([1, 2, 3]));
      socket.onmessage = async (event: MessageEvent) => {
        const data = event.data as Blob;
        const bytes = new Uint8Array(await data.arrayBuffer());
        this.blobbed.set(
          `${data instanceof Blob ? 'Blob' : 'not a Blob'} ${bytes.join('')}`,
        );
        socket.close();
      };
    } catch (error) {
      this.blobbed.set((error as Error).name);
    }
  }

  rx(): void {
    const subject = webSocket<{ n: number }>(environment.socketUrl);
    subject.subscribe({
      next: (value) => {
        this.viaRx.set(`echoed ${value.n}`);
        subject.complete();
      },
      error: (error: unknown) =>
        this.viaRx.set(
          `error ${(error as Error).name ?? (error as Event).type}`,
        ),
    });
    subject.next({ n: 1 });
  }

  startResource(): void {
    this.#resourceUrl.set(environment.socketUrl);
  }

  hold(): void {
    try {
      const socket = new WebSocket(environment.socketUrl);
      this.#held = socket;
      socket.onopen = () => this.held.set('open');
      socket.onclose = (event: CloseEvent) =>
        this.back.set(`closed ${event.code}`);
    } catch (error) {
      this.held.set((error as Error).name);
    }
  }
}
