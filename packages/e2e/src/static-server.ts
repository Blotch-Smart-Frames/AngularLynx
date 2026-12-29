import { createReadStream, existsSync, statSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';

import { acceptEchoSocket } from './echo-socket.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  // WebAssembly.instantiateStreaming refuses any other content type.
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.m4a': 'audio/mp4',
};

/**
 * The byte range a `Range: bytes=start-end` header asks of a file of `size`
 * bytes, or undefined for none or one it can't serve (a list of ranges).
 */
export const byteRange = (
  header: string | undefined,
  size: number,
): { start: number; end: number } | undefined => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return undefined;
  if (match[1] === '') {
    // The last n bytes: none of them for `bytes=-0` or an empty file, which
    // is no range to serve.
    const length = Number(match[2]);
    if (length === 0 || size === 0) return undefined;
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start <= end ? { start, end } : undefined;
};

/**
 * Answers a request with every `Content-Type` header it arrived with, joined
 * with " + ", as `{ reply }`, and how many bytes its body had, as `bytes`,
 * which the photo fixture checks its upload by. It reads the raw headers, since Node's
 * `headers` keeps only the first of two, and Lynx's own fetch used to send
 * a second, `text/plain` one (issue #176).
 */
const echoContentTypes = (
  request: IncomingMessage,
  response: ServerResponse,
) => {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (request.method === 'OPTIONS') {
    // The web's preflight for the counter fixture's cross-origin JSON POST.
    response
      .writeHead(204, {
        ...cors,
        'Access-Control-Allow-Headers': 'Content-Type, X-Api-Key',
        'Access-Control-Allow-Methods': 'POST',
      })
      .end();
    return;
  }
  const types: string[] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i]!.toLowerCase() === 'content-type') {
      types.push(request.rawHeaders[i + 1]!);
    }
  }
  let bytes = 0;
  request.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
  });
  // Answered once the body is in, so the client sees a complete exchange.
  request.on('end', () => {
    response
      .writeHead(200, {
        ...cors,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      .end(JSON.stringify({ reply: types.join(' + ') || '(no type)', bytes }));
  });
};

/**
 * The socket page's cookie check (fixtures/websocket.ts): `?set=<value>`
 * answers with a `Set-Cookie` for `e2e=<value>`, which the app's networking
 * should store, and every request is answered with the `Cookie` header it
 * arrived with, as `{ reply }`, `(none)` without one (issue #1541).
 */
const answerCookie = (request: IncomingMessage, response: ServerResponse) => {
  const value = new URL(
    request.url ?? '/',
    'http://localhost',
  ).searchParams.get('set');
  response
    .writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(value === null
        ? {}
        : {
            'Set-Cookie': `e2e=${encodeURIComponent(value)}; Path=/; Max-Age=600`,
          }),
    })
    .end(JSON.stringify({ reply: request.headers.cookie ?? '(none)' }));
};

/**
 * Answers a request with 204 once the seconds in its `?seconds=<n>` have
 * passed. Maestro has no command that waits without looking at the screen,
 * so a flow that has to asks here with a script's `http.get()`, which holds
 * the flow until the answer comes (native/contacts.yaml).
 */
const answerLater = (request: IncomingMessage, response: ServerResponse) => {
  const seconds = new URL(
    request.url ?? '/',
    'http://localhost',
  ).searchParams.get('seconds');
  setTimeout(() => response.writeHead(204).end(), Number(seconds) * 1000);
};

/**
 * A minimal static file server for the render tests (Layer 3) and the native
 * tests (Layer 6). Routes are checked in order: `{ path, file }` serves one
 * file at exactly that URL path, `{ prefix, dir }` serves a directory, and
 * `{ echo }` answers requests to that path with their `Content-Type`
 * headers, `{ cookie }` sets a cookie and answers with the ones a request
 * sent (answerCookie), `{ pause }` answers late (answerLater), and
 * `{ socket }` takes a WebSocket at that path, which echoes its messages
 * (echo-socket.ts).
 */
