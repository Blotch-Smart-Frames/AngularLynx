import type { ObserverFrameRateOptions } from './exposure/exposure.types';
import {
  abortFetchForMainThread,
  fetchForMainThread,
  streamFetchForMainThread,
  type RelayedRequest,
  type RelayedResponse,
  type StreamMessage,
} from './network/background-fetch';
import { MAY_BE_TESTING, testingEnvironment } from './testing-environment';

/**
 * Some Lynx APIs exist only on the background thread's `lynx` object. The main
 * thread's (`Utils::CreateLynx` in Lynx core's renderer_ng.cc) has no
 * `accessibilityAnnounce`, `addFont`, `setObserverFrameRate`,
 * `subscribeSessionStorage`, `requestResourcePrefetch` or `getJSModule`, and
 * web-core's has no `stopExposure` or `resumeExposure` either. `NativeModules`
 * exists only on the background thread too, as does `fetch`. Angular runs on
 * the main thread, so no service can reach them directly. callOnBackground() runs the call on
 * the background thread and resolves with its result, from either thread.
 *
 * The relay uses the same cross-thread event channel as the worklet RPC in
 * global-callbacks.ts: the main thread dispatches on getJSContext(), and the
 * background thread listens and replies on getCoreContext(). Results travel as
 * JSON, and an error arrives as its message.
 *
 * The handlers live here rather than in the services, and the listeners are
 * installed at module load, because the background thread might never construct
 * a service that only a main-thread code path injects.
 */

const CALL_EVENT = 'AngularLynx.BackgroundCall';
const RESULT_EVENT = 'AngularLynx.BackgroundCallResult';
const SESSION_STORAGE_EVENT = 'AngularLynx.SessionStorageChange';
const CALLBACK_EVENT = 'AngularLynx.Callback';
const FETCH_STREAM_EVENT = 'AngularLynx.FetchStream';

/**
 * `__MAIN_THREAD__` is a build-time define. Unit tests don't define it, and run
 * as the background thread unless they stub it.
 *
 * @returns Whether this code runs on the main thread.
 */
export const isMainThread = (): boolean =>
  typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__;

/**
 * Returns a background-only `lynx` method, or throws the error the services
 * have always thrown where it's missing, such as in the web preview.
 */
const lynxApi = (name: string): ((...args: any[]) => any) => {
  const fn = typeof lynx !== 'undefined' ? (lynx as any)[name] : undefined;
  if (typeof fn !== 'function') {
    throw new Error(`lynx.${name} is not available in this environment`);
  }
  return fn.bind(lynx);
};

/** Native session storage subscriptions made for the main thread, by relay ID. */
const relayedSubscriptions = new Map<
  number,
  { key: string; listenerId: number }
>();

/** A function argument as it crosses threads: the ID to call it back by. */
type FunctionMarker = { __angularLynxCallback: number };

/** Main thread: a function sent with a relayed call, and who holds it. */
type RelayedFunction = {
  /** The function as it was sent, to forget its ID by. */
  readonly source: Function;
  /** Calls it, on the object it came from. */
  readonly call: (...args: unknown[]) => unknown;
  /**
   * Whether it went somewhere the relay can't tell when it's let go, such as
   * a native method's callback, a registered JS module's method or
   * `NativeModules.bridge.on()`. Such a function is kept for the page's
   * lifetime, since the background thread may call it at any time.
   */
  pinned: boolean;
  /**
   * How many times each module's emitter holds it as a listener, by
   * {@link listenerKey}. It's let go once the last is removed, unless it's
   * pinned.
   */
  readonly listening: Map<string, number>;
};

/** Main thread: each function sent with a relayed call, by ID. */
const relayedFunctions = new Map<number, RelayedFunction>();
/** Main thread: the ID each function was sent with, so it keeps one. */
const relayedFunctionIds = new WeakMap<object, number>();
let nextFunctionId = 0;
/** Background thread: the stand-in for each of the main thread's functions. */
const standIns = new Map<number, (...args: unknown[]) => void>();
/**
 * Background thread: a listener of a bridge event, with the ID of the main
 * thread's function it stands in for, if it does.
 */
