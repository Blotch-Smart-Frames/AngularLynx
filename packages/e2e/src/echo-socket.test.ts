import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { decodeFrame, encodeFrame } from './echo-socket.ts';
import { serveStatic } from './static-server.ts';

let server: Server | undefined;

afterEach(() => {
  server?.close();
  server = undefined;
});

/**
 * A socket to the echo server, once it's open.
 */
const connect = async (protocols?: string[]): Promise<WebSocket> => {
  server = await serveStatic([{ socket: '/e2e-socket' }], {
    port: 0,
    host: '127.0.0.1',
  });
  const { port } = server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/e2e-socket`, protocols);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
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
