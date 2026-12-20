import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * The part of rspeedy's public JavaScript API the builders use: `loadConfig`
 * and `createRspeedy` (both marked `@public` in its API report), and the
 * Rsbuild instance methods they return. Declared here as the narrow shape the
 * builders rely on, so the tests can stand in for it.
 */
export type RspeedyConfig = {
  mode?: 'production' | 'development' | 'none';
  [key: string]: unknown;
};

/** What `build()` reports after each compile, in watch mode after each rebuild. */
export type RspeedyBuildResult = {
  readonly stats?: { hasErrors: () => boolean };
};

export type RspeedyInstance = {
  context: { distPath: string; rootPath: string };
  build: (options?: { watch?: boolean }) => Promise<{
    close: () => Promise<void>;
  }>;
  onAfterBuild: (callback: (result: RspeedyBuildResult) => void) => void;
  startDevServer: () => Promise<{
    urls: string[];
    port: number;
    server: { close: () => Promise<void> };
  }>;
  /** An environment's config, after rspeedy's plugins filled it in. */
  getNormalizedConfig: (options: { environment: string }) => {
    readonly dev?: { readonly assetPrefix?: unknown };
  };
};

export type RspeedyModule = {
  loadConfig: (options: {
    cwd?: string;
    configPath?: string;
  }) => Promise<{ content: RspeedyConfig; configPath: string }>;
  createRspeedy: (options: {
    cwd?: string;
    rspeedyConfig?: RspeedyConfig;
    environment?: string[];
    callerName?: string;
  }) => Promise<RspeedyInstance>;
};

/**
 * Like the rsbuild plugin, rspeedy is this package's own dependency, so the
 * builders always run the rspeedy version they were released and tested with,
 * and an app needs no build tool in its package.json besides this package
 * (as one from `ng new` needs only `@angular/build`).
 */
export const importRspeedy = (): Promise<RspeedyModule> =>
  import('@lynx-js/rspeedy') as unknown as Promise<RspeedyModule>;

/** What Angular CLI tells the plugin about the build (see the plugin's angular-cli-context.ts). */
export type AngularCliContext = {
  readonly workspaceRoot: string;
  readonly project: string;
  readonly buildOptions: Readonly<Record<string, unknown>>;
};

/** The part of @blotch/rsbuild-plugin-angular-lynx the builders use. */
export type RspeedyPluginModule = {
  readonly pluginAngularLynx: () => { readonly name: string };
  readonly pluginAngularCliContext: (context: AngularCliContext) => {
    readonly name: string;
  };
};

/**
 * Unlike rspeedy, the plugin is this package's own dependency, so it is
 * resolved from here rather than from the project: the builders always run
 * the plugin version they were released with.
 */
export const importPlugin = (): Promise<RspeedyPluginModule> =>
  import('@blotch/rsbuild-plugin-angular-lynx');

/** The part of @lynx-js/qrcode-rsbuild-plugin the dev server uses. */
export type QRCodePluginModule = {
  readonly pluginQRCode: (options: { fullscreen?: boolean }) => {
    readonly name: string;
  };
};

export const importQRCodePlugin = (): Promise<QRCodePluginModule> =>
  import('@lynx-js/qrcode-rsbuild-plugin');

/** The name `pluginAngularLynx()` registers itself under. */
const ANGULAR_PLUGIN_NAME = 'lynx:angular';

/** The name `pluginQRCode()` registers itself under. */
const QR_CODE_PLUGIN_NAME = 'lynx:rsbuild:qrcode';

/**
 * The files rspeedy looks for when no `config` option names one, in its order
 * (`resolveConfigPath` in @lynx-js/rspeedy).
 */
const DEFAULT_CONFIG_FILES = [
  'lynx.config.ts',
  'lynx.config.js',
  'lynx.config.mts',
  'lynx.config.mjs',
];

/**
 * Whether an rspeedy `plugins` list holds the plugin named `name`. The list
 * takes Rsbuild's shapes: plugins, falsy entries (from `cond && plugin()`),
 * promises of either, and nested lists.
 */
const hasPlugin = async (plugins: unknown, name: string): Promise<boolean> => {
  const plugin = await plugins;
  if (Array.isArray(plugin)) {
    for (const item of plugin) {
      if (await hasPlugin(item, name)) {
        return true;
      }
    }
    return false;
  }
  return (plugin as { name?: unknown } | null | undefined)?.name === name;
};