type BridgeListener = {
  readonly id?: number;
  readonly call: (...args: unknown[]) => void;
};
/**
 * Background thread: for each bridge, the listeners of each of its events,
 * by name, which the one listener the bridge was given calls. Lynx's bridge
 * has no off(), so a listener handed to it would stay for good:
 * LynxNativeModule.events() gives a new one each time an event's
 * subscriptions all end and another starts, such as each time a screen
 * opens. Keyed by the bridge, so a new one, as a spec's reset makes, gets
 * listeners of its own.
 */
const bridgeListeners = new WeakMap<object, Map<string, BridgeListener[]>>();

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const isFunctionMarker = (value: unknown): value is FunctionMarker =>
  isPlainObject(value) && typeof value['__angularLynxCallback'] === 'number';

/**
 * Main thread: the marker for a function, registered so the background
 * thread's stand-in can call it. A function keeps its ID, so passing the same
 * listener again, to remove it, reaches the same stand-in there. `owner` is the
 * object a method came from, which it's called on. `pin` is false only for a
 * listener given to an emitter, which relayModuleCall() counts so it can let
 * go of it; once pinned, a function stays pinned.
 */
const markFunction = (
  fn: Function,
  owner?: object,
  pin = true,
): FunctionMarker => {
  let id = relayedFunctionIds.get(fn);
  if (id === undefined) {
    id = nextFunctionId++;
    relayedFunctionIds.set(fn, id);
    relayedFunctions.set(id, {
      source: fn,
      call: (...args) => fn.apply(owner, args),
      pinned: pin,
      listening: new Map(),
    });
  } else if (pin) {
    relayedFunctions.get(id)!.pinned = true;
  }
  return { __angularLynxCallback: id };
};

/**
 * The methods of an emitter, such as `GlobalEventEmitter`, that add and
 * remove a listener. Lynx's EventEmitter (lynx-core's eventEmitter.ts) holds a
 * listener once for each `addListener(event, listener)`, and each
 * `removeListener(event, listener)` lets go of one of them, so the relay
 * counts them the same way. Counting more adds than the emitter holds, as
 * with an emitter that ignores a repeated add, only keeps a function longer;
 * so the relay never lets go of a function the emitter still calls.
 */
const ADD_LISTENER = 'addListener';
const REMOVE_LISTENER = 'removeListener';
const REMOVE_ALL_LISTENERS = 'removeAllListeners';

/**
 * Where a listener is held: a module's event.
 */
const listenerKey = (kind: ModuleKind, name: string, event: string): string =>
  JSON.stringify([kind, name, event]);

/**
 * Main thread: forgets a function nothing on the background thread holds any
 * more, so it, and what it closes over, can be collected (issue #995). Passed
 * again, it gets a new ID, and a new stand-in there.
 */
const forgetFunction = (id: number, entry: RelayedFunction): void => {
  relayedFunctions.delete(id);
  relayedFunctionIds.delete(entry.source);
};

/**
 * Main thread: lets go of a module's listeners for `event`, or for every
 * event without one, as `removeAllListeners()` does.
 *
 * @returns The IDs of the functions nothing holds any more.
 */
const removeAllListeners = (
  kind: ModuleKind,
  name: string,
  event: unknown,
): number[] => {
  // Every key of the module's events starts like this: `["js","Name",`.
  const prefix = `${JSON.stringify([kind, name]).slice(0, -1)},`;
  const exact = typeof event === 'string' ? listenerKey(kind, name, event) : '';
  const released: number[] = [];
  for (const [id, entry] of relayedFunctions) {
    let removed = false;
    for (const key of entry.listening.keys()) {
      if (exact ? key === exact : key.startsWith(prefix)) {
        entry.listening.delete(key);
        removed = true;
      }
    }
    // Only a function this call took a listener of can have just been let go.
    if (removed && !entry.pinned && entry.listening.size === 0) {
      forgetFunction(id, entry);
      released.push(id);
    }
  }
  return released;
};

