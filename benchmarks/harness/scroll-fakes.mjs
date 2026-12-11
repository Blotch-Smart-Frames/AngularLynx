// The fake Lynx the benchmark Pokédex scrolls against, for node-scroll.mjs:
// mount-fakes.mjs's element functions, with a native list that asks for rows
// as a phone's does, a background thread that answers the app's requests
// from the fixture data, and touches on the rows.
//
// node-scroll.mjs runs the main-thread script in Node's `vm`, and with
// --quickjs in QuickJS (quickjs-scroll.mjs), and both scroll it here, so the
// two engines time the same work. That's why this file imports nothing but
// mount-fakes.mjs, and uses nothing of Node's: QuickJS loads it as it is.
import { mountGlobals } from './mount-fakes.mjs';

/** The background thread's calls and replies (background-call.ts). */
const CALL_EVENT = 'AngularLynx.BackgroundCall';
const RESULT_EVENT = 'AngularLynx.BackgroundCallResult';

/** Where the fixture server keeps the sprites it rewrites URLs to. */
const SPRITES =
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites';

/**
 * A URL's origin, path and query. QuickJS has no `URL`, and the app's are
 * plain: `http://host:port/api/v2/pokemon?limit=50&offset=0`.
 */
const parseUrl = (href) => {
  const [, origin, pathname, query = ''] =
    /^(\w+:\/\/[^/?]+)([^?]*)(?:\?(.*))?$/.exec(href) ?? [];
  const params = new Map(
    query
      .split('&')
      .filter(Boolean)
      .map((pair) => pair.split('=').map(decodeURIComponent)),
  );
  return { origin, pathname: pathname.replace(/\/+$/, ''), params };
};

/**
 * What the fixture server (../fixtures/server.mjs) answers a request with, as
 * the background thread relays it to the main thread (`RelayedResponse` in
 * the runtime's background-fetch.ts).
 */
const fixtureResponse = ({ results, details }, url) => {
  const { origin, pathname, params } = parseUrl(url);
  let body;
  if (pathname.endsWith('/api/v2/pokemon')) {
    const limit = Number(params.get('limit') ?? 20);
    const offset = Number(params.get('offset') ?? 0);
    body = {
      count: results.length,
      next: null,
      previous: null,
      results: results.slice(offset, offset + limit).map(({ name, id }) => ({
        name,
        url: `${origin}/api/v2/pokemon/${id}/`,
      })),
    };
  } else {
    const dto = details[pathname.split('/').pop()];
    const sprite = (from) =>
      from?.replace(SPRITES, `${origin}/sprites`) ?? null;
    body = dto && {
      ...dto,
      sprites: {
        front_default: sprite(dto.sprites.front_default),
        other: {
          'official-artwork': {
            front_default: sprite(
              dto.sprites.other['official-artwork'].front_default,
            ),
          },
        },
      },
    };
  }
  const json = 'application/json; charset=utf-8';
  return {
    status: body ? 200 : 404,
    statusText: body ? 'OK' : 'Not Found',
    url,
    redirected: false,
    headers: [
      ['access-control-allow-origin', '*'],
      ['cache-control', 'no-store'],
      ['content-type', json],
    ],
    body: { text: JSON.stringify(body ?? { detail: 'Not found.' }) },
  };
};

/**
 * The timers the script runs with, which say what each task the script runs
 * was: every callback of theirs starts a stretch of the clock that goes to
 * its kind, until the next task starts, so a task's microtasks count with
 * it, as Lynx runs them before its next task.
 *
 * @param raw - The engine's own timers: `setTimeout(fn, ms)` and
 *   `clearTimeout(handle)`, whose callbacks the script's wrappers can't see.
 * @param now - The engine's clock, in milliseconds.
 */
const labeledTimers = (raw, now) => {
  const parts = {};
  let part = 'harness';
  let since = now();
  const mark = (next) => {
    const at = now();
    parts[part] = (parts[part] ?? 0) + (at - since);
    part = next;
    since = at;
  };
  const later = (kind, fn, ms) =>
    raw.setTimeout(() => {
      mark(kind);
      fn();
    }, ms);
  const intervals = new Map();
  let nextInterval = 1;
  return {
    parts,
    mark,
    later,
    globals: {
      setTimeout: (fn, ms = 0, ...args) =>
        later('timers', () => fn(...args), ms),
      clearTimeout: (handle) => {
        if (handle != null) raw.clearTimeout(handle);
      },
      // QuickJS has no setInterval(): one made from timeouts in both
      // engines, so both run the same.
      setInterval: (fn, ms = 0, ...args) => {
        const id = nextInterval++;
        const tick = () => {
          intervals.set(id, later('timers', tick, ms));
          fn(...args);
        };
        intervals.set(id, later('timers', tick, ms));
        return id;
      },
      clearInterval: (id) => {
        if (intervals.has(id)) raw.clearTimeout(intervals.get(id));
        intervals.delete(id);
      },
      queueMicrotask: (fn) => {
        Promise.resolve().then(fn);
      },
    },
  };
};

