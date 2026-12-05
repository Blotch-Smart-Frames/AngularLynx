import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  BackgroundGlobalsPlugin,
  MAIN_THREAD_GLOBALS,
  applyBackgroundGlobalsCheck,
  backgroundGlobalsMessage,
  createBackgroundGlobalsCollector,
  findModuleLevelMainThreadGlobals,
} from './background-globals.js';

const find = (code: string): string[] =>
  findModuleLevelMainThreadGlobals(code, '/app/src/file.js');

describe('findModuleLevelMainThreadGlobals', () => {
  it('finds an element function called at module level', () => {
    expect(find(`__CreateView(0);`)).toEqual(['__CreateView']);
  });

  it('finds each global once, in the order the module first reads it', () => {
    expect(
      find(`
        const page = __GetPageElement();
        const view = __CreateView(0);
        __AppendElement(page, view);
        __CreateView(0);
      `),
    ).toEqual(['__GetPageElement', '__CreateView', '__AppendElement']);
  });

  it('finds one read through globalThis, window or self', () => {
    expect(find(`globalThis.__FlushElementTree();`)).toEqual([
      '__FlushElementTree',
    ]);
    expect(find(`const create = window.__CreateText;`)).toEqual([
      '__CreateText',
    ]);
    expect(find(`self.__SetAttribute(a, 'id', 'b');`)).toEqual([
      '__SetAttribute',
    ]);
  });

  it('finds one read with a literal key in brackets, as with a dot', () => {
    expect(
      find(`
        globalThis['__CreateView'](0);
        window[\`__CreateText\`](0);
        globalThis[__GetPageElement];
        globalThis[key];
        element['__CreateImage'](0);
      `),
    ).toEqual(['__CreateView', '__CreateText', '__GetPageElement']);
    expect(
      find(`
        if (typeof globalThis['__CreateView'] === 'function') __CreateView(0);
        if (globalThis['__MAIN_THREAD__']) __CreateText(0);
        const self = {};
        self['__CreateImage'](0);
      `),
    ).toEqual([]);
  });

  it('finds one in a function called where it is defined', () => {
    expect(find(`(() => { __CreateView(0); })();`)).toEqual(['__CreateView']);
    expect(find(`(function () { __CreateText(0); })();`)).toEqual([
      '__CreateText',
    ]);
  });

  it('finds one in a static field or block, which runs with the class', () => {
    expect(find(`class A { static view = __CreateView(0); }`)).toEqual([
      '__CreateView',
    ]);
    expect(find(`class A { static { __CreateText(0); } }`)).toEqual([
      '__CreateText',
    ]);
  });

  it("finds one in the branch of a condition that isn't the thread's", () => {
    expect(find(`if (ready) __CreateView(0);`)).toEqual(['__CreateView']);
    expect(find(`if (!__MAIN_THREAD__) __CreateView(0);`)).toEqual([
      '__CreateView',
    ]);
    expect(find(`if (__MAIN_THREAD__) {} else { __CreateText(0); }`)).toEqual([
      '__CreateText',
    ]);
  });

  it('finds one in the arguments of a function called where it is defined', () => {
    expect(find(`((view) => view)(__CreateView(0));`)).toEqual([
      '__CreateView',
    ]);
  });

  it('finds one in the default of a parameter a function called where it is defined leaves out', () => {
    expect(
      find(`
        ((view = __CreateView(0)) => view)();
        (function (view, text = __CreateText(0)) {})(1);
        (function (view = __CreateImage(0)) {})(1);
        ((...views) => views)(__GetPageElement());
        ((view = __AppendElement()) => view)(...views);
      `),
    ).toEqual(['__CreateView', '__CreateText', '__GetPageElement']);
  });

  it('finds one in the default of a parameter an inline call passes undefined', () => {
    expect(
      find(`
        ((view = __CreateView(0)) => view)(void 0);
        (function* (view = __CreateText(0)) {})(undefined);
        ((view, text = __CreateImage(0)) => view)(1, (void 0));
        ((view = __GetPageElement()) => view)(maybe);
        ((...views) => views)(...views, void 0);
      `),
    ).toEqual(['__CreateView', '__CreateText', '__CreateImage']);
    expect(
      find(`
        const undefined = make();
        ((view = __CreateView(0)) => view)(undefined);
      `),
    ).toEqual([]);
  });

  it("leaves out the body of a generator called where it's defined, which waits for next()", () => {
    expect(
      find(`
        const views = (function* (view = __CreateView(0)) { __CreateText(0); })();
      `),
    ).toEqual(['__CreateView']);
  });

  it("finds one in a class's computed member name, which runs with the class", () => {
    expect(find(`class A { static ready; [__CreateView(0)]() {} }`)).toEqual([
      '__CreateView',
    ]);
  });

  it("finds one in an object literal method's computed key, which runs as the object is made", () => {
    expect(
      find(`
        const api = {
          [__CreateView(0)]() { __CreateImage(0); },
          get [__CreateText(0)]() { return 1; },
          __GetPageElement() {},
        };
      `),
    ).toEqual(['__CreateView', '__CreateText']);
  });

  it('finds one in the class a class extends, which runs with the class', () => {
    expect(find(`class A extends base(__GetPageElement()) {}`)).toEqual([
      '__GetPageElement',
    ]);
  });

  it('reads a main-thread guard through && and ||', () => {
    expect(
      find(`
        if (__MAIN_THREAD__ && ready) __CreateView(0);
        if (ready && (__MAIN_THREAD__ && other)) __CreateText(0);
        if (!__MAIN_THREAD__ && ready) {} else { __CreateImage(0); }
        if (__MAIN_THREAD__ || __MAIN_THREAD__) __GetPageElement();
        if (!__MAIN_THREAD__ || ready) {} else { __AppendElement(); }
      `),
    ).toEqual(['__CreateImage']);
    expect(find(`if (__MAIN_THREAD__ || ready) __CreateView(0);`)).toEqual([
      '__CreateView',
    ]);
    expect(find(`if (ready && other) __CreateView(0);`)).toEqual([
      '__CreateView',
    ]);
  });

  it('leaves out a branch its condition rules out', () => {
    expect(
      find(`
        if (false) __CreateView(0);
        if (true) {} else { __CreateText(0); }
        true || __CreateImage(0);
        !true && __GetPageElement();
      `),
    ).toEqual([]);
    expect(
      find(`
        if (true) __CreateView(0);
        if (false || ready) __CreateText(0);
      `),
    ).toEqual(['__CreateView', '__CreateText']);
  });

  it('reads a condition by its negations', () => {
    expect(find(`if (!!__MAIN_THREAD__) __CreateView(0);`)).toEqual([]);
    expect(find(`if (!ready) __CreateText(0);`)).toEqual(['__CreateText']);
  });

  it("leaves out a function's body, which runs only when it's called", () => {
    expect(
      find(`
        function draw() { __CreateView(0); }
        const text = () => __CreateText(0);
        class A {
          field = __CreateImage(0);
          constructor() { __AppendElement(a, b); }
          render() { __FlushElementTree(); }
          get page() { return __GetPageElement(); }
        }
      `),
    ).toEqual([]);
  });

  it('leaves out the branches that run only on the main thread', () => {
    expect(
      find(`
        if (__MAIN_THREAD__) { __CreateView(0); }
        if (globalThis.__MAIN_THREAD__) __CreateText(0);
        if (!__MAIN_THREAD__) {} else { __CreateImage(0); }
        const page = __MAIN_THREAD__ ? __GetPageElement() : undefined;
        __MAIN_THREAD__ && __FlushElementTree();
        !__MAIN_THREAD__ || __AppendElement(a, b);
      `),
    ).toEqual([]);
  });

  it('leaves out typeof, and the code it guards', () => {
    expect(
      find(`
        const has = typeof __CreateView === 'function';
        if (typeof __CreateText === 'function') __CreateText(0);
        typeof __FlushElementTree !== 'undefined' && __FlushElementTree();
      `),
    ).toEqual([]);
  });

  it('finds one in what typeof has to work out first', () => {
    expect(
      find(
        `const kind = typeof __CreateView(0), other = typeof (__CreateText);`,
      ),
    ).toEqual(['__CreateView']);
  });

  it("counts a guard's typeof only for the global it checks", () => {
    expect(
      find(`if (typeof __CreateText === 'function') __CreateView(0);`),
    ).toEqual(['__CreateView']);
  });

  it("doesn't take a guard on a name the module declares for the global or the flag", () => {
    expect(
      find(`
        const self = { __CreateView() {} };
        if (typeof self.__CreateView === 'function') __CreateView(0);
        ((__MAIN_THREAD__) => { if (__MAIN_THREAD__) __CreateText(0); })(true);
      `),
    ).toEqual(['__CreateView', '__CreateText']);
    expect(
      find(`if (typeof self.__CreateView === 'function') __CreateView(0);`),
    ).toEqual([]);
  });

  it("keeps a guard outside a function called where it's defined that declares the same name", () => {
    expect(
      find(`
        if (__MAIN_THREAD__) __CreateView(0);
        ((__MAIN_THREAD__) => { if (__MAIN_THREAD__) __CreateText(0); })(true);
        (function (self) { return self.__CreateImage; })(make());
        if (typeof self.__GetPageElement === 'function') __GetPageElement();
      `),
    ).toEqual(['__CreateText']);
    expect(
      find(
        `((__MAIN_THREAD__) => __MAIN_THREAD__)(__MAIN_THREAD__ && __CreateView(0));`,
      ),
    ).toEqual([]);
  });

  it('leaves out the branch that runs where a typeof check found it there', () => {
    expect(
      find(`
        if (typeof __CreateView !== 'function') {} else { __CreateView(0); }
        typeof __CreateText !== 'function' || __CreateText(0);
        'function' === typeof __CreateImage && __CreateImage(0);
        typeof __GetPageElement === 'undefined' ? null : __GetPageElement();
        if (typeof __AppendElement == 'function' && ready) __AppendElement();
      `),
    ).toEqual([]);
  });

  it("keeps a typeof check's finding when the other alternative is main-thread only", () => {
    expect(
      find(`
        if (__MAIN_THREAD__ || typeof __CreateView === 'function') __CreateView(0);
        if (typeof __CreateText !== 'function' && !__MAIN_THREAD__) {} else { __CreateText(0); }
      `),
    ).toEqual([]);
  });

  it("finds one in the branch that runs where a typeof check didn't find it", () => {
    expect(
      find(`
        if (typeof __CreateView === 'undefined') __CreateView(0);
        typeof __CreateText === 'function' || __CreateText(0);
        if (typeof __CreateImage === 'function' || ready) __CreateImage(0);
        if (typeof __GetPageElement === kind) __GetPageElement();
        if (typeof __AppendElement < 'function') __AppendElement();
      `),
    ).toEqual([
      '__CreateView',
      '__CreateText',
      '__CreateImage',
      '__GetPageElement',
      '__AppendElement',
    ]);
  });

  it('leaves out a name the module declares itself', () => {
    expect(
      find(`
        const __CreateView = () => {};
        __CreateView(0);
        import { __CreateText } from './elements';
        __CreateText(0);
      `),
    ).toEqual([]);
  });

  it('leaves out a name declared where its reads are, or a global object the module declares', () => {
    expect(
      find(`
        ((__CreateView) => __CreateView(0))(make);
        (function __CreateText() { __CreateText(0); })();
        function __CreateImage() {}
        __CreateImage(0);
        try {} catch (__GetPageElement) { __GetPageElement(); }
        const self = { __AppendElement() {} };
        self.__AppendElement();
      `),
    ).toEqual([]);
  });

  it("finds one that a name declared in a function that runs later doesn't hide", () => {
    expect(
      find(`
        export function draw(__CreateView) { return __CreateView; }
        const later = () => { const __CreateText = make(); };
        class A { method(__CreateImage) {} }
        __CreateView(0);
        __CreateText(0);
        __CreateImage(0);
      `),
    ).toEqual(['__CreateView', '__CreateText', '__CreateImage']);
  });

  it("leaves out names that aren't reads of the global", () => {
    expect(
      find(`
        element.__CreateView(0);
        const api = { __CreateText: 1 };
        export { api as __CreateImage };
        const flags = { __DEV__: true, __MAIN_THREAD__: false };
        const { __CreateText: createText, __GetPageElement } = api;
        const methods = { __AppendElement() {} };
      `),
    ).toEqual([]);
  });

  it('counts a shorthand property, which reads the global', () => {
    expect(find(`const api = { __CreateView };`)).toEqual(['__CreateView']);
  });

  it('leaves out other names that start with two underscores', () => {
    expect(find(`__webpack_require__(1); __DEV__; __Unknown();`)).toEqual([]);
  });
});