/**
 * Main thread: prepares a module method call's arguments, and keeps count of
 * the listeners it adds and removes. A listener given to `addListener` isn't
 * pinned (see {@link RelayedFunction}); every other function is.
 *
 * @returns The arguments to send, and the IDs of the functions the call lets
 * go of, which the background thread drops its stand-ins for once the call
 * has run.
 */
const relayModuleCall = (
  kind: ModuleKind,
  name: string,
  method: string,
  args: unknown[],
): { args: unknown[]; release: number[] } => {
  const [event, listener, ...rest] = args;
  const listens =
    (method === ADD_LISTENER || method === REMOVE_LISTENER) &&
    typeof event === 'string' &&
    typeof listener === 'function';
  if (!listens) {
    return {
      args: relayFunctions(args) as unknown[],
      release:
        method === REMOVE_ALL_LISTENERS
          ? removeAllListeners(kind, name, event)
          : [],
    };
  }
  const marker = markFunction(listener, undefined, false);
  const sent = [event, marker, ...(relayFunctions(rest) as unknown[])];
  const id = marker.__angularLynxCallback;
  const entry = relayedFunctions.get(id)!;
  const key = listenerKey(kind, name, event);
  const count = entry.listening.get(key) ?? 0;
  if (method === ADD_LISTENER) {
    entry.listening.set(key, count + 1);
    return { args: sent, release: [] };
  }
  // A listener the emitter doesn't hold for this event isn't counted for it,
  // so removing it there changes no count: it's let go only when nothing
  // else holds it either.
  if (count > 1) {
    entry.listening.set(key, count - 1);
  } else {
    entry.listening.delete(key);
  }
  if (entry.pinned || entry.listening.size > 0) {
    return { args: sent, release: [] };
  }
  forgetFunction(id, entry);
  return { args: sent, release: [id] };
};

/**
 * Main thread: lets go of a function sent with a relayed call, such as a
 * native method's callback, once whatever it went to won't call it again.
 * Such a function is otherwise kept for the page's lifetime (see
 * {@link RelayedFunction}), with what it closes over: a callback for each
 * request of a module that answers through one grew the heap by each
 * response. A listener an emitter still holds is kept until it's removed.
 * The background thread drops its stand-in, and what calls that stand-in
 * after reaches nothing. On the background thread a function goes where it's
 * sent as it is, so there's nothing to let go of.
 *
 * @param fn - The function, as it was sent.
 */
export const releaseFunction = (fn: Function): void => {
  if (!isMainThread()) return;
  const id = relayedFunctionIds.get(fn);
  if (id === undefined) return;
  const entry = relayedFunctions.get(id)!;
  entry.pinned = false;
  if (entry.listening.size > 0) return;
  forgetFunction(id, entry);
  callOnBackground('releaseFunctions', [id]).catch(() => {
    // Without a background thread, there's no stand-in to drop.
  });
};

/**
 * Prepares a relayed call's arguments: on the main thread, each function in
 * them, or in a plain object or array in them, becomes a marker that the
 * background thread calls back. Elsewhere the call runs in place, so the
 * arguments are left alone.
 *
 * @param value - The arguments, or one of them.
 * @returns The value to send.
 */
export const relayFunctions = (value: unknown): unknown => {
  if (!isMainThread()) return value;
  const relay = (item: unknown, owner?: object): unknown => {
    if (typeof item === 'function') return markFunction(item, owner);
    if (Array.isArray(item)) return item.map((entry) => relay(entry));
    if (isPlainObject(item)) {
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(item)) {
        result[key] = relay(item[key], item);
      }
      return result;
    }
    return item;
  };
  return relay(value);
};

/**
 * Prepares a JS module for registering from the main thread: its methods,
 * including ones on its prototype such as a class's, become markers bound to
 * it, and its other fields are copied.
 *
 * @param module - The module to register.
 * @returns The value to send.
 */
