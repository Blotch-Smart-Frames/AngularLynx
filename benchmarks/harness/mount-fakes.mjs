// The fake Lynx a mount screen runs against, for node-mount.mjs: the `__*`
// element functions, the shell's module whose marks start and stop the clock,
// and the `lynx` and `SystemInfo` globals the runtime reads.
//
// node-mount.mjs runs the main-thread script in Node's `vm`, and with
// --quickjs in QuickJS (quickjs-mount.mjs), and both build the script's
// globals here, so the two engines time the same work. That's why this file
// imports nothing, and uses nothing of Node's: QuickJS loads it as it is.

/**
 * The fake element functions: just enough of Lynx's element tree for the
 * runtime's reads (parents, siblings, classes, attributes) to see what its
 * writes did, and nothing else. Counts each call, so a change's saving in
 * native calls shows too.
 */
export const makeElementApi = () => {
  let nextId = 1;
  const byId = new Map();
  let page = null;

  const make = (tag) => {
    const element = {
      tag,
      id: nextId++,
      parent: null,
      children: [],
      classes: '',
      attrs: {},
      style: '',
      cssId: 0,
    };
    byId.set(element.id, element);
    return element;
  };
  const detach = (child) => {
    const parent = child.parent;
    if (!parent) return;
    const index = parent.children.indexOf(child);
    if (index !== -1) parent.children.splice(index, 1);
    child.parent = null;
  };
  const sibling = (element, step) => {
    const parent = element.parent;
    if (!parent) return null;
    return parent.children[parent.children.indexOf(element) + step] ?? null;
  };

  const api = {
    __CreatePage: () => (page = make('page')),
    __CreateView: () => make('view'),
    __CreateText: () => make('text'),
    __CreateImage: () => make('image'),
    __CreateScrollView: () => make('scroll-view'),
    __CreateList: () => make('list'),
    __CreateFrame: () => make('frame'),
    __CreateWrapperElement: () => make('wrapper'),
    __CreateElement: (tag) => make(tag),
    __CreateRawText: (text) => {
      const element = make('raw-text');
      element.attrs.text = text;
      return element;
    },
    __GetElementUniqueID: (element) => (element ? element.id : -1),
    __GetElementByUniqueID: (id) => byId.get(id) ?? null,
    __GetPageElement: () => page,
    __GetTag: (element) => element.tag,
    __AppendElement: (parent, child) => {
      detach(child);
      parent.children.push(child);
      child.parent = parent;
      return child;
    },
    __InsertElementBefore: (parent, child, ref) => {
      detach(child);
      const index = ref ? parent.children.indexOf(ref) : -1;
      if (index === -1) parent.children.push(child);
      else parent.children.splice(index, 0, child);
      child.parent = parent;
      return child;
    },
    __RemoveElement: (parent, child) => {
      detach(child);
      return child;
    },
    __ReplaceElement: (fresh, old) => {
      const parent = old.parent;
      if (!parent) return;
      const index = parent.children.indexOf(old);
      detach(fresh);
      parent.children[index] = fresh;
      fresh.parent = parent;
      old.parent = null;
    },
    __GetParent: (element) => element.parent,
    __FirstElement: (element) => element.children[0] ?? null,
    __LastElement: (element) => element.children.at(-1) ?? null,
    __NextElement: (element) => sibling(element, 1),
    __GetChildren: (element) => element.children.slice(),
    __SetClasses: (element, classes) => {
      element.classes = classes;
    },
    __AddClass: (element, name) => {
      element.classes = element.classes ? `${element.classes} ${name}` : name;
    },
    __GetClasses: (element) => element.classes.split(' ').filter(Boolean),
    __SetAttribute: (element, name, value) => {
      element.attrs[name] = value;
    },
    __GetAttributeByName: (element, name) => element.attrs[name],
    __GetAttributes: (element) => ({ ...element.attrs }),
    __GetAttributeNames: (element) => Object.keys(element.attrs),
    __AddInlineStyle: () => {},
    __SetInlineStyles: (element, style) => {
      element.style = style;
    },
    __GetInlineStyles: () => ({}),
    __SetID: (element, id) => {
      element.attrs.id = id;
    },
    __SetCSSId: (elements, cssId) => {
      for (const element of elements) element.cssId = cssId;
    },
    __SetDataset: () => {},
    __AddDataset: () => {},
    __GetDataset: () => ({}),
    __AddEvent: () => {},
    __SetEvents: () => {},
    __GetEvents: () => [],
    __QuerySelector: () => null,
    __QuerySelectorAll: () => [],
    __FlushElementTree: () => {},
  };
  /**
   * Each counts its calls, and every other `__*` function the script names
   * does nothing. Four arguments are as many as any of them takes.
   */
  const counted = (name) => {
    const fn = api[name] ?? (() => undefined);
    const counter = { name, n: 0 };
    counters.push(counter);
    return (a, b, c, d) => {
      counter.n++;
      return fn(a, b, c, d);
    };
  };
  const counters = [];
  const calls = () =>
    new Map(counters.filter((c) => c.n > 0).map((c) => [c.name, c.n]));
  const resetCalls = () => {
    for (const counter of counters) counter.n = 0;
  };
  return { api, counted, calls, resetCalls };
};

/**
 * The globals a main-thread script runs a mount with, all but the timers,
 * which each engine brings its own of.
 *
 * - `now()`: the engine's clock, in milliseconds
 * - `logError(...args)`: where the script's `console.error` goes
 * - `onStart()`, `onEnd()`: called at the screen's two marks
 * - `done({ ms, calls })`: the mount's time and its native calls (a Map of
 *   each function's name to its calls), once the screen is fully drawn
 * - `fail(error)`: called with an error the script reports to Lynx
 */
export const mountGlobals = (
  source,
  { now, logError, onStart, onEnd, done, fail },
) => {
  const { api, counted, calls, resetCalls } = makeElementApi();
  let start = 0;
  const shell = {
    invoke(method, name) {
      if (method === 'markEvent' && name === 'MountStart') {
        onStart?.();
        // Counted from here: the calls before are the launch's.
        resetCalls();
        start = now();
      } else if (method === 'reportFullyDrawn') {
        const ms = now() - start;
        onEnd?.();
        done({ ms, calls: calls() });
      }
    },
  };
  const globals = {
    console: {
      log() {},
      info() {},
      debug() {},
      warn() {},
      error: logError,
    },
    lynx: {
      module: (name) => (name === 'AngularLynxShell' ? shell : undefined),
      __globalProps: {},
      __initData: {},
      performance: {},
      getJSModule: () => ({ addListener() {}, removeListener() {} }),
      reportError: fail,
    },
    SystemInfo: {
      platform: 'iOS',
      pixelRatio: 3,
      pixelWidth: 1179,
      pixelHeight: 2556,
      lynxSdkVersion: '3.4',
    },
  };
  // The script calls the element functions as globals: the fakes above, and
  // each other `__*` function the script names, which does nothing.
  const names = new Set([
    ...Object.keys(api),
    ...(source.match(/\b__[A-Z][A-Za-z]+\b/g) ?? []),
  ]);
  for (const name of names) globals[name] = counted(name);
  return globals;
};
