import { Component, effect, inject, signal, untracked } from '@angular/core';
import { LYNX_ELEMENTS, LynxAppState } from '@blotch/angular-lynx';
import { webSocket } from 'rxjs/webSocket';
import { environment } from '../environments/environment';

/** More than the 1 MB that iOS's sockets took by default, which the module lifts. */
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
 * - "Server close": the server closes the socket itself with 4001, and
 *   then says whether the app's answer reached it.
 * - "Blob": a binary message is a `Blob` by default.
 * - "Rx": rxjs's `webSocket()`, which finds the global `WebSocket` itself,
 *   echoes JSON.
 * - "Redirect": a handshake the server redirects fails, as the standard
 *   has it, rather than open on wherever it leads.
 * - "No protocol": a handshake whose server chooses none of the
 *   subprotocols asked for fails.
 * - "Queued": a close() just after 1.5 MB is sent, while the bytes still
 *   wait to be written, closes only once the server has had them all and
 *   its close frame, which a second socket asks the server: a client's own
 *   report can't say whether the frame arrived (issue #1235). The line says
 *   how far it got while it waits.
 * - "Cookie": `fetch()` stores the cookie the static server sets, then
 *   sends it back, and so does a socket's handshake, which the echo server
 *   reports, as a browser's networking keeps and sends cookies (issue
 *   #1541). Each part says "sent it", or what the server got instead.
 * - "Hold" opens a socket the app keeps while the flow sends it to the home
 *   screen; "Back" says what it does once the app is back: it echoes, or it
 *   reports a close that came while it was away, as iOS may end a suspended
 *   app's connections. A close before the app left, or a socket that wasn't
 *   open when it did, says so instead, which the flow doesn't accept.
 *
 * A page of its own, opened from the audio page's "Open socket". It covers
 * the screen, the home page's rows included, since the page doesn't scroll
 * and on the Android emulator's shorter screen the lower rows would
 * otherwise sit past its bottom edge, where a tap can't reach them.
 */