describe('MAIN_THREAD_GLOBALS', () => {
  it("has every element function the runtime declares (packages/runtime's types/lynx.ts)", () => {
    const declarations = fs.readFileSync(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../runtime/src/lib/types/lynx.ts',
      ),
      'utf8',
    );
    const declared = [
      ...declarations.matchAll(/^\s*function (__[A-Z]\w*)\s*[(<]/gm),
    ].map((match) => match[1]!);
    expect(declared.length).toBeGreaterThan(50);
    expect(declared.filter((name) => !MAIN_THREAD_GLOBALS.has(name))).toEqual(
      [],
    );
  });
});

describe('createBackgroundGlobalsCollector', () => {
  it('keeps what each module reads, and forgets it when a rebuild drops it', () => {
    const collector = createBackgroundGlobalsCollector();
    collector.record('/app/src/element.ts', `__CreateView(0);`);
    expect(collector.globalsIn('/app/src/element.ts')).toEqual([
      '__CreateView',
    ]);

    collector.record(
      '/app/src/element.ts',
      `export const draw = () => __CreateView(0);`,
    );
    expect(collector.globalsIn('/app/src/element.ts')).toEqual([]);
  });

  it("leaves out AngularLynx's own packages, which check the thread", () => {
    const collector = createBackgroundGlobalsCollector();
    const runtime =
      '/app/node_modules/@blotch/angular-lynx/fesm2022/blotch-angular-lynx.mjs';
    collector.record(runtime, `__CreateView(0);`);
    expect(collector.globalsIn(runtime)).toEqual([]);
  });
});