/**
 * The rspeedy mode for a build target's options. Angular has no mode option:
 * its `optimization` decides, and a build that doesn't optimize scripts runs
 * in dev mode (`ngDevMode` on). The same switch picks rspeedy's mode, so
 * `ng build -c development` (`optimization: false`) is a development build
 * and `ng serve -c production` a production one.
 */
export const modeFromOptimization = (
  optimization: unknown,
): 'production' | 'development' => {
  // Angular's own reading of the option (normalizeOptimization in
  // @angular/build): on by default, and in object form `scripts` decides.
  const scripts =
    typeof optimization === 'object' && optimization !== null
      ? !!(optimization as { scripts?: unknown }).scripts
      : optimization !== false;
  return scripts ? 'production' : 'development';
};

/**
 * The rspeedy command a config that exports a function is told runs
 * (`ConfigParams['command']` in @lynx-js/rspeedy).
 */
export type RspeedyCommand = 'build' | 'dev';

/**
 * Loads an rspeedy config as `rspeedy <command>` would. A config that exports
 * a function is called with `command`, which `loadConfig` reads from
 * `process.argv[2]`, where the rspeedy CLI has its command. Under Angular CLI
 * that's Angular CLI's own (`serve`, `test`), so a config that turns
 * something on for `dev` never saw it under `ng serve` (#1594). The command
 * is put there only while the config loads, and the arguments are put back
 * after, for anything else in the process that reads them.
 */
export const loadConfigAs = async (
  rspeedy: Pick<RspeedyModule, 'loadConfig'>,
  options: Parameters<RspeedyModule['loadConfig']>[0],
  command: RspeedyCommand,
): ReturnType<RspeedyModule['loadConfig']> => {
  const { argv } = process;
  const length = argv.length;
  const saved = argv[2];
  argv[2] = command;
  try {
    return await rspeedy.loadConfig(options);
  } finally {
    if (length > 2) {
      argv[2] = saved!;
    } else {
      argv.length = length;
    }
  }
};

/**
 * Loads lynx.config.ts as `rspeedy build` and `rspeedy dev` would. Unlike
 * them, a project without one builds too, from the defaults
 * {@link createRspeedy} fills in: angular.json holds what the config would
 * repeat, as it does for any Angular app. A `config` option must name a file
 * that exists.
 */
const loadProjectConfig = async (
  rspeedy: RspeedyModule,
  projectRoot: string,
  config: string | undefined,
  command: RspeedyCommand,
): Promise<{ content: RspeedyConfig; configPath?: string }> => {
  if (!hasProjectConfig(projectRoot, config)) {
    return { content: {} };
  }
  return loadConfigAs(
    rspeedy,
    { cwd: projectRoot, configPath: config },
    command,
  );
};

/**
 * Whether the builders load an rspeedy config for the project: the file the
 * `config` option names, or else lynx.config.ts (or .js, .mts, .mjs) when the
 * project has one.
 */
export const hasProjectConfig = (
  projectRoot: string,
  config: string | undefined,
): boolean =>
  !!config ||
  DEFAULT_CONFIG_FILES.some((file) => existsSync(path.join(projectRoot, file)));

/**
 * Angular's `baseHref`, the URL path the app is served under, becomes the web
 * bundle's asset prefix (rspeedy's `output.assetPrefix` for the `web`
 * environment). Lynx for Web resolves a bundle's images against the page
 * that shows the bundle, not against the bundle, so a bundle served under a
 * path needs the path in its asset URLs, as a web app deployed under one
 * does. The `lynx` bundle is left alone: Lynx resolves its assets against the
 * bundle itself, wherever it's served from. A prefix lynx.config.ts sets for
 * the environment wins, and an app whose lynx.config.ts leaves the `web`
 * environment out gets none added.
 */
const applyBaseHref = (
  content: Record<string, unknown>,
  baseHref: unknown,
): void => {
  if (typeof baseHref !== 'string' || baseHref === '') return;
  const environments = content['environments'] as Record<
    string,
    { output?: { assetPrefix?: unknown } } | undefined
  >;
  const web = environments['web'];
  if (!web) return;
  const output = (web.output ??= {});
  output.assetPrefix ??= baseHref;
};

