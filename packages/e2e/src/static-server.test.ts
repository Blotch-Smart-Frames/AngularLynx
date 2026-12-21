import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { serveStatic } from './static-server.ts';

let server: Server | undefined;

afterEach(async () => {
  const running = server;
  server = undefined;
  await new Promise<void>((resolve) => {
    if (running) running.close(() => resolve());
    else resolve();
  });
});

/**
 * The test server's URL for `path`, started with only the cookie route.
 */
const url = async (path: string): Promise<string> => {
  server = await serveStatic([{ cookie: '/e2e-cookie' }], {
    port: 0,
    host: '127.0.0.1',
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}${path}`;
};

// The socket page's cookie check (fixtures/websocket.ts, issue #1541).
describe('the cookie route', () => {
  it('sets the cookie it is asked to, and answers with the ones a request sent', async () => {
    const set = await fetch(await url('/e2e-cookie?set=123'));
    expect(set.headers.getSetCookie()).toEqual([
      'e2e=123; Path=/; Max-Age=600',
    ]);
    expect(await set.json()).toEqual({ reply: '(none)' });

    const sent = await fetch(set.url.replace('?set=123', ''), {
      headers: { Cookie: 'e2e=123' },
    });
    expect(sent.headers.getSetCookie()).toEqual([]);
    expect(await sent.json()).toEqual({ reply: 'e2e=123' });
  });
});