describe('backgroundGlobalsMessage', () => {
  it('names the file, the globals and the background module that imports it', () => {
    expect(
      backgroundGlobalsMessage(
        '/app/src/element.ts',
        ['__CreateView', '__AppendElement'],
        '/app/src/sync.ts',
        '/app',
      ),
    ).toBe(
      "src/element.ts uses __CreateView, __AppendElement at module level, which only exists on the main thread, but the background thread loads it, as src/sync.ts imports it and calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level. It's missing there, so the file can throw as it loads, and then the background functions and main-thread refs that depend on it aren't there. Call it from a function the main thread runs, or behind if (__MAIN_THREAD__).",
    );
  });

  it('says so when the file is a background module itself', () => {
    expect(
      backgroundGlobalsMessage(
        '/app/src/sync.ts',
        ['__CreateView'],
        '/app/src/sync.ts',
        '/app',
      ),
    ).toContain(
      'src/sync.ts uses __CreateView at module level, which only exists on the main thread, but the background thread loads it, as it calls backgroundFn()',
    );
  });

  it("says why in general when it doesn't know the module", () => {
    expect(
      backgroundGlobalsMessage(
        '/app/src/element.ts',
        ['__CreateView'],
        undefined,
        '/app',
      ),
    ).toContain(
      'as a file that calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level imports it',
    );
  });
});

