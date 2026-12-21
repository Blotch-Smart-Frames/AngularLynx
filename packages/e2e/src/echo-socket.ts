import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * The GUID RFC 6455 adds to a client's `Sec-WebSocket-Key` for the accept
 * header.
 */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const TEXT = 0x1;
const BINARY = 0x2;
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

/**
 * A text message that asks the server to close the socket itself, with a
 * code and a reason: `close:4001:bye`.
 */
const CLOSE_COMMAND = /^close:(\d{4}):(.*)$/s;

/**
 * The bytes the last `?tally` socket had received when its client closed
 * it, once it has, or once its connection ended without a close frame,
 * which says so: see acceptEchoSocket().
 */
let lastTally: Promise<string> | undefined;

/**
 * How the client answered the last close the server started: `answered
 * <code>` once its close frame came, or `no close frame` once the
 * connection ended without one. See acceptEchoSocket().
 */
let lastAnswer: Promise<string> | undefined;

/** One frame, as the server writes it: unmasked, and whole. */
export const encodeFrame = (opcode: number, payload: Buffer): Buffer => {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 0x10000) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
};

/** A frame read from the start of `buffer`, or undefined until it's whole. */
export const decodeFrame = (
  buffer: Buffer,
):
  | { fin: boolean; opcode: number; payload: Buffer; size: number }
  | undefined => {
  if (buffer.length < 2) return undefined;
  const first = buffer[0]!;
  const second = buffer[1]!;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return undefined;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const masked = (second & 0x80) !== 0;
  const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return undefined;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask) {
    for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
  }
  return {
    fin: (first & 0x80) !== 0,
    opcode: first & 0x0f,
    payload,
    size: offset + length,
  };
};

/**
 * The close frame's payload: the code, then the reason in UTF-8.
 */
const closePayload = (code: number, reason: string): Buffer => {
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
  payload.writeUInt16BE(code, 0);
  payload.write(reason, 2);
  return payload;
};

/**
 * Answers a WebSocket upgrade with an echo server, for the native E2E
 * flow's socket (fixtures/websocket.ts, native/websocket.yaml): each message
 * comes back as it was sent, text or binary, at any size, `close:<code>:<reason>`
 * makes the server start the closing handshake itself, and a close the
 * client starts is answered with its own code, as RFC 6455 has it.
 * Hand-written on Node's own modules, as the native jobs run the harness
 * from a checkout without `npm ci`.
 *
 * The URL's query asks for a server that misbehaves, or counts:
 *
 * - `?redirect` answers the handshake with a 302 to the plain path, which
 *   a client must not follow.
 * - `?protocol=none` chooses no subprotocol, even when the client asks for
 *   some, which a client must fail.
 * - `?tally` echoes nothing and counts the bytes of the messages that come
 *   before the client's close, which it answers with its code and
 *   `received <bytes>`. A later socket's `tally` text message is answered
 *   with the same `received <bytes>`, once that close has come, which a
 *   client's own report can't stand in for. A tally socket whose connection
 *   ends without a close frame has the answer say so at once, as
 *   `received <bytes>, no close frame`, rather than leave the asking socket
 *   waiting until the flow gives up (issue #1235).
 *
 * A socket's `cookie` text message is answered with `cookie <header>`, the
 * `Cookie` header its handshake carried, or `cookie (none)` (issue #1541).
 *
 * A socket's `answer` text message is answered with how the client
 * answered the last `close:<code>:<reason>`: `server close answered
 * <code>` once the client's close frame has come, or `server close no
 * close frame`. The client's close event says what it received, not
 * whether its own frame reached the server, which only the server sees.
 *
 * @param request - The upgrade request.
 * @param socket - Its connection.
 */
