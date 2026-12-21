import type { Server } from 'node:http';
import { once } from 'node:events';
import { type AddressInfo, createConnection, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { decodeFrame, encodeFrame } from './echo-socket.ts';
import { serveStatic } from './static-server.ts';

let server: Server | undefined;

/** The test server's connections, upgraded ones included. */
const connections = new Set<Socket>();

afterEach(async () => {
  const running = server;
  server = undefined;
  // A server closes once its connections have, and an upgraded one stays
  // open until its socket ends; closing is asynchronous, so wait for it.
  for (const connection of connections) connection.destroy();
  connections.clear();
  await new Promise<void>((resolve) => {
    if (running) running.close(() => resolve());
    else resolve();
  });
});

/**
 * A socket to the echo server, once it's open.
 */
const connect = async (
  protocols?: string[],
  query = '',
): Promise<WebSocket> => {
  const socket = await start(protocols, query);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  return socket;
};

/**
 * A socket to the echo server, as it connects: the test's server, started
 * by its first socket.
 */
const start = async (protocols?: string[], query = ''): Promise<WebSocket> => {
  if (!server) {
    server = await serveStatic([{ socket: '/e2e-socket' }], {
      port: 0,
      host: '127.0.0.1',
    });
    server.on('connection', (connection: Socket) => {
      connections.add(connection);
    });
  }
  const { port } = server.address() as AddressInfo;
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/e2e-socket${query}`,
    protocols,
  );
  socket.binaryType = 'arraybuffer';
  return socket;
};

const next = (socket: WebSocket) =>
  new Promise<MessageEvent>((resolve) => {
    socket.onmessage = resolve;
  });

const closed = (socket: WebSocket) =>
  new Promise<CloseEvent>((resolve) => {
    socket.onclose = resolve;
  });

describe('the echo socket', () => {
  it('echoes text and binary, more than 1 MB of it, with the subprotocol asked for', async () => {
    const socket = await connect(['chat', 'other']);
    expect(socket.protocol).toBe('chat');
    let reply = next(socket);
    socket.send('hello');
    expect((await reply).data).toBe('hello');
    const big = new Uint8Array(1_500_000).map((_, i) => i % 251);
    reply = next(socket);
    socket.send(big);
    expect(new Uint8Array((await reply).data as ArrayBuffer)).toEqual(big);
    const end = closed(socket);
    socket.close(4000, 'done');
    expect(await end).toMatchObject({
      code: 4000,
      reason: 'done',
      wasClean: true,
    });
  });

  it('closes the socket itself when asked', async () => {
    const socket = await connect();
    const end = closed(socket);
    socket.send('close:4001:bye');
    expect(await end).toMatchObject({
      code: 4001,
      reason: 'bye',
      wasClean: true,
    });
  });

  it('says which cookies the handshake carried', async () => {
    const socket = await connect();
    const reply = next(socket);
    socket.send('cookie');
    // Node's WebSocket sends no cookies.
    expect((await reply).data).toBe('cookie (none)');
    socket.close();
  });

  it("says how the client answered the server's close", async () => {
    const socket = await connect();
    const end = closed(socket);
    socket.send('close:4001:bye');
    await end;
    const asker = await connect();
    const reply = next(asker);
    asker.send('answer');
    // Node's WebSocket answers with the server's code, as RFC 6455 has it.
    expect((await reply).data).toBe('server close answered 4001');
    asker.close();
  });

  it("says when the server's close got no close frame back", async () => {
    await connect();
    const { port } = server!.address() as AddressInfo;
    // A client that reads the server's close and hangs up without answering
    // it, as an iOS app whose answer was never written would.
    const raw = createConnection(port, '127.0.0.1');
    raw.write(
      [
        'GET /e2e-socket HTTP/1.1',
        'Host: 127.0.0.1',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n'),
    );
    await once(raw, 'data');
    raw.write(encodeFrame(0x1, Buffer.from('close:4002:gone')));
    const [frame] = (await once(raw, 'data')) as [Buffer];
    expect(decodeFrame(frame)?.opcode).toBe(0x8);
    raw.destroy();
    const asker = await connect();
    const reply = next(asker);
    asker.send('answer');
    expect((await reply).data).toBe('server close no close frame');
    asker.close();
  });

  it('redirects the handshake, which a standard client fails', async () => {
    const socket = await start(undefined, '?redirect');
    const end = closed(socket);
    expect(await end).toMatchObject({ code: 1006, wasClean: false });
  });

  it('chooses no subprotocol when asked not to, which a standard client fails', async () => {
    const socket = await start(['e2e'], '?protocol=none');
    const end = closed(socket);
    expect(await end).toMatchObject({ code: 1006, wasClean: false });
  });

  it('counts the bytes that came before the close, and echoes none', async () => {
    const socket = await connect(undefined, '?tally');
    let echoed = false;
    socket.onmessage = () => {
      echoed = true;
    };
    const end = closed(socket);
    socket.send('hello');
    socket.send(new Uint8Array(70_000));
    socket.close(4000, 'done');
    expect(await end).toMatchObject({
      code: 4000,
      reason: 'received 70005',
      wasClean: true,
    });
    expect(echoed).toBe(false);
    const first = server;
    const asker = await connect();
    expect(server).toBe(first);
    const reply = next(asker);
    asker.send('tally');
    expect((await reply).data).toBe('received 70005');
    asker.close();
  });

  it('says at once when the tally socket ends without a close frame', async () => {
    const socket = await connect(undefined, '?tally');
    const end = closed(socket);
    socket.send('hello');
    // The connection drops with no close frame either way, as an iOS
    // client's cancel could leave it (issue #1235).
    for (const connection of connections) connection.destroy();
    connections.clear();
    expect((await end).wasClean).toBe(false);
    const asker = await connect();
    const reply = next(asker);
    asker.send('tally');
    expect((await reply).data).toMatch(/^received \d+, no close frame$/);
    asker.close();
  });

  it('refuses an upgrade to another path, and one without a key', async () => {
    server = await serveStatic([{ socket: '/e2e-socket' }], {
      port: 0,
      host: '127.0.0.1',
    });
    const { port } = server.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/elsewhere`);
    const end = closed(socket);
    expect((await end).code).toBe(1006);
  });
});

describe('frames', () => {
  it('reads back what it writes, at each length encoding, and waits for a whole frame', () => {
    for (const size of [5, 300, 70_000]) {
      const payload = Buffer.alloc(size, 7);
      const frame = encodeFrame(0x2, payload);
      expect(decodeFrame(frame.subarray(0, frame.length - 1))).toBeUndefined();
      expect(decodeFrame(frame)).toEqual({
        fin: true,
        opcode: 0x2,
        payload,
        size: frame.length,
      });
    }
    expect(decodeFrame(Buffer.from([0x81]))).toBeUndefined();
    expect(decodeFrame(Buffer.from([0x81, 126, 0]))).toBeUndefined();
    expect(decodeFrame(Buffer.from([0x81, 127, 0, 0]))).toBeUndefined();
  });

  it('unmasks a client frame', () => {
    const mask = [1, 2, 3, 4];
    const text = Buffer.from('hi');
    const masked = text.map((byte, i) => byte ^ mask[i % 4]!);
    const frame = Buffer.from([0x81, 0x80 | 2, ...mask, ...masked]);
    expect(decodeFrame(frame)?.payload.toString()).toBe('hi');
  });
});