/**
 * `ng build` addresses each environment's assets as a production build does,
 * whatever `optimization` is: by its own `output.assetPrefix`, else the
 * top-level one, else `server.base` (which Rsbuild makes the prefix when no
 * prefix is set), else `/`.
 *
 * Rsbuild takes `dev.assetPrefix` instead in a development build, and
 * rspeedy's Lynx plugin sets the top-level one, for any development build, to
 * the dev server's address (it's meant for `rspeedy dev` and `rspeedy
 * preview`, where a server answers there). `ng build` with `optimization` off
 * is a development build, but no server runs for it: a native app carries its
 * images inside it, and a web bundle is served from where it's deployed. So
 * every imported image asked a server that wasn't there and never drew
 * (#560). An environment's own `dev.assetPrefix` wins over the top-level
 * one, so setting it here leaves the Lynx plugin's alone for `ng serve`.
 */
const applyBuildAssetPrefix = (content: Record<string, unknown>): void => {
  type AssetPrefixed = {
    output?: { assetPrefix?: unknown };
    dev?: Record<string, unknown>;
  };
  const environments = content['environments'] as Record<
    string,
    AssetPrefixed | undefined
  >;
  const fallback =
    (content as AssetPrefixed).output?.assetPrefix ??
    (content['server'] as { base?: unknown } | undefined)?.base ??
    '/';
  for (const [name, environment] of Object.entries(environments)) {
    environments[name] = {
      ...environment,
      dev: {
        ...environment?.dev,
        assetPrefix: environment?.output?.assetPrefix ?? fallback,
      },
    };
  }
};

type WatchIgnored = string | readonly string[] | RegExp | undefined;

/**
 * Adds `dir` to rspack's `watchOptions.ignored`, keeping what's there:
 * appended as a glob to a list of globs, or as an alternative to a RegExp
 * (rspack takes one kind or the other, not both).
 */
export const addWatchIgnored = (
  ignored: WatchIgnored,
  dir: string,
): string[] | RegExp => {
  if (ignored instanceof RegExp) {
    const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(
      `(?:${ignored.source})|^${escaped}(?:[\\\\/]|$)`,
      ignored.flags,
    );
  }
  const glob = `${dir.split(path.sep).join('/')}/**`;
  return [...(ignored === undefined ? [] : [ignored].flat()), glob];
};

/**
 * Keeps the dev server from rebuilding when something is written to one of
 * `dirs`, Angular's cache. `ng serve --platform` generates and builds the
 * native project there, inside the project, and Tailwind 4's PostCSS plugin has
 * the dev server watch the whole project for class names, git-ignored
 * folders included. Without this, every file Xcode or Gradle wrote rebuilt
 * both bundles, five times over one iPhone build.
 */
export const pluginIgnoreWatch = (dirs: readonly string[]) => ({
  name: 'angular-lynx:ignore-watch',
  setup(api: {
    modifyRspackConfig: (
      modify: (config: { watchOptions?: { ignored?: WatchIgnored } }) => void,
    ) => void;
  }) {
    api.modifyRspackConfig((config) => {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: dirs.reduce<WatchIgnored>(
          (ignored, dir) => addWatchIgnored(ignored, dir),
          config.watchOptions?.ignored,
        ),
      };
    });
  },
});

/**
 * Creates an rspeedy instance the way `rspeedy build` and `rspeedy dev` do:
 * load lynx.config.ts, then apply the command-line overrides, which here come
 * from the builder options.
 *
 * What lynx.config.ts leaves out comes from angular.json and the defaults an
 * AngularLynx app needs, so most apps don't need the file at all:
 *
 * - `source.entry` is the build target's `browser` option.
 * - `environments` are `lynx` (the native bundle) and `web` (the browser
 *   preview).
 * - The mode follows the build target's `optimization` (see
 *   {@link modeFromOptimization}).
 * - A build addresses its assets as a production build does, never at the
 *   dev server (see {@link applyBuildAssetPrefix}).
 *
 * It also adds plugins, each unless lynx.config.ts lists it itself (to pass
 * it options): the AngularLynx plugin, which compiles Angular, and for the
 * dev server the QR code plugin, which prints the link Lynx Explorer opens.
 * And the Angular CLI context plugin hands the AngularLynx plugin the project
 * and its build options as Angular CLI resolved them (`-c` and command-line
 * overrides included), which it would otherwise read from angular.json under
 * the default configuration.
 */