export const acceptEchoSocket = (
  request: IncomingMessage,
  socket: Duplex,
): void => {
  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const query = new URL(request.url ?? '/', 'http://localhost').searchParams;
  if (query.has('redirect')) {
    const target = new URL(request.url ?? '/', 'http://localhost').pathname;
    socket.end(
      `HTTP/1.1 302 Found\r\nLocation: ${target}\r\nContent-Length: 0\r\n\r\n`,
    );
    return;
  }
  const tally = query.has('tally');
  let received = 0;
  let tallied: ((tally: string) => void) | undefined;
  if (tally) {
    lastTally = new Promise((resolve) => {
      tallied = resolve;
    });
  }
  const accept = createHash('sha1')
    .update(key + GUID)
    .digest('base64');
  const offered = String(request.headers['sec-websocket-protocol'] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      // The first subprotocol asked for, as a server that speaks them all.
      ...(offered.length > 0 && query.get('protocol') !== 'none'
        ? [`Sec-WebSocket-Protocol: ${offered[0]}`]
        : []),
      '',
      '',
    ].join('\r\n'),
  );
  let buffered = Buffer.alloc(0);
  let message: { opcode: number; parts: Buffer[] } | undefined;
  let closing = false;
  let answered: ((answer: string) => void) | undefined;
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      const frame = decodeFrame(buffered);
      if (!frame) return;
      buffered = buffered.subarray(frame.size);
      if (frame.opcode === CLOSE) {
        // The client's close, answered with its code, or the answer to
        // the server's own.
        answered?.(
          `answered ${frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 'without a code'}`,
        );
        tallied?.(String(received));
        if (!closing) {
          socket.write(
            encodeFrame(
              CLOSE,
              tally && frame.payload.length >= 2
                ? closePayload(
                    frame.payload.readUInt16BE(0),
                    `received ${received}`,
                  )
                : frame.payload,
            ),
          );
        }
        socket.end();
        return;
      }
      if (frame.opcode === PING) {
        socket.write(encodeFrame(PONG, frame.payload));
        continue;
      }
      if (frame.opcode === PONG) continue;
      // A message's first frame has its opcode, the rest continue it.
      message ??= { opcode: frame.opcode, parts: [] };
      message.parts.push(frame.payload);
      if (!frame.fin) continue;
      const data = Buffer.concat(message.parts);
      const { opcode } = message;
      message = undefined;
      if (tally) {
        received += data.length;
        continue;
      }
      const command =
        opcode === TEXT ? CLOSE_COMMAND.exec(data.toString()) : null;
      if (opcode === TEXT && data.toString() === 'tally') {
        // Once the tally socket's close has come, however long it takes.
        void (lastTally ?? Promise.resolve(undefined)).then((tally) =>
          socket.write(
            encodeFrame(TEXT, Buffer.from(`received ${tally ?? 'nothing'}`)),
          ),
        );
        continue;
      }
      if (opcode === TEXT && data.toString() === 'cookie') {
        socket.write(
          encodeFrame(
            TEXT,
            Buffer.from(`cookie ${request.headers.cookie ?? '(none)'}`),
          ),
        );
        continue;
      }
      if (opcode === TEXT && data.toString() === 'answer') {
        void (lastAnswer ?? Promise.resolve('never sent')).then((answer) =>
          socket.write(
            encodeFrame(TEXT, Buffer.from(`server close ${answer}`)),
          ),
        );
        continue;
      }
      if (command) {
        closing = true;
        lastAnswer = new Promise((resolve) => {
          answered = resolve;
        });
        socket.write(
          encodeFrame(CLOSE, closePayload(Number(command[1]), command[2]!)),
        );
        continue;
      }
      socket.write(encodeFrame(opcode === TEXT ? TEXT : BINARY, data));
    }
  });
  socket.on('error', () => {
    // A client that went away, as an app sent to the background can.
  });
  /**
   * A connection that ended without the client's close frame, for a tally
   * socket or a server's close: the first answer wins, so after a close
   * frame this changes nothing.
   */
  const ended = () => {
    tallied?.(`${received}, no close frame`);
    answered?.('no close frame');
  };
  // Node's HTTP server keeps an upgraded connection half open, so a client
  // that hangs up is an `end` until the server ends its side too.
  socket.on('end', ended);
  socket.on('close', ended);
};