type Module = {
  nameForCondition(): string | null | undefined;
  readonly layer?: string | null;
};

const runPlugin = (
  modules: Module[],
  {
    cache = undefined as unknown,
    issuers = new Map<Module, Module>(),
    backgroundModules = new Set<string>(),
    collector = createBackgroundGlobalsCollector(),
  } = {},
) => {
  let finishModules: ((modules: Module[]) => void) | undefined;
  const compilation = {
    warnings: [] as Error[],
    moduleGraph: { getIssuer: (module: Module) => issuers.get(module) ?? null },
    hooks: {
      finishModules: {
        tap: (_: string, fn: (modules: Module[]) => void) => {
          finishModules = fn;
        },
      },
    },
  };
  const compiler = {
    options: { cache },
    hooks: {
      thisCompilation: {
        tap: (_: string, fn: (c: typeof compilation) => void) =>
          fn(compilation),
      },
    },
  };
  new BackgroundGlobalsPlugin({
    collector,
    backgroundEntries: {
      isBackgroundModule: (file) => backgroundModules.has(file),
    },
    rootPath: '/app',
  }).apply(compiler as never);
  finishModules?.(modules);
  return compilation;
};

const module = (file: string, layer = 'background'): Module => ({
  nameForCondition: () => file,
  layer,
});