export const serveStatic = (
  routes: readonly (
    | { path: string; file: string }
    | { prefix: string; dir: string }
    | { echo: string }
    | { cookie: string }
    | { pause: string }
    | { socket: string }
  )[],
  {
    port,
    host,
    onRequest,
  }: {
    port: number;
    host: string;
    /** Called with every request and its status, for the failure logs. */
    onRequest?: (line: string) => void;
  },
): Promise<Server> => {
  const resolveFile = (urlPath: string) => {
    for (const route of routes) {
      if ('file' in route) {
        if (urlPath === route.path) {
          return route.file;
        }
      } else if ('prefix' in route && urlPath.startsWith(route.prefix)) {
        const file = path.resolve(
          route.dir,
          decodeURIComponent(urlPath.slice(route.prefix.length)),
        );
        // Never serve anything outside the route's directory.
        return file.startsWith(route.dir + path.sep) ? file : undefined;
      }
    }
    return undefined;
  };

  const server = createServer((request, response) => {
    const urlPath = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (routes.some((route) => 'echo' in route && route.echo === urlPath)) {
      onRequest?.(`echo ${request.method} ${request.url}`);
      echoContentTypes(request, response);
      return;
    }
    if (routes.some((route) => 'cookie' in route && route.cookie === urlPath)) {
      onRequest?.(`cookie ${request.method} ${request.url}`);
      answerCookie(request, response);
      return;
    }
    if (routes.some((route) => 'pause' in route && route.pause === urlPath)) {
      onRequest?.(`pause ${request.method} ${request.url}`);
      answerLater(request, response);
      return;
    }
    const file = resolveFile(urlPath);
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      onRequest?.(`404 ${request.method} ${request.url}`);
      response.writeHead(404).end();
      return;
    }
    const headers = {
      'Content-Type':
        MIME_TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      // The web render tests load fixtures/http-data.json from another port
      // than the page's (see HTTP_DATA in this file).
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
    };
    // iOS's AVPlayer plays an MP4 over HTTP only from a server that serves
    // byte ranges: it asks for the first two bytes, then the rest in parts.
    const size = statSync(file).size;
    const range = byteRange(request.headers.range, size);
    if (range) {
      onRequest?.(
        `206 ${request.method} ${request.url} ${range.start}-${range.end}`,
      );
      response.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': String(range.end - range.start + 1),
      });
      createReadStream(file, range).pipe(response);
      return;
    }
    onRequest?.(`200 ${request.method} ${request.url}`);
    response.writeHead(200, { ...headers, 'Content-Length': String(size) });
    createReadStream(file).pipe(response);
  });
  server.on('upgrade', (request, socket) => {
    const urlPath = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (routes.some((route) => 'socket' in route && route.socket === urlPath)) {
      onRequest?.(`socket ${request.url}`);
      acceptEchoSocket(request, socket);
      return;
    }
    onRequest?.(`404 upgrade ${request.url}`);
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
};

/**
 * The JSON the counter fixture loads through HttpClient and httpResource, the
 * echo it posts JSON to (fixtures/counter.ts), the canvas fixture's video,
 * and where. The fixture's
 * URLs are fixed (the JSON's in fixtures/environment.e2e.ts), since Lynx has
 * no page URL to resolve a relative one against, so every layer that renders
 * the app serves them there.
 */
export const HTTP_DATA = {
  port: 3210,
  routes: [
    {
      path: '/e2e-http.json',
      file: path.join(import.meta.dirname, '../fixtures/http-data.json'),
    },
    // The canvas fixture's video, which its canvases read frames of: the
    // native players play only http(s) URLs.
    {
      path: '/e2e-video.mp4',
      file: path.join(import.meta.dirname, '../fixtures/video.mp4'),
    },
    // The photo page's track, which LynxAudioPlayer plays (fixtures/photo.ts,
    // native/play-audio.yaml): a quiet 440 Hz tone, 20 seconds of AAC.
    {
      path: '/e2e-audio.m4a',
      file: path.join(import.meta.dirname, '../fixtures/audio.m4a'),
    },
    { echo: '/e2e-echo' },
    // The socket page's cookie check (fixtures/websocket.ts).
    { cookie: '/e2e-cookie' },
    // Where a flow waits without looking at the screen (native/contacts.yaml).
    { pause: '/e2e-pause' },
    // The socket page's echo server (fixtures/websocket.ts,
    // native/websocket.yaml).
    { socket: '/e2e-socket' },
  ],
} as const;
