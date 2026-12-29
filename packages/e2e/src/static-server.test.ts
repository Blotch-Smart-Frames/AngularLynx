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
 * The test server's URL for `path`, started with only the cookie and pause
 * routes. It calls `onRequest` with each request it logs.
 */
const url = async (
  path: string,
  onRequest?: (line: string) => void,
): Promise<string> => {
  server = await serveStatic(
    [{ cookie: '/e2e-cookie' }, { pause: '/e2e-pause' }],
    { port: 0, host: '127.0.0.1', onRequest },
  );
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

// How native/contacts.yaml waits without Maestro looking at the screen.
describe('the pause route', () => {
  it('answers only once the seconds it is asked for have passed, and logs the request', async () => {
    const log: string[] = [];
    const pause = await url('/e2e-pause?seconds=0.3', (line) => log.push(line));
    const start = performance.now();
    const response = await fetch(pause);
    // A little under 300 ms: Node's timers can fire a millisecond early.
    expect(performance.now() - start).toBeGreaterThan(290);
    expect(response.status).toBe(204);
    // The harness's request log is what shows, on a run that passed, that
    // the flow had to pause.
    expect(log).toEqual(['pause GET /e2e-pause?seconds=0.3']);
  });
});