export const relayModuleObject = (module: object): unknown => {
  if (!isMainThread()) return module;
  const result: Record<string, unknown> = {};
  for (
    let source: object | null = module;
    source !== null && source !== Object.prototype;
    source = Object.getPrototypeOf(source)
  ) {
    for (const key of Object.getOwnPropertyNames(source)) {
      if (key === 'constructor' || key in result) continue;
      const value = (module as Record<string, unknown>)[key];
      result[key] =
        typeof value === 'function'
          ? markFunction(value, module)
          : relayFunctions(value);
    }
  }
  return result;
};

/**
 * Background thread: swaps each function marker for a stand-in that calls
 * the main thread's function, with its arguments copied as JSON. A value
 * without markers comes back as the same object, so a module registered on
 * this thread keeps its identity.
 */
const restoreFunctions = (value: unknown): unknown => {
  if (isFunctionMarker(value)) {
    const id = value.__angularLynxCallback;
    let standIn = standIns.get(id);
    if (!standIn) {
      standIn = (...args: unknown[]) => {
        // Let go of by the main thread (releaseFunctions), which has forgotten
        // the function: sending would cross threads to reach nothing. Lynx's
        // bridge has no off(), so a listener LynxNativeModule.events() let go
        // of stays on it, and is called with every event after.
        if (standIns.get(id) !== standIn) return;
        try {
          (lynx as any).getCoreContext().dispatchEvent({
            type: CALLBACK_EVENT,
            data: JSON.stringify({ id, args }),
          });
        } catch {
          // Arguments JSON can't copy, such as a circular object, can't reach
          // the main thread. Native code calling back has nobody to tell.
        }
      };
      standIns.set(id, standIn);
    }
    return standIn;
  }
  if (Array.isArray(value)) {
    const items = value.map(restoreFunctions);
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      result[key] = restoreFunctions(value[key]);
      changed ||= result[key] !== value[key];
    }
    return changed ? result : value;
  }
  return value;
};

/**
 * The host's `NativeModules.bridge`, if it has one.
 */
const nativeBridge = ():
  | {
      call(
        name: string,
        params: unknown,
        callback: (...args: unknown[]) => void,
      ): void;
      on(name: string, callback: (...args: unknown[]) => void): void;
    }
  | undefined => {
  const bridge =
    typeof NativeModules !== 'undefined' && NativeModules != null
      ? (NativeModules as any).bridge
      : undefined;
  return typeof bridge?.call === 'function' ? bridge : undefined;
};

/**
 * A native module or JS module by name, or undefined.
 */
const findModule = (kind: ModuleKind, name: string): any => {
  if (kind === 'native') {
    return typeof NativeModules !== 'undefined' && NativeModules != null
      ? (NativeModules as any)[name]
      : undefined;
  }
  return typeof lynx !== 'undefined' &&
    typeof (lynx as any).getJSModule === 'function'
    ? (lynx as any).getJSModule(name)
    : undefined;
};

/** Which registry a relayed module comes from. */
export type ModuleKind = 'native' | 'js';

