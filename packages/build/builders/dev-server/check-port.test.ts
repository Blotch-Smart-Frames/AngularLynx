import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CheckPort, importCheckPort, pluginCheckPort } from './check-port';

type ServerConfig = { port?: number; host?: string; strictPort?: boolean };

/**
 * Runs the plugin's `modifyRsbuildConfig` hook on `config` as Rsbuild does,
 * `times` times, and returns the config and the check it was given.
 */
const runPlugin = async (
  config: { server?: ServerConfig },
  {
    checkPort = vi.fn<CheckPort>(async (port) => port),
    times = 1,
  }: {
    checkPort?: ReturnType<typeof vi.fn<CheckPort>>;
    times?: number;
  } = {},
) => {
  const loadCheckPort = vi.fn(async () => checkPort);
  let modify: ((config: { server?: ServerConfig }) => Promise<void>) | null =
    null;
  pluginCheckPort(loadCheckPort).setup({
    modifyRsbuildConfig: (fn) => (modify = fn),
  });
  for (let i = 0; i < times; i++) await modify!(config);
  return { config, checkPort, loadCheckPort };
};

describe('pluginCheckPort', () => {
  it('checks the port as Angular does, and keeps the server to it', async () => {
    const { config, checkPort } = await runPlugin({
      server: { port: 4300, host: '127.0.0.1' },
    });
    expect(checkPort).toHaveBeenCalledWith(4300, '127.0.0.1');
    expect(config.server).toEqual({
      port: 4300,
      host: '127.0.0.1',
      strictPort: true,
    });
  });

  // Angular's check asks in an interactive terminal whether to use another
  // port, and resolves with 0 on yes, as it does for PORT=0.
  it('lets the system pick the port when the check gives 0', async () => {
    const { config } = await runPlugin(
      { server: { port: 4300 } },
      {
        checkPort: vi.fn<CheckPort>(async () => 0),
      },
    );
    expect(config.server).toEqual({ port: 0, strictPort: false });
  });

  it("fails as Angular does when the port is taken and there's no terminal to ask in", async () => {
    const error = new Error(
      "Port 4300 is already in use. Use '--port' to specify a different port.",
    );
    await expect(
      runPlugin(
        { server: { port: 4300 } },
        {
          checkPort: vi.fn<CheckPort>(async () => {
            throw error;
          }),
        },
      ),
    ).rejects.toBe(error);
  });

  // Rsbuild fills in its defaults before plugins see the config, so the
  // port is lynx.config.ts's or 3000, and strictPort is false unless a
  // config says otherwise.
  it("checks the port whatever set it, Rsbuild's default included, as Angular checks its default", async () => {
    const { config, checkPort } = await runPlugin({
      server: { port: 3000, host: '0.0.0.0', strictPort: false },
    });
    expect(checkPort).toHaveBeenCalledWith(3000, '0.0.0.0');
    expect(config.server).toEqual({
      port: 3000,
      host: '0.0.0.0',
      strictPort: true,
    });
  });

  it("checks Rsbuild's default port when the config has none", async () => {
    const { config, checkPort } = await runPlugin({});
    expect(checkPort).toHaveBeenCalledWith(3000, undefined);
    expect(config.server).toEqual({ port: 3000, strictPort: true });
  });

  // A second call (a restart) would find the port taken by the server.
  it('checks the port once however many times Rsbuild asks', async () => {
    const { checkPort, loadCheckPort } = await runPlugin(
      { server: { port: 4300 } },
      { times: 2 },
    );
    expect(loadCheckPort).toHaveBeenCalledTimes(1);
    expect(checkPort).toHaveBeenCalledTimes(1);
  });
});

describe('importCheckPort', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-check-port-'));
    writeFileSync(path.join(root, 'package.json'), '{}');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("loads checkPort from the project's @angular/build", async () => {
    const dir = path.join(root, 'node_modules/@angular/build');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: '@angular/build',
        exports: { './private': { default: './src/private.js' } },
      }),
    );
    writeFileSync(
      path.join(dir, 'src/private.js'),
      'exports.checkPort = async (port) => port + 1;',
    );
    const checkPort = await importCheckPort(root);
    expect(await checkPort(4300)).toBe(4301);
  });

  it('says how to install @angular/build when the project has none', async () => {
    await expect(importCheckPort(root)).rejects.toThrow(
      '@angular/build is not installed. Run `npm install --save-dev @angular/build` (`ng new` adds it).',
    );
  });

  // The check this package's own @angular/build gives, against a port that's
  // taken, outside a terminal (as in CI): the message Angular's dev server
  // fails with.
  it("is Angular's check, which fails for a taken port outside a terminal", async () => {
    vi.stubEnv('NG_FORCE_TTY', 'false');
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const { port } = taken.address() as { port: number };
    try {
      const checkPort = await importCheckPort(import.meta.dirname);
      await expect(checkPort(port, '127.0.0.1')).rejects.toThrow(
        `Port ${port} is already in use. Use '--port' to specify a different port.`,
      );
    } finally {
      taken.close();
      vi.unstubAllEnvs();
    }
  });
});