export const createRspeedy = async ({
  command,
  rspeedy,
  plugin,
  qrCode,
  projectRoot,
  angularCli,
  config,
  environment,
  server,
  plugins: extraPlugins = [],
  watchIgnore = [],
}: {
  /**
   * Which Angular CLI command runs: a build's bundle never asks the dev
   * server for its assets (see {@link applyBuildAssetPrefix}).
   */
  command: 'build' | 'serve';
  rspeedy: RspeedyModule;
  plugin: RspeedyPluginModule;
  /** Given for the dev server, which prints the Lynx Explorer QR code. */
  qrCode?: QRCodePluginModule;
  projectRoot: string;
  angularCli: AngularCliContext;
  config?: string;
  environment?: string[];
  /** Dev server settings that override lynx.config.ts's `server`. */
  server?: {
    readonly port?: number;
    readonly host?: string;
  };
  /** Plugins to add after lynx.config.ts's and AngularLynx's own. */
  plugins?: readonly unknown[];
  /** Folders whose changes never rebuild (see {@link pluginIgnoreWatch}). */
  watchIgnore?: readonly string[];
}): Promise<RspeedyInstance> => {
  const mode = modeFromOptimization(angularCli.buildOptions['optimization']);
  // As the rspeedy CLI does before anything else, so plugins (Tailwind,
  // PostCSS) that read NODE_ENV agree with the mode. The CLI derives it from
  // the command; here the mode decides, as `optimization` does for Angular.
  if (!process.env['NODE_ENV']) {
    process.env['NODE_ENV'] = mode;
  }
  const { content, configPath } = await loadProjectConfig(
    rspeedy,
    projectRoot,
    config,
    // `ng serve` is `rspeedy dev`, and `ng build`, watching or not, is
    // `rspeedy build`.
    command === 'serve' ? 'dev' : 'build',
  );
  // As `rspeedy build` does: a persistent build cache must be invalidated
  // when lynx.config.ts itself changes.
  const performance = content['performance'] as
    | { buildCache?: boolean | { buildDependencies?: string[] } }
    | undefined;
  if (configPath) {
    if (performance?.buildCache === true) {
      performance.buildCache = { buildDependencies: [configPath] };
    } else if (performance?.buildCache) {
      (performance.buildCache.buildDependencies ??= []).push(configPath);
    }
  }
  content.mode = mode;
  content['environments'] ??= { lynx: {}, web: {} };
  applyBaseHref(content, angularCli.buildOptions['baseHref']);
  if (command === 'build') {
    applyBuildAssetPrefix(content);
  }
  const browser = angularCli.buildOptions['browser'];
  const source = (content['source'] ??= {}) as { entry?: unknown };
  if (source.entry === undefined && typeof browser === 'string') {
    source.entry = path.join(angularCli.workspaceRoot, browser);
  }
  if (server?.port !== undefined || server?.host !== undefined) {
    content['server'] = {
      ...(content['server'] as object | undefined),
      ...(server.port !== undefined && { port: server.port }),
      ...(server.host !== undefined && { host: server.host }),
    };
  }
  const plugins = Array.isArray(content['plugins']) ? content['plugins'] : [];
  content['plugins'] = [
    plugin.pluginAngularCliContext(angularCli),
    ...plugins,
    ...((await hasPlugin(plugins, ANGULAR_PLUGIN_NAME))
      ? []
      : [plugin.pluginAngularLynx()]),
    // `fullscreen` opens the app in Lynx Explorer without its navigation
    // bar, as the rspeedy project template does.
    ...(qrCode && !(await hasPlugin(plugins, QR_CODE_PLUGIN_NAME))
      ? [qrCode.pluginQRCode({ fullscreen: true })]
      : []),
    ...(watchIgnore.length > 0 ? [pluginIgnoreWatch(watchIgnore)] : []),
    ...extraPlugins,
  ];
  return rspeedy.createRspeedy({
    cwd: projectRoot,
    rspeedyConfig: content,
    environment: environment ?? [],
  });
};