const handlers = {
  accessibilityAnnounce: (content: string): Promise<void> =>
    new Promise((resolve) =>
      lynxApi('accessibilityAnnounce')({ content }, () => resolve()),
    ),

  addFont: async (fontFamily: string, src: string): Promise<void> => {
    await new Promise<void>((resolve, reject) =>
      lynxApi('addFont')({ 'font-family': fontFamily, src }, (err?: unknown) =>
        err ? reject(err) : resolve(),
      ),
    );
    // On Android, a font the app also declares with `@font-face` is packaged
    // in the app, and Lynx asks for the packaged one first. The shell puts the
    // added one in its place. On iOS, Lynx starts loading the added font at the
    // first text that names it, and that text can stay in the packaged one. The
    // shell loads it beforehand. Each shell has only its own method. A font
    // that doesn't load rejects, and a later call can try again.
    const shell = findModule('native', 'AngularLynxShell');
    await new Promise<void>((resolve, reject) => {
      const done = (error?: string): void =>
        error ? reject(new Error(error)) : resolve();
      if (typeof shell?.replaceBundledFont === 'function') {
        shell.replaceBundledFont(fontFamily, done);
      } else if (typeof shell?.loadFont === 'function') {
        shell.loadFont(fontFamily, src, done);
      } else {
        done();
      }
    });
  },

  setObserverFrameRate: (options?: ObserverFrameRateOptions): void =>
    lynxApi('setObserverFrameRate')(options),

  // Native Lynx has these on both threads, but web-core only on the background
  // thread, where its exposure module reads `sendEvent` off the argument.
  stopExposure: (options?: { sendEvent: boolean }): void =>
    lynxApi('stopExposure')(options ?? {}),

  resumeExposure: (): void => lynxApi('resumeExposure')(),

  /**
   * Subscribes on the background thread and sends each change to the main
   * thread, where subscribeSessionStorageFromMainThread() delivers it.
   */
  subscribeSessionStorage: (key: string, relayId: number): void => {
    const listenerId: number = lynxApi('subscribeSessionStorage')(
      key,
      (value: unknown) =>
        (lynx as any).getCoreContext().dispatchEvent({
          type: SESSION_STORAGE_EVENT,
          data: JSON.stringify({ relayId, value }),
        }),
    );
    relayedSubscriptions.set(relayId, { key, listenerId });
  },

  unsubscribeSessionStorage: (relayId: number): void => {
    const subscription = relayedSubscriptions.get(relayId);
    if (!subscription) return;
    relayedSubscriptions.delete(relayId);
    lynxApi('unsubscribeSessionStorage')(
      subscription.key,
      subscription.listenerId,
    );
  },

  requestResourcePrefetch: (data: unknown): Promise<unknown> =>
    new Promise((resolve) => lynxApi('requestResourcePrefetch')(data, resolve)),

  cancelResourcePrefetch: (data: unknown): Promise<unknown> =>
    new Promise((resolve) => lynxApi('cancelResourcePrefetch')(data, resolve)),

  /**
   * Calls the host's bridge method and resolves with the first value it
   * passes back. Without a bridge, such as in the web preview, it resolves
   * `undefined`, as LynxNativeModule.call() always has.
   */
  nativeBridgeCall: (name: string, params: unknown): Promise<unknown> => {
    const bridge = nativeBridge();
    if (!bridge) return Promise.resolve(undefined);
    return new Promise((resolve) =>
      bridge.call(name, params, (...args: unknown[]) => resolve(args[0])),
    );
  },

  nativeBridgeOn: (name: string, callback: unknown): void => {
    const bridge = nativeBridge();
    if (!bridge) return;
    let byName = bridgeListeners.get(bridge);
    if (!byName) {
      byName = new Map();
      bridgeListeners.set(bridge, byName);
    }
    let listeners = byName.get(name);
    if (!listeners) {
      const all: BridgeListener[] = [];
      listeners = all;
      byName.set(name, all);
      // Over a copy: a listener can be let go of while the event runs.
      bridge.on(name, (...args: unknown[]) => {
        for (const listener of all.slice()) listener.call(...args);
      });
    }
    // One entry for each call, as the bridge would hold the same listener
    // given twice. The ID lets releaseFunctions() take it off again; a
    // function this thread passed has none, and stays, as on the bridge.
    listeners.push({
      id: isFunctionMarker(callback)
        ? callback.__angularLynxCallback
        : undefined,
      call: restoreFunctions(callback) as (...args: unknown[]) => void,
    });
  },

  /**
   * Calls a method of a native module or a JS module. The main thread's
   * module proxies (relayedModule() below) send their calls here.
   */
  callModule: (
    kind: ModuleKind,
    name: string,
    method: string,
    args: unknown[],
    release: number[] = [],
  ): unknown => {
    try {
      const module = findModule(kind, name);
      const fn = module?.[method];
      if (typeof fn !== 'function') {
        throw new Error(
          `${kind === 'native' ? 'NativeModules' : 'lynx.getJSModule'}: ${name}.${method} is not available`,
        );
      }
      return fn.apply(module, restoreFunctions(args) as unknown[]);
    } finally {
      // The main thread has let go of these functions (relayModuleCall()),
      // and the call that removed them has run with their stand-ins, which
      // nothing holds any more. Dropped after it, so removeListener gets the
      // stand-in the emitter holds.
      for (const id of release) standIns.delete(id);
    }
  },

  /**
   * Drops the stand-ins of functions the main thread has let go of
   * (releaseFunction()).
   */
  releaseFunctions: (ids: number[]): void => {
    for (const id of ids) standIns.delete(id);
    // Off the bridge's events too, which it reaches only through them.
    const byName = bridgeListeners.get(nativeBridge() ?? {});
    for (const listeners of byName?.values() ?? []) {
      const kept = listeners.filter(
        (listener) => listener.id === undefined || !ids.includes(listener.id),
      );
      listeners.splice(0, listeners.length, ...kept);
    }
  },

  /**
   * Calls a native module method that answers through a callback, passed
   * after `args`, and resolves with the first value it passes back. Unlike a
   * function sent through callModule, the callback stays on this thread, so
   * the call leaves nothing registered on either thread: the storage
   * services make one of these per read and write.
   */
  callNativeModuleAsync: (
    name: string,
    method: string,
    args: unknown[],
  ): Promise<unknown> =>
    new Promise((resolve) => {
      const module = findModule('native', name);
      const fn = module?.[method];
      if (typeof fn !== 'function') {
        throw new Error(`NativeModules: ${name}.${method} is not available`);
      }
      fn.call(module, ...args, (result: unknown) => resolve(result));
    }),

  registerJSModule: (name: string, module: unknown): void => {
    lynxApi('registerModule')(name, restoreFunctions(module));
  },

  /**
   * The OS version, for LynxSystemInfo on the main thread: native Lynx builds
   * that thread's SystemInfo without one, and the background thread's global
   * has it.
   */
  osVersion: (): string | undefined =>
    typeof SystemInfo !== 'undefined' ? SystemInfo.osVersion : undefined,

  /** The main thread's `fetch` (network/fetch.ts) sends its requests here. */
  fetch: (id: number, request: RelayedRequest): Promise<RelayedResponse> =>
    fetchForMainThread(id, request),

  /**
   * A request of the main thread's `fetch` whose response streams: resolves
   * with its head, and sends each chunk of the body after it
   * (sendFetchStream()).
   */
  fetchStream: (
    id: number,
    request: RelayedRequest,
  ): Promise<RelayedResponse> =>
    streamFetchForMainThread(id, request, sendFetchStream),

  abortFetch: (id: number): void => abortFetchForMainThread(id),
};