/**
 * Builds the script's globals, runs it, opens the Pokédex and scrolls it,
 * and resolves with the scroll's time and what it did. Every timer of the
 * harness's and the script's runs with no delay unless the script asks for
 * one, so nothing waits, and the scroll's wall time is the script's work
 * and the harness's: QuickJS has no clock of a thread's CPU time.
 *
 * @param source - The main-thread script's text.
 * @param env - What the engine gives:
 *   - `run(globals)`: runs the script with these globals, and returns its
 *     global object (the one `globals` became, or the one they went on)
 *   - `raw`: its own timers (see labeledTimers)
 *   - `now()`: its clock, in milliseconds
 *   - `fixtures`: ../fixtures/data/pokemon.json, parsed
 *   - `logError(...args)`: where the script's errors go
 *   - `profile`: `start()` and `stop()`, around the scroll (Node's profiler)
 * @param options - `rows` to scroll, the `window` of rows native holds, and
 *   a touch on a row every `touchEvery` rows (0 for none).
 */
export const scrollPokedex = async (source, env, options) => {
  const { raw, now } = env;
  const timers = labeledTimers(raw, now);
  const turn = (kind = 'harness') =>
    new Promise((resolve) => timers.later(kind, resolve, 0));
  const globals = mountGlobals(source, {
    now,
    logError: env.logError,
    // The Pokédex reports fully drawn once its first page is laid out, which
    // the scroll doesn't wait for.
    done: () => {},
    fail: (error) => env.logError(error),
  });

  // The native lists, each with its callbacks and its items' keys, kept from
  // its update-list-info as native keeps them.
  const lists = [];
  const { __CreateList, __SetAttribute, __AddEvent, __FlushElementTree } =
    globals;
  globals.__CreateList = (
    page,
    componentAtIndex,
    enqueueComponent,
    ...rest
  ) => {
    const element = __CreateList(
      page,
      componentAtIndex,
      enqueueComponent,
      ...rest,
    );
    lists.push({ element, componentAtIndex, enqueueComponent, keys: [] });
    return element;
  };
  globals.__UpdateListCallbacks = (
    element,
    componentAtIndex,
    enqueueComponent,
  ) => {
    const list = lists.find((each) => each.element === element);
    list.componentAtIndex = componentAtIndex;
    list.enqueueComponent = enqueueComponent;
  };
  globals.__SetAttribute = (element, name, value) => {
    const list =
      name === 'update-list-info' &&
      lists.find((each) => each.element === element);
    if (list) {
      // Removals at the old positions, from the end, then insertions at the
      // new ones, in order.
      const removals = [...value.removeAction].sort((a, b) => b - a);
      for (const position of removals) list.keys.splice(position, 1);
      const inserts = [...value.insertAction].sort(
        (a, b) => a.position - b.position,
      );
      for (const insert of inserts) {
        list.keys.splice(insert.position, 0, insert['item-key']);
      }
    }
    return __SetAttribute(element, name, value);
  };
  // Each element's handlers, by event name, to touch the rows with.
  const handlers = new Map();
  globals.__AddEvent = (element, type, name, handler) => {
    let named = handlers.get(element);
    if (!named) handlers.set(element, (named = new Map()));
    if (handler) named.set(name, handler);
    else named.delete(name);
    return __AddEvent(element, type, name, handler);
  };
  const counts = { requests: 0, treeFlushes: 0, itemFlushes: 0 };
  globals.__FlushElementTree = (element, flushOptions) => {
    if (element) counts.itemFlushes++;
    else counts.treeFlushes++;
    return __FlushElementTree(element, flushOptions);
  };

  // The background thread: it answers each call in a task of its own on the
  // main thread, as its replies arrive there one by one. A reply's text is
  // built once per URL, so building it costs the scroll next to nothing.
  const listeners = new Map();
  const replies = new Map();
  const thread = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener() {},
    dispatchEvent(event) {
      if (event.type !== CALL_EVENT) return;
      const { id, name, args } = JSON.parse(event.data);
      let value = 'null';
      if (name === 'fetch') {
        counts.requests++;
        const { url } = args[1];
        value = replies.get(url);
        if (value === undefined) {
          value = JSON.stringify(fixtureResponse(env.fixtures, url));
          replies.set(url, value);
        }
      }
      const data = `{"id":${id},"value":${value}}`;
      timers.later(
        name === 'fetch' ? 'responses' : 'harness',
        () => {
          for (const listener of listeners.get(RESULT_EVENT) ?? []) {
            listener({ data });
          }
        },
        0,
      );
    },
  };
  Object.assign(globals.lynx, {
    getJSContext: () => thread,
    getCoreContext: () => thread,
    // Angular's scheduler races a frame against a timeout for each tick.
    requestAnimationFrame: (fn) => timers.later('timers', () => fn(now()), 0),
    cancelAnimationFrame: (handle) => raw.clearTimeout(handle),
  });
  Object.assign(globals, timers.globals);

  const scope = env.run(globals);
  scope.renderPage({});

  /**
   * The Pokédex's list, once its first page is in it.
   */
  const pokedex = () => lists.find((list) => list.keys.length > 50);
  for (let i = 0; i < 1000 && !pokedex(); i++) await turn();
  const list = pokedex();
  if (!list) throw new Error("The Pokédex's list never got its first page");

  const shown = new Map();
  let operation = 1;
  const show = (index) => {
    timers.mark('list');
    shown.set(
      index,
      list.componentAtIndex(list.element, 1, index, operation++, true),
    );
  };
  const find = (element, name) => {
    if (handlers.get(element)?.has(name)) {
      return { element, handler: handlers.get(element).get(name) };
    }
    for (const child of element.children) {
      const found = find(child, name);
      if (found) return found;
    }
    return null;
  };
  const touch = { identifier: 1, x: 10, y: 10, pageX: 10, pageY: 10 };
  const fire = (target, type) => {
    timers.mark('touches');
    const at = { uid: target.element.id, id: '', dataset: {} };
    scope.runWorklet(target.handler.value, [
      {
        type,
        timestamp: 0,
        target: at,
        currentTarget: at,
        detail: { x: 10, y: 10 },
        touches: [touch],
        changedTouches: [touch],
      },
    ]);
  };

  // A window must leave a row of the first page below it: the scroll
  // stops at the footer, and loads the next page only after a row has
  // scrolled, so a window as long as the page would time no rows at all.
  const most = list.keys.length - 2;
  if (options.window > most) {
    throw new Error(
      `--window takes at most ${most} rows, so the first page has a row to scroll to`,
    );
  }
  // The first screen, and the work it starts, before the clock.
  for (let index = 0; index < options.window; index++) show(index);
  for (let i = 0; i < 50; i++) await turn();
  const lower = find(list.element, 'scrolltolower');

  env.profile?.start();
  const start = now();
  timers.mark('harness');
  const before = { ...timers.parts };
  const counted = { ...counts };
  let top = 0;
  let lowerAt = -1;
  for (let step = 0; step < options.rows; step++) {
    // A finger on a row as the swipe starts, as the scroll test's swipes
    // land on one: the row's pressed state, both ways. The fourth row held,
    // or the last one in a window that holds fewer, so a small --window
    // still touches a row rather than one native doesn't hold.
    if (options.touchEvery > 0 && step % options.touchEvery === 0) {
      const held = top + Math.min(3, options.window - 1);
      const row = scope.__GetElementByUniqueID(shown.get(held));
      const start = row && find(row, 'touchstart');
      const end = row && find(row, 'touchend');
      if (start && end) {
        fire(start, 'touchstart');
        await turn();
        fire(end, 'touchend');
        await turn();
      }
    }
    const next = top + options.window;
    // The footer.
    if (next >= list.keys.length - 1) break;
    // Native asks for the row coming on screen, then lets go of the one
    // that left it. That's iOS's order as the list scrolls on: the row
    // scrolled away is in the pool by the time the bind-ahead timer runs,
    // as it was for 35 of 38 rows on the Simulator (investigations/list.md).
    show(next);
    list.enqueueComponent(list.element, 1, shown.get(top));
    shown.delete(top);
    top++;
    // The list's end within half a screen loads the next page.
    if (lower && next > list.keys.length - 25 && lowerAt !== list.keys.length) {
      lowerAt = list.keys.length;
      fire(lower, 'scrolltolower');
    }
    // A turn for the timers the row set (binding ahead, Angular's tick),
    // and another for the replies and ticks behind them.
    await turn();
    await turn();
  }
  // What the last rows started.
  for (let i = 0; i < 30; i++) await turn();
  timers.mark('harness');
  const ms = now() - start;
  const profile = await env.profile?.stop();
  const parts = {};
  for (const [part, spent] of Object.entries(timers.parts)) {
    parts[part] = spent - (before[part] ?? 0);
  }
  return {
    ms,
    rows: top,
    parts,
    requests: counts.requests - counted.requests,
    treeFlushes: counts.treeFlushes - counted.treeFlushes,
    itemFlushes: counts.itemFlushes - counted.itemFlushes,
    profile,
  };
};