describe('BackgroundGlobalsPlugin', () => {
  const collector = createBackgroundGlobalsCollector();
  collector.record('/app/src/element.ts', `__CreateView(0);`);

  it('warns about a background module that reads one, naming the module that imports it', () => {
    const element = module('/app/src/element.ts');
    const helper = module('/app/src/helper.ts');
    const sync = module('/app/src/sync.ts');
    const { warnings } = runPlugin([sync, helper, element], {
      collector,
      issuers: new Map([
        [element, helper],
        [helper, sync],
      ]),
      backgroundModules: new Set(['/app/src/sync.ts']),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.name).toBe('BackgroundGlobalsWarning');
    expect(warnings[0]?.message).toContain(
      'src/element.ts uses __CreateView at module level',
    );
    expect(warnings[0]?.message).toContain('as src/sync.ts imports it');
  });

  it('says why in general when no background module imports it', () => {
    const { warnings } = runPlugin([module('/app/src/element.ts')], {
      collector,
    });
    expect(warnings[0]?.message).toContain(
      'as a file that calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level imports it',
    );
  });

  it("leaves the main thread's copy alone, which has them", () => {
    const { warnings } = runPlugin([module('/app/src/element.ts', 'main')], {
      collector,
    });
    expect(warnings).toEqual([]);
  });

  it('reports nothing with the persistent cache, which hides modules from it', () => {
    const { warnings } = runPlugin([module('/app/src/element.ts')], {
      collector,
      cache: { type: 'persistent' },
    });
    expect(warnings).toEqual([]);
  });
});

describe('applyBackgroundGlobalsCheck', () => {
  it('adds the plugin to the lynx environment alone', () => {
    let modify:
      | ((chain: unknown, utils: { environment: { name: string } }) => void)
      | undefined;
    const backgroundEntries = { isBackgroundModule: () => false };
    applyBackgroundGlobalsCheck(
      {
        modifyBundlerChain: (fn: never) => (modify = fn),
        context: { rootPath: '/app' },
      } as never,
      { collector: createBackgroundGlobalsCollector(), backgroundEntries },
    );
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    modify!(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    modify!(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(BackgroundGlobalsPlugin, [
      expect.objectContaining({ backgroundEntries, rootPath: '/app' }),
    ]);
  });
});