/** The listener for each streamed response's messages, by request ID. */
const fetchStreamListeners = new Map<
  number,
  (message: StreamMessage) => void
>();

/**
 * Sends a streamed response's message to the thread that asked for it: the
 * main thread, through the relay's channel, or this thread's own listener
 * when the call ran in place (see callOnBackground()).
 */
const sendFetchStream = (message: StreamMessage): void => {
  const local = fetchStreamListeners.get(message.id);
  if (local) {
    local(message);
    return;
  }
  try {
    (lynx as any).getCoreContext().dispatchEvent({
      type: FETCH_STREAM_EVENT,
      data: JSON.stringify(message),
    });
  } catch {
    // No main thread to reach, as outside a Lynx host.
  }
};

/**
 * Listens for the messages of a response streamed for the request with this
 * ID (a `fetchStream` call). Listen before making the call: the messages can
 * arrive before the call resolves.
 *
 * @param id - The request's ID.
 * @param listener - Gets each chunk, then the end or the error.
 * @returns Stops listening.
 */
export const listenToFetchStream = (
  id: number,
  listener: (message: StreamMessage) => void,
): (() => void) => {
  fetchStreamListeners.set(id, listener);
  return () => {
    if (fetchStreamListeners.get(id) === listener) {
      fetchStreamListeners.delete(id);
    }
  };
};