@Component({
  selector: 'app-websocket',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false" (bindtap)="roundTrip()"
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
      <text flatten="false" style="margin-top: 8px;" (bindtap)="redirect()"
        >Redirect: {{ redirected() }}</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="noProtocol()"
        >No protocol: {{ declined() }}</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="queued()"
        >Queued: {{ flushed() }}</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="cookie()"
        >Cookie: {{ cookieCheck() }}</text
      >
      <text flatten="false" style="margin-top: 8px;" (bindtap)="hold()"
        >Hold: {{ held() }}</text
      >
      <text flatten="false" style="margin-top: 8px;">Back: {{ back() }}</text>
    </view>
  `,
})
export class WebSocketRoute {
  readonly socket = signal('tap');
  readonly serverClosed = signal('tap');
  readonly blobbed = signal('tap');
  readonly viaRx = signal('tap');
  readonly redirected = signal('tap');
  readonly declined = signal('tap');
  readonly flushed = signal('tap');
  readonly cookieCheck = signal('tap');
  readonly held = signal('tap');
  readonly back = signal('none');
  #held?: WebSocket;
  /**
   * Where the held socket is in its trip to the home screen: not yet gone,
   * away (with the code of a close that came meanwhile), or back.
   */
  #trip:
    | { readonly at: 'here' }
    | { readonly at: 'away'; closed?: number }
    | { readonly at: 'back' } = { at: 'here' };

  constructor() {
    const appState = inject(LynxAppState);
    effect(() => {
      const active = appState.active();
      untracked(() => {
        const socket = this.#held;
        if (!socket) return;
        if (!active) {
          if (this.#trip.at !== 'here') return;
          if (socket.readyState !== WebSocket.OPEN) {
            this.back.set(`not open when it left: ${socket.readyState}`);
            return;
          }
          this.#trip = { at: 'away' };
          return;
        }
        if (this.#trip.at !== 'away') return;
        const { closed } = this.#trip;
        this.#trip = { at: 'back' };
        if (closed !== undefined) {
          this.back.set(`closed ${closed}`);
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
      socket.onclose = (event: CloseEvent) => {
        const closed = `${event.code} ${event.reason} ${event.wasClean ? 'clean' : 'unclean'}`;
        this.serverClosed.set(closed);
        // The app's event says what it received; whether its answer reached
        // the server, which a clean close needs, only the server can say.
        const asker = new WebSocket(environment.socketUrl);
        asker.onopen = () => asker.send('answer');
        asker.onmessage = (answer: MessageEvent) => {
          this.serverClosed.set(`${closed}, ${String(answer.data)}`);
          asker.close();
        };
      };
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

  redirect(): void {
    this.#expectFailure(`${environment.socketUrl}?redirect`, [], (result) =>
      this.redirected.set(result),
    );
  }

  noProtocol(): void {
    this.#expectFailure(
      `${environment.socketUrl}?protocol=none`,
      ['e2e'],
      (result) => this.declined.set(result),
    );
  }

  /**
   * Opens a socket the server should refuse, and reports each of its
   * events: `error, closed 1006` when it's refused as the standard has it.
   */
  #expectFailure(
    url: string,
    protocols: string[],
    report: (result: string) => void,
  ): void {
    const steps: string[] = [];
    try {
      const socket = new WebSocket(url, protocols);
      socket.onopen = () => {
        steps.push(`open ${socket.protocol}`);
        report(steps.join(', '));
      };
      socket.onerror = () => {
        steps.push('error');
        report(steps.join(', '));
      };
      socket.onclose = (event: CloseEvent) => {
        steps.push(`closed ${event.code}`);
        report(steps.join(', '));
      };
    } catch (error) {
      report((error as Error).name);
    }
  }

  queued(): void {
    try {
      const socket = new WebSocket(`${environment.socketUrl}?tally`);
      let waiting = 'no';
      socket.onopen = () => {
        socket.send(bigMessage());
        waiting = socket.bufferedAmount > 0 ? 'yes' : 'no';
        socket.close(4000, 'done');
      };
      socket.onclose = (event: CloseEvent) => {
        const closed = `waiting ${waiting}, closed ${event.code} ${event.wasClean ? 'clean' : 'unclean'}`;
        this.flushed.set(`${closed}, asking for the tally`);
        const asker = new WebSocket(environment.socketUrl);
        asker.onopen = () => asker.send('tally');
        asker.onmessage = (message: MessageEvent) => {
          this.flushed.set(`${closed}, server ${String(message.data)}`);
          asker.close();
        };
      };
    } catch (error) {
      this.flushed.set((error as Error).name);
    }
  }

  async cookie(): Promise<void> {
    // A value of this run's, so a cookie an earlier run left can't pass.
    const value = String(Date.now());
    const expected = `e2e=${value}`;
    const cookieUrl = environment.socketUrl
      .replace(/^ws/, 'http')
      .replace('/e2e-socket', '/e2e-cookie');
    try {
      await fetch(`${cookieUrl}?set=${value}`);
      const { reply } = (await (await fetch(cookieUrl)).json()) as {
        reply: string;
      };
      const viaFetch = `fetch ${reply === expected ? 'sent it' : reply}`;
      this.cookieCheck.set(viaFetch);
      const socket = new WebSocket(environment.socketUrl);
      socket.onopen = () => socket.send('cookie');
      socket.onmessage = (message: MessageEvent) => {
        const header = String(message.data).replace(/^cookie /, '');
        this.cookieCheck.set(
          `${viaFetch}, socket ${header === expected ? 'sent it' : header}`,
        );
        socket.close();
      };
      socket.onerror = () => this.cookieCheck.set(`${viaFetch}, socket error`);
    } catch (error) {
      this.cookieCheck.set(
        `${(error as Error).name} ${(error as Error).message}`,
      );
    }
  }

  hold(): void {
    try {
      const socket = new WebSocket(environment.socketUrl);
      this.#held = socket;
      socket.onopen = () => this.held.set('open');
      socket.onclose = (event: CloseEvent) => {
        switch (this.#trip.at) {
          case 'here':
            this.back.set(`closed before it left: ${event.code}`);
            return;
          case 'away':
            this.#trip.closed = event.code;
            return;
          case 'back':
            this.back.set(`closed ${event.code}`);
        }
      };
    } catch (error) {
      this.held.set((error as Error).name);
    }
  }
}
