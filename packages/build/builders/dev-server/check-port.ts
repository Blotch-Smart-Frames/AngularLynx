import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Angular's dev-server port check (`checkPort` in `@angular/build`): resolves
 * with the port to serve on when it's free, `0` for one the system picks.
 * When the port is taken, in an interactive terminal it asks whether to use
 * another port (and resolves with `0` on yes), and otherwise rejects with
 * "Port 4300 is already in use. Use '--port' to specify a different port."
 */
export type CheckPort = (port: number, host?: string) => Promise<number>;

/**
 * Loads `checkPort` from the project's @angular/build, like Angular's own
 * builders: its prompt and messages are then exactly Angular's, and so is
 * when it counts as an interactive terminal (`CI` and `NG_FORCE_TTY`).
 * `@angular/build/private` is CommonJS, which a builder can `require`.
 */
export const importCheckPort = async (
  projectRoot: string,
): Promise<CheckPort> => {
  const require = createRequire(path.join(projectRoot, 'package.json'));
  let angularBuild: { checkPort: CheckPort };
  try {
    angularBuild = require('@angular/build/private');
  } catch {
    throw new Error(
      '@angular/build is not installed. Run `npm install --save-dev @angular/build` (`ng new` adds it).',
    );
  }
  return angularBuild.checkPort;
};

/** The part of an Rsbuild config the port check reads and writes. */
type ServerConfig = {
  port?: number;
  host?: string;
  strictPort?: boolean;
};

/**
 * Has `ng serve` treat a port that's taken as Angular's dev server does,
 * rather than as rspeedy does, which moves to the next free port and reports
 * success there. Anything set to reach the port (a proxy, a bookmark, a
 * script, `adb reverse`) would silently miss a server that moved. So, as
 * Angular does for every port but 0, it runs Angular's own check (see
 * {@link CheckPort}): in an interactive terminal it asks whether to use
 * another port, and otherwise fails. The server then gets the port it
 * checked, with `strictPort`, so it fails rather than moving if something
 * takes the port in between.
 *
 * It checks the port the server would use whatever set it: `PORT`, `--port`
 * or angular.json's `port`, lynx.config.ts's `server.port`, or rspeedy's
 * default (3000), as Angular checks its own default (4200). It can't leave
 * a lynx.config.ts's `strictPort: false` alone: Rsbuild has filled in its
 * defaults, `strictPort: false` among them, before plugins see the config.
 *
 * Runs in `modifyRsbuildConfig`, the first time it's called, where the
 * config holds lynx.config.ts's settings, the command's overrides and
 * Rsbuild's defaults.
 */
export const pluginCheckPort = (
  /** Loads Angular's check (see {@link importCheckPort}) when it runs. */
  loadCheckPort: () => Promise<CheckPort>,
) => {
  // Checked once: a later call (a restart) would find the port taken by
  // this server itself.
  let checked: Promise<number> | undefined;
  return {
    name: 'angular-lynx:check-port',
    setup(api: {
      modifyRsbuildConfig: (
        modify: (config: { server?: ServerConfig }) => Promise<void>,
      ) => void;
    }) {
      api.modifyRsbuildConfig(async (config) => {
        const server = (config.server ??= {});
        const port = await (checked ??= loadCheckPort().then((checkPort) =>
          // Rsbuild has filled in its default port by now; the same
          // default, in case a version leaves it to the server.
          checkPort(server.port ?? RSBUILD_DEFAULT_PORT, server.host),
        ));
        server.port = port;
        server.strictPort = port !== 0;
      });
    },
  };
};

/** Rsbuild's `DEFAULT_PORT`, which it doesn't export. */
const RSBUILD_DEFAULT_PORT = 3000;