type Handlers = typeof handlers;
type HandlerName = keyof Handlers;

const pending = new Map<
  number,
  { resolve: (value: any) => void; reject: (error: Error) => void }
>();
let nextCallId = 0;

/**
 * Runs a background-only Lynx API, directly on the background thread or relayed
 * from the main thread.
 */
export const callOnBackground = <N extends HandlerName>(
  name: N,
  ...args: Parameters<Handlers[N]>
): Promise<Awaited<ReturnType<Handlers[N]>>> => {
  if (!isMainThread()) {
    try {
      return Promise.resolve(
        (handlers[name] as (...a: unknown[]) => any)(...args),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
  listenInTestingEnvironment();
  return new Promise((resolve, reject) => {
    const id = nextCallId++;
    pending.set(id, { resolve, reject });
    try {
      (lynx as any).getJSContext().dispatchEvent({
        type: CALL_EVENT,
        data: JSON.stringify({ id, name, args }),
      });
    } catch {
      pending.delete(id);
      reject(
        new Error(
          `Can't reach the background thread to call lynx.${name} in this environment`,
        ),
      );
    }
  });
};

/** Main thread: one proxy per module, so repeated lookups return the same one. */
const moduleProxies = new Map<string, object>();

/**
 * Main thread: a stand-in for a native module or JS module, which only the
 * background thread can reach. Each method call runs there and returns a
 * promise of its result, and function arguments are called back here. Reading
 * `then` gives `undefined`, so the proxy isn't mistaken for a promise.
 *
 * @param kind - `'native'` for `NativeModules`, `'js'` for `lynx.getJSModule`.
 * @param name - The module's name.
 * @returns The proxy.
 */
export const relayedModule = (kind: ModuleKind, name: string): object => {
  const cacheKey = `${kind}:${name}`;
  let proxy = moduleProxies.get(cacheKey);
  if (!proxy) {
    const methods = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    proxy = new Proxy(
      {},
      {
        get: (_target, method) => {
          if (typeof method !== 'string' || method === 'then') {
            return undefined;
          }
          let call = methods.get(method);
          if (!call) {
            call = (...args: unknown[]) => {
              const { args: sent, release } = relayModuleCall(
                kind,
                name,
                method,
                args,
              );
              // The IDs go only with a call that lets go of a function, so
              // every other call sends what it always has.
              return release.length > 0
                ? callOnBackground(
                    'callModule',
                    kind,
                    name,
                    method,
                    sent,
                    release,
                  )
                : callOnBackground('callModule', kind, name, method, sent);
            };
            methods.set(method, call);
          }
          return call;
        },
      },
    );
    moduleProxies.set(cacheKey, proxy);
  }
  return proxy;
};

const sessionStorageListeners = new Map<number, (value: unknown) => void>();
let nextRelayId = 0;

/**
 * Main thread only. Subscribes to a session storage key through the background
 * thread, the only thread that can, and returns the ID to unsubscribe with.
 */
export const subscribeSessionStorageFromMainThread = (
  key: string,
  listener: (value: unknown) => void,
): number => {
  const relayId = nextRelayId++;
  sessionStorageListeners.set(relayId, listener);
  callOnBackground('subscribeSessionStorage', key, relayId).catch(() => {
    // Without a background thread there's nothing to subscribe to. The
    // caller's local listeners still see this thread's own writes.
    sessionStorageListeners.delete(relayId);
  });
  return relayId;
};

export const unsubscribeSessionStorageFromMainThread = (
  relayId: number,
): void => {
  if (!sessionStorageListeners.delete(relayId)) return;
  callOnBackground('unsubscribeSessionStorage', relayId).catch(() => {});
};

/** The contexts the relay listens on, so none gets its listeners twice. */
const relayContexts = new WeakSet<object>();

/**
 * Main thread: listens on getJSContext() for the background thread's replies,
 * its session storage changes and its calls to this thread's functions.
 */
const listenOnMainThread = (context: any): void => {
  if (relayContexts.has(context)) return;
  relayContexts.add(context);
  context.addEventListener(RESULT_EVENT, (event: { data: string }) => {
    const { id, value, error } = JSON.parse(event.data);
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (error !== undefined) {
      call.reject(new Error(error));
    } else {
      call.resolve(value);
    }
  });
  context.addEventListener(SESSION_STORAGE_EVENT, (event: { data: string }) => {
    const { relayId, value } = JSON.parse(event.data);
    sessionStorageListeners.get(relayId)?.(value);
  });
  context.addEventListener(CALLBACK_EVENT, (event: { data: string }) => {
    const { id, args } = JSON.parse(event.data);
    relayedFunctions.get(id)?.call(...args);
  });
  context.addEventListener(FETCH_STREAM_EVENT, (event: { data: string }) => {
    const message: StreamMessage = JSON.parse(event.data);
    fetchStreamListeners.get(message.id)?.(message);
  });
};

/**
 * Background thread: listens on getCoreContext() for the main thread's calls,
 * runs them and replies.
 */
const listenOnBackgroundThread = (context: any): void => {
  if (relayContexts.has(context)) return;
  relayContexts.add(context);
  context.addEventListener(CALL_EVENT, async (event: { data: string }) => {
    const { id, name, args } = JSON.parse(event.data);
    let reply: { id: number; value?: unknown; error?: string };
    try {
      const handler = handlers[name as HandlerName] as
        | ((...a: unknown[]) => unknown)
        | undefined;
      if (!handler) throw new Error(`Unknown background call: ${name}`);
      reply = { id, value: await handler(...args) };
    } catch (error) {
      reply = {
        id,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    let data: string;
    try {
      data = JSON.stringify(reply);
    } catch (error) {
      // A result JSON can't copy, such as a circular object from a native
      // module, would otherwise leave the caller waiting forever.
      // JSON.stringify only throws TypeErrors.
      data = JSON.stringify({
        id,
        error: `The result of ${name} can't be sent to the main thread: ${(error as Error).message}`,
      });
    }
    context.dispatchEvent({ type: RESULT_EVENT, data });
  });
};

/**
 * Installs both halves of the relay in the testing library's environment,
 * when this runs in it.
 *
 * On a device, each thread loads its own copy of the runtime, which installs
 * that thread's half (installRelay() below). The testing library's
 * environment (`@lynx-js/testing-environment`, which it keeps in the
 * `lynxTestingEnv` global) emulates both threads in one realm instead,
 * switching the globals between them, and the runtime loads there once, on
 * the main thread. Nothing on the background thread answered, so the calls
 * never settled, and a spec reading LynxSecureStorage timed out (issue #198).
 * The environment's reset() after each test gives both threads new contexts,
 * so this runs before each call rather than once.
 *
 * The copy making the call installs it, rather than the testing library's
 * setup, because only that copy can settle the call, and the setup can load
 * a different copy from the one the specs import. The environment's
 * background thread has no `NativeModules` and few of Lynx's APIs, so it
 * answers as a host without them does: storage keeps its values in memory,
 * and a call to a missing module or API rejects.
 */
const listenInTestingEnvironment = (): void => {
  if (!MAY_BE_TESTING) return;
  const env = testingEnvironment();
  if (!env) return;
  try {
    listenOnMainThread((lynx as any).getJSContext());
    listenOnBackgroundThread(
      env.backgroundThread.globalThis.lynx.getCoreContext(),
    );
  } catch {
    // Not the environment's shape after all. The call goes out as it would
    // anywhere else.
  }
};

/**
 * Installs this thread's half of the relay, as the runtime loads.
 */
const installRelay = (): void => {
  if (typeof lynx === 'undefined') return;
  try {
    if (isMainThread()) {
      listenOnMainThread((lynx as any).getJSContext());
    } else {
      listenOnBackgroundThread((lynx as any).getCoreContext());
    }
  } catch {
    // The thread contexts may be missing outside a real Lynx host. Calls from
    // the main thread then reject in callOnBackground().
  }
};

installRelay();
