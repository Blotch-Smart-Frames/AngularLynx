/**
 * `ng test`'s background realm (issue #1276).
 *
 * The environment runs both of Lynx's threads in one realm, and a spec's
 * modules load once, on its main thread. So a file whose top-level code needs
 * a main-thread-only global (an element function such as `__CreateView()`,
 * or `performance`, which the runtime adds there) loaded in a spec, and its background functions
 * ran there, while on a device the background thread can't load it and its
 * functions aren't there. Switching the environment to its background thread
 * doesn't help: it copies that thread's globals onto the realm's and leaves
 * the main thread's in place.
 *
 * So the unit-test builder (@blotch/angular-lynx-build) also compiles the
 * modules the background thread loads (the build plugin's polyfills, the
 * runtime, and the files that call `backgroundFn()`, `createMainThreadRef()`
 * or `new MainThreadRef()` at module level) into one script, as the app's build does for the background
 * thread, and names it in {@link BACKGROUND_REALM_VARIABLE}. This runs that
 * script in a Node `vm` context with only the background thread's globals,
 * and answers the `runOnBackground()` calls to its modules' functions from
 * it. A module that throws as it loads there fails the calls to its functions
 * with the error the runtime gives on a device, and each function sees the
 * background thread's copy of its module, not the main thread's.
 */
import fs from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

/**
 * The environment variable the unit-test builder names the realm's manifest
 * in, a JSON file of {@link BackgroundRealmManifest}.
 */
export const BACKGROUND_REALM_VARIABLE = 'ANGULAR_LYNX_BACKGROUND_REALM';

/** What the unit-test builder writes about the realm's script. */
export type BackgroundRealmManifest = {
  /** The script's path. Missing when it didn't build: there's no realm. */
  readonly script?: string;
  /**
   * The keys of the modules the script loads: the part of their functions'
   * IDs before the colon.
   */
  readonly keys: readonly string[];
  /**
   * Node module hooks that load the installed packages' modules the script
   * loads from copies tagged as the script's are. Angular's test build leaves
   * packages for Vitest to import from node_modules, unbundled, so nothing
   * else gives their calls the IDs the realm answers (issue #1296). Missing
   * when the script loads no package's module.
   */
  readonly hooks?: string;
};

/** The part of the testing environment the realm reads. */
export type RealmEnvironment = {
  readonly backgroundThread: { readonly globalThis: Record<string, any> };
};

/** See TestingEnvironment's `backgroundRealm` in the runtime. */
export type BackgroundRealm = {
  owns(id: string): boolean;
  call(data: string): void;
};

/**
 * The environment's background thread's globals that the realm leaves out.
 * The environment gives both threads jsdom's window, document and Event, and
 * Lynx's background thread has no DOM: its `window` and `document` are the
 * build plugin's polyfills' stand-ins, which the script installs, as the
 * app's background script does. The thread's `globalThis` and the two below
 * are the thread's object itself, and the realm's are its own.
 */
const LEFT_OUT = new Set([
  'window',
  'document',
  'Event',
  'globalThis',
  '_globalObject',
  '_globalProxy',
]);

/**
 * The compile-time flags, as the app's build defines them for the background
 * thread, and as lynx-globals in the unit-test builder defines them for the
 * main thread.
 */
const FLAGS = {
  __DEV__: true,
  __MAIN_THREAD__: false,
  __BACKGROUND__: true,
  __WEB__: false,
  __PROFILE__: false,
  __ENABLE_SSR__: false,
};

/**
 * What Lynx's background thread has that the environment's background thread
 * doesn't define, because Node has it: the timers and fetch. They're looked up
 * on the Node global when called, so a spec's `vi.useFakeTimers()` or
 * `vi.stubGlobal('fetch', …)` applies in the realm too. PrimJS has no
 * `queueMicrotask`, `AbortController`, `TextEncoder` or `URL`
 * (investigations/lynx-vs-web-differences.md): the runtime adds what it
 * needs, there as on a device.
 */
const HOST_FUNCTIONS = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'fetch',
] as const;
const HOST_CLASSES = ['Headers', 'Request', 'Response'] as const;

/** The events `runOnBackground()` uses (global-callbacks.ts in the runtime). */
const RUN_ON_BACKGROUND_EVENT = 'Lynx.Worklet.runOnBackground';
const RETURN_EVENT = 'Lynx.Worklet.BgFunctionCallRet';

type Listener = (event: { data: string }) => void;

/**
 * A thread context whose listeners are the realm's. What the realm sends goes
 * to `send`.
 */
const realmContext = (
  send: (event: { type: string; data: string }) => void,
) => {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, listener: Listener): void {
      let forType = listeners.get(type);
      if (!forType) {
        forType = new Set();
        listeners.set(type, forType);
      }
      forType.add(listener);
    },
    removeEventListener(type: string, listener: Listener): void {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent: send,
    /** Delivers an event to the realm's listeners. */
    deliver(type: string, data: string): void {
      for (const listener of listeners.get(type) ?? []) listener({ data });
    },
  };
};

/**
 * The realm the manifest describes, or undefined when it has no script.
 *
 * The script runs on the first call to one of its modules' functions, so a
 * spec that calls none pays nothing. Its modules then load in microtasks, and
 * the runtime there holds calls until they've settled, as on a device.
 *
 * @param manifest - What the unit-test builder wrote.
 * @param env - The testing environment, whose background thread the realm's
 *   globals come from. Read when the realm uses them, so they're the current
 *   ones after each test's reset().
 */
export const createBackgroundRealm = (
  manifest: BackgroundRealmManifest,
  env: RealmEnvironment,
): BackgroundRealm | undefined => {
  const script = manifest.script;
  if (!script) return undefined;
  const keys = new Set(manifest.keys);
  const background = () => env.backgroundThread.globalThis;

  // The realm hears calls on this context, and answers on the environment's
  // background thread, which delivers to the main thread. Its own
  // getJSContext() is the background thread's to itself.
  const coreContext = realmContext((event) =>
    background()['lynx'].getCoreContext().dispatchEvent(event),
  );
  const jsContext = realmContext((event) =>
    jsContext.deliver(event.type, event.data),
  );

  // The background thread's `lynx`, with the realm's contexts, and with
  // what the realm sets on it kept to the realm: its runtime installs
  // `lynx.loadLazyBundle`, for one.
  const ownLynx: Record<PropertyKey, unknown> = {
    getCoreContext: () => coreContext,
    getJSContext: () => jsContext,
  };
  const lynx = new Proxy(ownLynx, {
    get: (own, key) =>
      key in own ? own[key] : Reflect.get(background()['lynx'], key),
    has: (own, key) => key in own || key in background()['lynx'],
  });

  let started: { error?: unknown } | undefined;
  const start = (): { error?: unknown } => {
    const sandbox: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(background())) {
      if (LEFT_OUT.has(key) || key in FLAGS) continue;
      Object.defineProperty(sandbox, key, {
        get: () => (key === 'lynx' ? lynx : background()[key]),
        set: (value) => {
          background()[key] = value;
        },
        configurable: true,
        enumerable: true,
      });
    }
    for (const name of HOST_FUNCTIONS) {
      sandbox[name] = (...args: unknown[]) =>
        (globalThis as any)[name](...args);
    }
    for (const name of HOST_CLASSES) {
      sandbox[name] = (globalThis as any)[name];
    }
    Object.assign(sandbox, FLAGS);
    const context = vm.createContext(sandbox, {
      name: 'AngularLynx background thread',
    });
    try {
      vm.runInContext(fs.readFileSync(script, 'utf8'), context, {
        filename: script,
      });
      return {};
    } catch (error) {
      return { error };
    }
  };

  return {
    owns: (id) => {
      // The runtime's fallback IDs ('__angular_bg_0') have no key.
      const colon = id.indexOf(':');
      return colon > 0 && keys.has(id.slice(0, colon));
    },
    call: (data) => {
      started ??= start();
      if ('error' in started) {
        // The runtime never got to listen: answer for it, as it would have.
        const { resolveId } = JSON.parse(data);
        coreContext.dispatchEvent({
          type: RETURN_EVENT,
          data: JSON.stringify({
            resolveId,
            error:
              `[angular-lynx] ng test's background thread failed to start, ` +
              `so its background functions aren't there: ${describeError(started.error)}`,
          }),
        });
        return;
      }
      coreContext.deliver(RUN_ON_BACKGROUND_EVENT, data);
    },
  };
};

const describeError = (error: unknown): string =>
  // An error from the realm is its own Error, not this realm's.
  error !== null && typeof error === 'object' && 'message' in error
    ? `${(error as Error).name}: ${(error as Error).message}`
    : String(error);

/**
 * The realm the unit-test builder made for this run, read from the manifest
 * {@link BACKGROUND_REALM_VARIABLE} names, or undefined: under plain Vitest
 * there's none, nor when the manifest can't be read.
 */
export const backgroundRealmFromBuilder = (
  env: RealmEnvironment,
  registerHooks: (hooks: string) => void = registerPackageHooks,
): BackgroundRealm | undefined => {
  const manifest = process.env[BACKGROUND_REALM_VARIABLE];
  if (!manifest) return undefined;
  let parsed: BackgroundRealmManifest;
  try {
    parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  } catch {
    return undefined;
  }
  if (parsed.script !== undefined && parsed.hooks !== undefined) {
    registerHooks(parsed.hooks);
  }
  return createBackgroundRealm(parsed, env);
};

/**
 * Marks a worker whose module loader has the hooks: each spec file runs the
 * setup again, and Node would stack a second set on the first.
 */
const HOOKS_REGISTERED = Symbol.for('angular-lynx.background-realm-hooks');

/**
 * Registers the manifest's module hooks, once a worker, before the specs
 * import any package: the setup runs first. A spec's calls to a package's
 * background functions then reach the realm, as the app's own do.
 *
 * @param hooks - The hooks module's path.
 * @param registerHooks - Node's `module.register()`.
 */
export const registerPackageHooks = (
  hooks: string,
  registerHooks: (specifier: URL) => void = register,
): void => {
  const worker = process as unknown as Record<symbol, boolean>;
  if (worker[HOOKS_REGISTERED]) return;
  worker[HOOKS_REGISTERED] = true;
  registerHooks(pathToFileURL(hooks));
};
