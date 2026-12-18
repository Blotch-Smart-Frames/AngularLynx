import { describe, expect, it, vi } from 'vitest';
import * as ts from 'typescript';
import {
  allowCallTimePatterns,
  applyScriptChecks,
  createScriptProblemCollector,
  findPropertyEscapePatterns,
  resolveScriptChecks,
  resolveScriptChecksAllow,
  scriptCheckMessages,
  ScriptChecksPlugin,
  staleAllowEntries,
  unusedAllowMessage,
  type ScriptChecksAllowEntry,
} from './script-checks.js';

/**
 * The text of each message {@link scriptCheckMessages} gives.
 */
const messagesOf = (
  ...args: Parameters<typeof scriptCheckMessages>
): string[] => scriptCheckMessages(...args).map(({ message }) => message);

/**
 * The escapes `code` passes to RegExp in a string, with `?` when unsure.
 */
const found = (code: string): string[] =>
  findPropertyEscapePatterns(code, '/app/src/app.ts').map(
    ({ escape, flagsKnown, exportedAs }) =>
      `${exportedAs ? `${exportedAs}: ` : ''}${escape}${flagsKnown ? '' : '?'}`,
  );

/**
 * The CPU time this process has spent, in milliseconds. Wall time also
 * counts the turns a step waits for a core when a busy runner shares its
 * cores among more processes than it has, and those waits fall unevenly: a
 * short step can finish within one turn, a longer one waits through several,
 * and how many depends on what else runs at that moment. Even compared with
 * parsing, a linear read's growth in wall time reached 6.2 on CI's runner,
 * and 4.6 on a laptop with ten busy processes for each core, where in CPU
 * time the same reads stayed between 0.6 and 1.8. Vitest's default pool runs
 * one test file at a time in each of its processes, so the process's time is
 * this file's. It isn't the thread's own time (`process.threadCpuUsage()`):
 * Linux brings that up to date only on its scheduler's tick, a millisecond or
 * more, longer than the smallest parse here takes, where it brings the
 * process's up to date for the thread asking.
 */
const cpuTime = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/**
 * How much faster `read`'s time grows than parsing's, from what `make`
 * writes at `size` to 20 × `size`. Each is timed in {@link cpuTime} as the
 * least of five runs at each size, after one to warm up, the runs taking
 * turns, with the text written before the clock starts. Parsing is the
 * check's first step and is linear, so a machine that slows the larger text
 * (coverage, caches it outgrows) slows both alike: work in step with the
 * text grows as parsing does, about 1, and work in step with its square
 * about 20 times as fast.
 */
const growth = (
  make: (size: number) => string,
  size: number,
  read: (code: string) => unknown = found,
): number => {
  const parse = (code: string): unknown =>
    ts.createSourceFile('/app/src/app.ts', code, ts.ScriptTarget.Latest, true);
  const time = (step: (code: string) => unknown, code: string): number => {
    const start = cpuTime();
    step(code);
    return cpuTime() - start;
  };
  const small = make(size);
  const large = make(20 * size);
  const fastest = { read: [Infinity, Infinity], parse: [Infinity, Infinity] };
  for (let run = 0; run < 6; run += 1) {
    for (const [index, code] of [small, large].entries()) {
      for (const [name, step] of [
        ['read', read],
        ['parse', parse],
      ] as const) {
        const taken = time(step, code);
        // The first run of each warms it up.
        if (run > 0)
          fastest[name][index] = Math.min(fastest[name][index]!, taken);
      }
    }
  }
  // A clock that moves in steps longer than a step takes reads that step as
  // 0: Windows brings a process's times up to date only on its scheduler's
  // tick, about 15.6 ms. A parse read as 0 would make the growth 0, which
  // passes any read, quadratic too, so the test fails instead of passing
  // what it couldn't measure.
  if ([...fastest.read, ...fastest.parse].some((taken) => !(taken > 0)))
    throw new Error(
      `growth() needs a clock that times each step, but read a step as 0 ms: ${JSON.stringify(fastest)}`,
    );
  const ratio = ([atSmall, atLarge]: number[]): number => atLarge! / atSmall!;
  return ratio(fastest.read) / ratio(fastest.parse);
};

/**
 * The most {@link growth} a check in step with its text may show: five
 * times the 1 of linear work, and a quarter of the 20 of quadratic work.
 */
const LINEAR = 5;

/**
 * The options of a test that measures {@link growth}. Its six runs read and
 * parse the text at both sizes, which takes about half a second on a laptop
 * and has taken nine on CI's runner, where coverage slows the check and the
 * other packages' tests share the cores: more than Vitest's default of five.
 * Smaller texts would let timer noise blur linear and quadratic, so the test
 * gets the time instead.
 */
const GROWTH = { timeout: 30_000 };

describe('resolveScriptChecks', () => {
  it("is 'warning' unless something says otherwise", () => {
    expect(resolveScriptChecks(undefined, undefined)).toBe('warning');
    expect(resolveScriptChecks(undefined, {})).toBe('warning');
  });

  it("takes angular.json's build option", () => {
    expect(resolveScriptChecks(undefined, { scriptChecks: 'error' })).toBe(
      'error',
    );
    expect(resolveScriptChecks(undefined, { scriptChecks: 'off' })).toBe('off');
  });

  it("lets the plugin's own option win", () => {
    expect(resolveScriptChecks('off', { scriptChecks: 'error' })).toBe('off');
  });

  it('refuses any other value', () => {
    expect(() => resolveScriptChecks('loud' as never, undefined)).toThrow(
      "pluginAngularLynx(): scriptChecks must be 'warning', 'error' or 'off', not \"loud\".",
    );
  });
});

describe('findPropertyEscapePatterns', () => {
  it('finds a property escape in a string given to new RegExp() with the u flag', () => {
    expect(found(String.raw`new RegExp('^\\p{L}+$', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
    expect(found(String.raw`RegExp("\\P{Script=Greek}", "gu");`)).toEqual([
      String.raw`\P{Script=Greek}`,
    ]);
  });

  it('finds one given the v flag', () => {
    expect(found(String.raw`new RegExp('[\\p{L}--a]', 'v');`)).toEqual([
      String.raw`\p{L}`,
    ]);
  });

  it('finds each escape once', () => {
    expect(
      found(String.raw`new RegExp('[\\p{L}\\p{Nd}]\\p{L}', 'u');`),
    ).toEqual([String.raw`\p{L}`, String.raw`\p{Nd}`]);
  });

  it('reads template strings, String.raw and strings joined with +', () => {
    expect(found('new RegExp(`^\\\\p{Lu}${rest}`, "u");')).toEqual([
      String.raw`\p{Lu}`,
    ]);
    expect(found('new RegExp(String.raw`\\p{N}`, "u");')).toEqual([
      String.raw`\p{N}`,
    ]);
    expect(
      found(String.raw`new RegExp('^' + ('\\p{Lu}' + rest), 'u');`),
    ).toEqual([String.raw`\p{Lu}`]);
  });

  it('follows a const the module declares', () => {
    expect(
      found(String.raw`const WORD = '\\p{L}+'; new RegExp(WORD, 'u');`),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('finds RegExp reached through the global object', () => {
    expect(found(String.raw`new globalThis.RegExp('\\p{L}', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
  });

  it('is unsure when it can’t read the flags', () => {
    expect(found(String.raw`new RegExp('\\p{L}', flags);`)).toEqual([
      String.raw`\p{L}?`,
    ]);
  });

  it('leaves out a pattern without the u or v flag, where \\p is a plain p', () => {
    expect(found(String.raw`new RegExp('\\p{L}');`)).toEqual([]);
    expect(found(String.raw`new RegExp('\\p{L}', 'g');`)).toEqual([]);
  });

  it('leaves out an escaped backslash before p', () => {
    expect(found(String.raw`new RegExp('\\\\p{L}', 'u');`)).toEqual([]);
  });

  it('leaves out regex literals, which the build spells out, and a literal’s source', () => {
    expect(
      found(String.raw`new RegExp(/\p{L}/u, 'g'); /\p{L}/u.test(s);`),
    ).toEqual([]);
    expect(found(String.raw`new RegExp(/\p{L}/u.source + '+', 'u');`)).toEqual(
      [],
    );
  });

  it('leaves out a property escape in a string that never reaches RegExp', () => {
    expect(found(String.raw`const table = { alpha: '\\p{L}' };`)).toEqual([]);
  });

  it('names a string the module exports, which another module may give to RegExp', () => {
    expect(found(String.raw`export const NAME = '^[\\p{L}\\p{M}]+$';`)).toEqual(
      [String.raw`NAME: \p{L}?`, String.raw`NAME: \p{M}?`],
    );
    expect(
      found(
        String.raw`const WORD = '\\P{L}'; export { WORD as NOT_A_LETTER };`,
      ),
    ).toEqual([String.raw`NOT_A_LETTER: \P{L}?`]);
  });

  it('names an exported string once when the module also gives it to RegExp', () => {
    expect(
      found(String.raw`export const WORD = '\\p{L}'; new RegExp(WORD, 'u');`),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('leaves out a string in an exported object, or one the module keeps to itself', () => {
    expect(
      found(String.raw`export const grammar = { match: '\\p{L}' };`),
    ).toEqual([]);
    expect(found(String.raw`const LOCAL = '\\p{L}';`)).toEqual([]);
    expect(found(String.raw`export let NAME = '\\p{L}';`)).toEqual([]);
  });

  it('leaves out a const the module declares again, which it can’t follow', () => {
    expect(
      found(
        String.raw`const P = '\\p{L}'; { const P = 'a'; new RegExp(P, 'u'); }`,
      ),
    ).toEqual([]);
  });
});

describe('createScriptProblemCollector', () => {
  it('gathers each bundled module’s escapes with the threads whose copy has them', () => {
    const collector = createScriptProblemCollector();
    const code = String.raw`new RegExp('\\p{L}', 'u');`;
    collector.record('/app/src/slug.ts', 'main', code);
    collector.record('/app/src/slug.ts', 'background', code);
    collector.record('/app/src/other.ts', 'main', code);
    expect(
      collector.problemsIn([
        { file: '/app/src/slug.ts', layer: 'main' },
        { file: '/app/src/slug.ts', layer: 'background' },
      ]),
    ).toEqual([
      {
        file: '/app/src/slug.ts',
        layers: ['main', 'background'],
        patterns: [{ escape: String.raw`\p{L}`, flagsKnown: true }],
      },
    ]);
  });

  it('replaces what a module said when it’s recorded again on its thread', () => {
    const collector = createScriptProblemCollector();
    collector.record(
      '/app/src/slug.ts',
      'main',
      String.raw`new RegExp('\\p{L}', 'u');`,
    );
    collector.record('/app/src/slug.ts', 'main', `/\\p{L}/u;`);
    expect(
      collector.problemsIn([{ file: '/app/src/slug.ts', layer: 'main' }]),
    ).toEqual([]);
  });
});

describe('scriptCheckMessages', () => {
  const pattern = { escape: String.raw`\p{L}`, flagsKnown: true };

  it('names the file, the escape, the thread and the fix', () => {
    const [message] = messagesOf(
      [{ file: '/app/src/slug.ts', layers: ['main'], patterns: [pattern] }],
      '/app',
    );
    expect(message).toContain('src/slug.ts');
    expect(message).toContain(String.raw`\p{L}`);
    expect(message).toContain('on the main thread');
    expect(message).toContain('SyntaxError');
    expect(message).toContain(String.raw`/\p{L}/u.source`);
    expect(message).toContain('"scriptChecks": "off"');
  });

  it('says both threads, and may when it can’t read the flags', () => {
    const [message] = messagesOf(
      [
        {
          file: '/app/src/slug.ts',
          layers: ['main', 'background'],
          patterns: [{ ...pattern, flagsKnown: false }],
        },
      ],
      '/app',
    );
    expect(message).toContain('on both threads');
    expect(message).toContain('if its flags include u');
  });

  it('names an exported string, which may reach RegExp in another module', () => {
    const [message] = messagesOf(
      [
        {
          file: '/app/src/patterns.ts',
          layers: ['main'],
          patterns: [
            {
              escape: String.raw`\p{L}`,
              flagsKnown: false,
              exportedAs: 'NAME',
            },
            {
              escape: String.raw`\p{M}`,
              flagsKnown: false,
              exportedAs: 'NAME',
            },
          ],
        },
      ],
      '/app',
    );
    expect(message).toContain(
      String.raw`exports NAME, a string holding \p{L}, \p{M}`,
    );
    expect(message).toContain(
      'if a module gives it to RegExp with the u or v flag',
    );
  });

  it('says who can fix a package’s code', () => {
    const [message] = messagesOf(
      [
        {
          file: '/app/node_modules/slugify/index.js',
          layers: ['background'],
          patterns: [pattern],
        },
      ],
      '/app',
    );
    expect(message).toContain('node_modules/slugify/index.js');
    expect(message).toContain('on the background thread');
    expect(message).toContain('slugify');
    expect(message).toContain('authors');
  });
});

type Module = {
  nameForCondition(): string | undefined;
  layer?: string;
};

const runPlugin = (
  modules: Module[],
  {
    level = 'warning' as 'warning' | 'error',
    cache = undefined as unknown,
    collector = createScriptProblemCollector(),
    allow = [] as readonly ScriptChecksAllowEntry[],
  } = {},
) => {
  let finishModules: ((modules: Module[]) => void) | undefined;
  const compilation = {
    errors: [] as Error[],
    warnings: [] as Error[],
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
  new ScriptChecksPlugin({
    collector,
    level,
    rootPath: '/app',
    allow: resolveScriptChecksAllow(allow, undefined),
  }).apply(compiler as never);
  finishModules?.(modules);
  return compilation;
};

const module = (file: string, layer = 'main'): Module => ({
  nameForCondition: () => file,
  layer,
});

describe('ScriptChecksPlugin', () => {
  const collector = createScriptProblemCollector();
  collector.record(
    '/app/src/slug.ts',
    'background',
    String.raw`new RegExp('\\p{L}', 'u');`,
  );

  it('warns about the bundle’s modules', () => {
    const { warnings, errors } = runPlugin(
      [module('/app/src/slug.ts', 'background')],
      { collector },
    );
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.name).toBe('ScriptCheckWarning');
    expect(warnings[0]?.message).toContain('on the background thread');
  });

  it("fails the build with 'error'", () => {
    const { warnings, errors } = runPlugin(
      [module('/app/src/slug.ts', 'background')],
      { collector, level: 'error' },
    );
    expect(warnings).toEqual([]);
    expect(errors[0]?.name).toBe('ScriptCheckError');
  });

  it('leaves out a module rspack didn’t bundle, or bundled as a stylesheet', () => {
    const { warnings } = runPlugin(
      [
        module('/app/src/slug.ts'),
        module('/app/src/other.ts', 'background'),
        { nameForCondition: () => undefined },
      ],
      { collector },
    );
    expect(warnings).toEqual([]);
  });

  it('says nothing with rspack’s persistent cache, whose modules aren’t transformed again', () => {
    const { warnings } = runPlugin([module('/app/src/slug.ts', 'background')], {
      collector,
      cache: { type: 'persistent' },
    });
    expect(warnings).toEqual([]);
  });
});

describe('applyScriptChecks', () => {
  it('adds the plugin to the lynx environment alone', () => {
    let modify:
      | ((chain: unknown, utils: { environment: { name: string } }) => void)
      | undefined;
    applyScriptChecks(
      {
        modifyBundlerChain: (fn: never) => (modify = fn),
        context: { rootPath: '/app' },
      } as never,
      {
        level: 'warning',
        collector: createScriptProblemCollector(),
        allow: [{ module: 'zod/v4/core/regexes.js', optional: true }],
      },
    );
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    modify!(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    modify!(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(ScriptChecksPlugin, [
      expect.objectContaining({
        level: 'warning',
        rootPath: '/app',
        allow: [{ module: 'zod/v4/core/regexes.js', optional: true }],
      }),
    ]);
  });
});

describe('findPropertyEscapePatterns, in the corners', () => {
  it('reads through TypeScript’s as and !', () => {
    expect(
      found(String.raw`new RegExp(('\\p{L}' as string)!, 'u' as const);`),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('reads String.raw with substitutions', () => {
    expect(found('new RegExp(String.raw`^\\p{L}${rest}\\p{N}`, "u");')).toEqual(
      [String.raw`\p{L}`, String.raw`\p{N}`],
    );
  });

  it('leaves out a RegExp that isn’t the global one, and other tags', () => {
    expect(found(String.raw`new lib.RegExp('\\p{L}', 'u');`)).toEqual([]);
    expect(found(String.raw`new globalThis.Other('\\p{L}', 'u');`)).toEqual([]);
    expect(found('new RegExp(tag`\\\\p{L}`, "u");')).toEqual([]);
    expect(found('new RegExp(other.raw`\\p{L}`, "u");')).toEqual([]);
  });

  it('reads no text from other operators, unknown names, or a const that names itself', () => {
    expect(found(String.raw`new RegExp('\\p{L}' || p, 'u');`)).toEqual([]);
    expect(found(String.raw`new RegExp(unknown, 'u'); x = '\\p{L}';`)).toEqual(
      [],
    );
    expect(
      found(String.raw`const P = '\\p{L}' + P; new RegExp(P, 'u');`),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('reads flags a const holds', () => {
    expect(found(String.raw`const F = 'gu'; new RegExp('\\p{L}', F);`)).toEqual(
      [String.raw`\p{L}`],
    );
    expect(found(String.raw`const F = 'g'; new RegExp('\\p{L}', F);`)).toEqual(
      [],
    );
  });

  it('counts an escape as known once any call gives it known flags', () => {
    expect(
      found(
        String.raw`new RegExp('\\p{L}', f); new RegExp('\\p{L}', 'u'); new RegExp('\\p{L}', g);`,
      ),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('leaves out a catch clause’s name, which isn’t a const', () => {
    expect(
      found(
        String.raw`const P = '\\p{L}'; try {} catch (P) { new RegExp(P, 'u'); }`,
      ),
    ).toEqual([]);
  });

  it('leaves out exports it can’t read: a let, a pattern, another module’s', () => {
    expect(found(String.raw`let L = '\\p{L}'; export { L };`)).toEqual([]);
    expect(found(String.raw`export const { a } = { a: '\\p{L}' };`)).toEqual(
      [],
    );
    expect(
      found(
        String.raw`export { P } from './p'; export * from './q'; '\\p{L}';`,
      ),
    ).toEqual([]);
    expect(found(String.raw`export default '\\p{L}';`)).toEqual([]);
  });
});

describe('createScriptProblemCollector, in the corners', () => {
  it('keeps apart the threads whose copies differ, and a module met twice on one thread once', () => {
    const collector = createScriptProblemCollector();
    collector.record(
      '/app/src/a.ts',
      'main',
      String.raw`new RegExp('\\p{L}', f);`,
    );
    collector.record(
      '/app/src/a.ts',
      'background',
      String.raw`new RegExp('\\p{L}', 'u');`,
    );
    expect(
      collector.problemsIn([
        { file: '/app/src/a.ts', layer: 'main' },
        { file: '/app/src/a.ts', layer: 'main' },
        { file: '/app/src/a.ts', layer: 'background' },
        { file: '/app/src/a.ts', layer: 'main' },
      ]),
    ).toEqual([
      {
        file: '/app/src/a.ts',
        layers: ['main'],
        patterns: [{ escape: String.raw`\p{L}`, flagsKnown: false }],
      },
      {
        file: '/app/src/a.ts',
        layers: ['background'],
        patterns: [{ escape: String.raw`\p{L}`, flagsKnown: true }],
      },
    ]);
  });
});

describe('scriptCheckMessages, in the corners', () => {
  it('names calls and exports together, and a scoped package', () => {
    const [message] = messagesOf(
      [
        {
          file: '/app/node_modules/@scope/words/index.js',
          layers: ['main'],
          patterns: [
            { escape: String.raw`\p{L}`, flagsKnown: true },
            { escape: String.raw`\p{N}`, flagsKnown: false, exportedAs: 'NUM' },
          ],
        },
      ],
      '/app',
    );
    expect(message).toContain(
      String.raw`passes \p{L} to RegExp in a string and exports NUM, a string holding \p{N} on the main thread.`,
    );
    expect(message).toContain('so the call throws');
    expect(message).toContain("@scope/words's");
  });
});

describe('ScriptChecksPlugin, in the corners', () => {
  it('leaves out modules of other layers, and runs with a memory cache', () => {
    const collector = createScriptProblemCollector();
    collector.record(
      '/app/src/slug.ts',
      'main',
      String.raw`new RegExp('\\p{L}', 'u');`,
    );
    expect(
      runPlugin([{ nameForCondition: () => '/app/src/slug.ts' }], {
        collector,
        cache: { type: 'memory' },
      }).warnings,
    ).toEqual([]);
    expect(
      runPlugin([module('/app/src/slug.ts')], { collector, cache: true })
        .warnings,
    ).toHaveLength(1);
  });
});

describe('findPropertyEscapePatterns, before parsing', () => {
  it('parses only a module whose text can hold an escape, JavaScript as well', () => {
    expect(
      findPropertyEscapePatterns(`new RegExp('a', 'u');`, '/app/src/a.ts'),
    ).toEqual([]);
    expect(
      findPropertyEscapePatterns(
        String.raw`new RegExp('\\p{L}', 'u');`,
        '/app/node_modules/words/index.js',
      ),
    ).toEqual([{ escape: String.raw`\p{L}`, flagsKnown: true }]);
  });
});

describe('applyScriptChecks, off', () => {
  it("adds nothing with 'off'", () => {
    const modifyBundlerChain = vi.fn();
    applyScriptChecks(
      { modifyBundlerChain, context: { rootPath: '/app' } } as never,
      { level: 'off', collector: createScriptProblemCollector(), allow: [] },
    );
    expect(modifyBundlerChain).not.toHaveBeenCalled();
  });
});

describe('findPropertyEscapePatterns, as reviewed', () => {
  it('leaves a name to its nearest binding: a parameter or a destructured name isn’t the module’s const', () => {
    expect(
      found(
        String.raw`export const P = '\\p{L}'; export function safe(P) { return new RegExp(P, 'u'); }`,
      ),
    ).toEqual([String.raw`P: \p{L}?`]);
    expect(
      found(
        String.raw`const P = '\\p{L}'; const f = ({ P }) => new RegExp(P, 'u');`,
      ),
    ).toEqual([]);
    expect(
      found(
        String.raw`const P = '\\p{L}'; (function () {}); (class {}); const g = ({ a }) => a; new RegExp(P, 'u');`,
      ),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('reads a long chain of consts once each', () => {
    const chain = Array.from(
      { length: 40 },
      (_, i) => `const a${i + 1} = a${i} + a${i};`,
    ).join(' ');
    expect(
      found(
        String.raw`const a0 = '\\p{L}'; ` + chain + ` new RegExp(a40, 'u');`,
      ),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('is unsure of flags a const holds but can’t read all of', () => {
    expect(
      found(String.raw`const FLAGS = getFlags(); new RegExp('\\p{L}', FLAGS);`),
    ).toEqual([String.raw`\p{L}?`]);
    expect(found('new RegExp("\\\\p{L}", `g${more}`);')).toEqual([
      String.raw`\p{L}?`,
    ]);
    expect(found('new RegExp("\\\\p{L}", `${more}u`);')).toEqual([
      String.raw`\p{L}?`,
    ]);
  });

  it('finds an escape split across strings', () => {
    expect(
      found(
        String.raw`const head = '\\p'; const tail = '{L}'; new RegExp(head + tail, 'u');`,
      ),
    ).toEqual([String.raw`\p{L}`]);
  });
});

describe('findPropertyEscapePatterns, past long text', () => {
  /** `const a0 = 'a'; const a1 = a0 + a0; …`, so a16 is 65,536 characters. */
  const doubling = Array.from(
    { length: 16 },
    (_, i) => `const a${i + 1} = a${i} + a${i};`,
  ).join(' ');

  it('keeps an escape after a long text, and one split across a long text’s end', () => {
    expect(
      found(
        String.raw`const a0 = 'a'; ` +
          doubling +
          String.raw` new RegExp(a16 + '\\p{L}', 'u'); new RegExp(a16 + '\\p' + '{N}', 'u'); new RegExp('\\p{M}' + a16, 'u');`,
      ),
    ).toEqual([String.raw`\p{L}`, String.raw`\p{N}`, String.raw`\p{M}`]);
  });

  it('reads a backslash across a join: escaped, or the start of an escape', () => {
    // The comment makes the module worth parsing, so the join is what's tested.
    expect(
      found(String.raw`/* \p */ new RegExp('[\\\\' + 'p{L}]', 'u');`),
    ).toEqual([]);
    expect(found(String.raw`new RegExp('[\\p' + '{L}]', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
    expect(found(String.raw`new RegExp('[\\' + '\\p{L}]', 'u');`)).toEqual([]);
    expect(found(String.raw`new RegExp('[' + '\\p{L}]', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
  });
});

describe('findPropertyEscapePatterns, second review', () => {
  it('counts an escape only once its brace closes', () => {
    expect(found(String.raw`new RegExp('\\p{' + 'L}', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
    expect(found(String.raw`new RegExp('\\p{', 'u');`)).toEqual([]);
  });

  it('reads a backslash written as an escape of its own', () => {
    expect(found(String.raw`new RegExp('\x5cp{L}', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
    expect(found(String.raw`new RegExp('\u005cP{N}', 'u');`)).toEqual([
      String.raw`\P{N}`,
    ]);
  });

  it('reads String.raw’s literal parts each on its own, not its substitutions', () => {
    expect(found("new RegExp(String.raw`${'\\\\p{L}'.length}`, 'u');")).toEqual(
      [],
    );
    expect(found('new RegExp(String.raw`\\p${x}{L}`, "u");')).toEqual([]);
  });

  it('keeps an escape beside text it can’t read', () => {
    expect(found(String.raw`new RegExp(f() + '\\p{L}', 'u');`)).toEqual([
      String.raw`\p{L}`,
    ]);
  });

  it('names an export a call doesn’t read, even with the same escape', () => {
    expect(
      found(
        String.raw`export const WORD = '\\p{L}+'; new RegExp('\\p{L}', flags);`,
      ),
    ).toEqual([String.raw`\p{L}?`, String.raw`WORD: \p{L}?`]);
  });
});

describe('scriptCheckMessages, properties of strings', () => {
  it('says no regular expression with one runs on Lynx, rather than suggest a literal', () => {
    const [one] = messagesOf(
      [
        {
          file: '/app/src/emoji.ts',
          layers: ['main'],
          patterns: [{ escape: String.raw`\p{RGI_Emoji}`, flagsKnown: true }],
        },
      ],
      '/app',
    );
    expect(one).toContain(
      String.raw`\p{RGI_Emoji} matches strings of characters, which only the v flag allows`,
    );
    expect(one).toContain('no regular expression with it runs there');
    expect(one).not.toContain('regex literal');
    const [both] = messagesOf(
      [
        {
          file: '/app/src/emoji.ts',
          layers: ['main'],
          patterns: [
            { escape: String.raw`\p{L}`, flagsKnown: true },
            { escape: String.raw`\p{RGI_Emoji}`, flagsKnown: true },
            { escape: String.raw`\p{Basic_Emoji}`, flagsKnown: true },
          ],
        },
      ],
      '/app',
    );
    expect(both).toContain(String.raw`regex literal (/\p{L}/u)`);
    expect(both).toContain(
      String.raw`\p{RGI_Emoji}, \p{Basic_Emoji} match strings of characters`,
    );
    expect(both).toContain('no regular expression with them runs there');
  });
});

describe('findPropertyEscapePatterns, third review', () => {
  it('names an export whose escape the call that reads it makes literal', () => {
    expect(
      found(
        String.raw`export const P = '\\p{L}'; new RegExp('[\\' + P + ']', 'u');`,
      ),
    ).toEqual([String.raw`P: \p{L}?`]);
    expect(
      found(String.raw`export const P = '\\p{L}'; new RegExp(P, 'u');`),
    ).toEqual([String.raw`\p{L}`]);
  });

  it('reads many unclosed escapes in time linear in the text', GROWTH, () => {
    const unclosed = (size: number) =>
      `new RegExp('${String.raw`\\p{`.repeat(size)}', flags);`;
    expect(found(unclosed(25_000))).toEqual([]);
    expect(growth(unclosed, 5000)).toBeLessThan(LINEAR);
  });

  it('reads a template of many substitutions in linear time', GROWTH, () => {
    const template = (size: number) =>
      `new RegExp(String.raw\`\\p{Lu}${"${''}abcdefghijklmnopqrst".repeat(size)}\\p{N}\`, 'u');`;
    expect(found(template(1500))).toEqual([
      String.raw`\p{Lu}`,
      String.raw`\p{N}`,
    ]);
    expect(growth(template, 300)).toBeLessThan(LINEAR);
  });

  it('reads a long + chain in time linear in the text', GROWTH, () => {
    const chain = (size: number) =>
      `new RegExp('\\\\p' + ${Array.from({ length: size }, () => "'abcdefghij'").join(' + ')} + '{L}' + '\\\\p' + '{N}', 'u');`;
    expect(found(chain(500))).toEqual([String.raw`\p{N}`]);
    expect(growth(chain, 100)).toBeLessThan(LINEAR);
  });

  it('reads a chain of known and unknown parts as runs of known text', () => {
    expect(
      found(
        String.raw`new RegExp('\\p' + '{L}' + x + '\\p' + ('{N' + '}') + y + '\\p{Lu}', 'u');`,
      ),
    ).toEqual([String.raw`\p{L}`, String.raw`\p{N}`, String.raw`\p{Lu}`]);
  });

  it('leaves out an escape whose braces hold more than a property', () => {
    expect(found(String.raw`new RegExp('\\p{L M}', 'u');`)).toEqual([]);
  });
});

describe('findPropertyEscapePatterns, from the Cairn Stack', () => {
  it('reads a const a template names', () => {
    expect(
      found(
        "const LETTER = String.raw`\\p{L}`; new RegExp(`^${LETTER}+$`, 'u');",
      ),
    ).toEqual([String.raw`\p{L}`]);
    expect(
      found("const X = 'a'; new RegExp(String.raw`^[${X}\\p{Cc}]$`, 'u');"),
    ).toEqual([String.raw`\p{Cc}`]);
    // Split across a substitution it reads, and one it can't.
    expect(found("const P = '\\\\p'; new RegExp(`${P}{L}`, 'u');")).toEqual([
      String.raw`\p{L}`,
    ]);
    expect(found("new RegExp(`\\\\p${x}{L}`, 'u');")).toEqual([]);
  });

  it('marks a pattern built in a function as built when it’s called', () => {
    const patterns = (code: string) =>
      findPropertyEscapePatterns(code, '/app/src/app.ts');
    const call = { escape: String.raw`\p{L}`, flagsKnown: true, onCall: true };
    const load = { escape: String.raw`\p{L}`, flagsKnown: true };
    const regExp = String.raw`new RegExp('\\p{L}', 'u')`;
    expect(patterns(`function f() { return ${regExp}; }`)).toEqual([call]);
    expect(patterns(`const f = () => ${regExp};`)).toEqual([call]);
    expect(patterns(`class A { m() { ${regExp}; } }`)).toEqual([call]);
    expect(patterns(`class A { r = ${regExp}; }`)).toEqual([call]);
    expect(patterns(`class A { static r = ${regExp}; }`)).toEqual([load]);
    expect(patterns(`(() => ${regExp})();`)).toEqual([load]);
    // Calling a generator runs its parameters' defaults, though not its body.
    expect(patterns(`(function* (r = ${regExp}) {})();`)).toEqual([load]);
    expect(patterns(`function* g(r = ${regExp}) {}`)).toEqual([call]);
    expect(patterns(`((function () { ${regExp}; }))();`)).toEqual([load]);
    expect(patterns(`const r = ${regExp};`)).toEqual([load]);
    // Run where they're written, as the module loads.
    expect(patterns(`new (function () { ${regExp}; })();`)).toEqual([load]);
    expect(patterns(`new (class { r = ${regExp}; })();`)).toEqual([load]);
    expect(patterns(`new (class { constructor() { ${regExp}; } })();`)).toEqual(
      [load],
    );
    // Its methods run only when called, and a class only declared is not
    // created.
    expect(patterns(`new (class { m() { ${regExp}; } })();`)).toEqual([call]);
    expect(patterns(`(class { r = ${regExp}; });`)).toEqual([call]);
    // A callback an array method, Array.from or new Promise runs at once.
    for (const runs of [
      `[1].map(() => ${regExp});`,
      `new Set([1]).forEach((x) => { ${regExp}; });`,
      `const list = ['a']; const sorted = list.filter(Boolean); sorted.map(() => ${regExp});`,
      `Object.keys({}).map(() => ${regExp});`,
      `'a,b'.split(',').some(() => ${regExp});`,
      `\`a\`.replace('a', () => ${regExp}.source);`,
      `'a'.replace(/a/, () => ${regExp}.source);`,
      `Array.from([1], (() => ${regExp}));`,
      // An array literal spread in passes its elements in their places.
      `[1].map(...[() => ${regExp}]);`,
      `Array.from(...[[1], () => ${regExp}]);`,
      `new Promise(function () { ${regExp}; });`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    // One another call may keep for later counts as run when it's called.
    for (const kept of [
      `setTimeout(() => ${regExp});`,
      `z.lazy(() => ${regExp});`,
      `Other.from([1], () => ${regExp});`,
      `new Other(() => ${regExp});`,
      `[1].map(...[(x) => x, () => ${regExp}]);`,
      `[1].map(...xs, () => ${regExp});`,
      `[1].map(...[...xs, () => ${regExp}]);`,
      `map(() => ${regExp});`,
      // The method's name alone isn't enough: an object's own map may keep
      // the function for later.
      `const deferred = { map: (f) => setTimeout(f, 0) }; deferred.map(() => ${regExp});`,
      `items.map(() => ${regExp});`,
      `new Other().forEach(() => ${regExp});`,
      `Object.create(null).map(() => ${regExp});`,
      `Other.keys({}).map(() => ${regExp});`,
      `deferred.filter(Boolean).map(() => ${regExp});`,
      `(() => [])().map(() => ${regExp});`,
      `const a = a.map(Boolean); a.map(() => ${regExp});`,
      `const f = () => ${regExp};`,
      `function g() { [1].map(() => ${regExp}); }`,
      // A generator's body runs only when something iterates it.
      `[1].map(function* () { ${regExp}; });`,
      `(function* () { ${regExp}; })();`,
      // Only the callback's own place counts: map's second argument is its
      // this, Array.from's third, reduce's initial value and replace's first
      // aren't called.
      `[1].map((x) => x, () => ${regExp});`,
      `Array.from([1], (x) => x, () => ${regExp});`,
      `[1].reduce((a) => a, () => ${regExp});`,
      `'a'.replace(() => ${regExp}, 'b');`,
      `new Promise(() => {}, () => ${regExp});`,
      // A name Object has by inheritance isn't one of its own functions.
      `const constructor = { from: () => [1] }; constructor.from().map(() => ${regExp});`,
      `toString.call().map(() => ${regExp});`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
    expect(patterns(`class A { [${regExp}.source]() {} }`)).toEqual([load]);
    expect(
      patterns(`const o = { get [${regExp}.source]() { return 1; } };`),
    ).toEqual([load]);
    expect(patterns(`class A { @dec(${regExp}) m() {} }`)).toEqual([load]);
    // Inside a function called later, they run when it's called.
    expect(
      patterns(`function f() { new (function () { ${regExp}; })(); }`),
    ).toEqual([call]);
    expect(
      patterns(`function f() { class A { [${regExp}.source]() {} } }`),
    ).toEqual([call]);
    // An exported const only a function's call reads is still reported as
    // exported, which a load-time call would say instead.
    expect(
      patterns(
        "export const P = String.raw`\\p{L}`; export function make() { return new RegExp(P, 'u'); }",
      ),
    ).toEqual([
      call,
      { escape: String.raw`\p{L}`, flagsKnown: false, exportedAs: 'P' },
    ]);
    expect(
      patterns(
        "export const P = String.raw`\\p{L}`; export const r = new RegExp(P, 'u');",
      ),
    ).toEqual([load]);
    // Built as the module loads too: that one says it.
    expect(
      patterns(`const r = ${regExp}; function f() { return ${regExp}; }`),
    ).toEqual([load]);
  });
});

describe('ScriptChecksPlugin, for a pattern built when called', () => {
  // Zod's core: `export function emoji() { return new RegExp(_emoji, "u") }`.
  const collector = createScriptProblemCollector();
  collector.record(
    '/app/node_modules/zod/v4/core/regexes.js',
    'main',
    String.raw`const _emoji = '^\\p{Extended_Pictographic}$'; export function emoji() { return new RegExp(_emoji, "u"); } export const load = new RegExp('\\p{L}', 'u');`,
  );

  it("warns even at 'error', apart from one built as the module loads", () => {
    const { warnings, errors } = runPlugin(
      [module('/app/node_modules/zod/v4/core/regexes.js')],
      { collector, level: 'error' },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain(String.raw`passes \p{L} to RegExp`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.name).toBe('ScriptCheckWarning');
    expect(warnings[0]?.message).toContain(
      String.raw`passes \p{Extended_Pictographic} to RegExp in a string in a function on the main thread`,
    );
    expect(warnings[0]?.message).toContain(
      'when that function runs. The module itself loads, so this is a warning even with "scriptChecks": "error".',
    );
  });
});

describe('resolveScriptChecksAllow', () => {
  it('is empty unless something lists modules', () => {
    expect(resolveScriptChecksAllow(undefined, undefined)).toEqual([]);
    expect(resolveScriptChecksAllow(undefined, {})).toEqual([]);
  });

  it("takes angular.json's build option, and lets the plugin's own win", () => {
    const zod = ['zod/v4/core/regexes.js'];
    const resolved = resolveScriptChecksAllow(undefined, {
      scriptChecksAllow: zod,
    });
    // What it checked, as entries.
    expect(resolved).toEqual([
      { module: 'zod/v4/core/regexes.js', optional: false },
    ]);
    expect(resolveScriptChecksAllow([], { scriptChecksAllow: zod })).toEqual(
      [],
    );
  });

  it('refuses anything but an array of paths', () => {
    for (const value of [
      'zod/v4/core/regexes.js',
      [''],
      ['  '],
      [1],
      // A hole, alone or after a path.
      Object.assign([], { length: 1 }),
      Object.assign(['zod/v4/core/regexes.js'], { length: 2 }),
      // An iterator of its own that hides an entry.
      Object.assign([42], { *[Symbol.iterator]() {} }),
      {},
      null,
    ]) {
      expect(() => resolveScriptChecksAllow(value as never, undefined)).toThrow(
        `pluginAngularLynx(): scriptChecksAllow must be an array of module paths, such as ['zod/v4/core/regexes.js'], not ${JSON.stringify(value)}.`,
      );
    }
    // An explicit null from angular.json is checked, not taken as unset.
    expect(() =>
      resolveScriptChecksAllow(undefined, { scriptChecksAllow: null }),
    ).toThrow('not null.');
  });
});

describe('resolveScriptChecksAllow, with an entry object', () => {
  it('takes { module, optional } beside a path, optional only when it says so', () => {
    expect(
      resolveScriptChecksAllow(
        [
          'src/app/slug.ts',
          { module: 'zod/v4/core/regexes.js', optional: true },
          { module: 'src/words.ts' },
          { module: 'src/other.ts', optional: false },
        ],
        undefined,
      ),
    ).toEqual([
      { module: 'src/app/slug.ts', optional: false },
      { module: 'zod/v4/core/regexes.js', optional: true },
      { module: 'src/words.ts', optional: false },
      { module: 'src/other.ts', optional: false },
    ]);
    // From angular.json too.
    expect(
      resolveScriptChecksAllow(undefined, {
        scriptChecksAllow: [
          { module: 'zod/v4/core/regexes.js', optional: true },
        ],
      }),
    ).toEqual([{ module: 'zod/v4/core/regexes.js', optional: true }]);
  });

  it('names a key an entry doesn’t take', () => {
    // cspell:ignore optinal
    expect(() =>
      resolveScriptChecksAllow(
        [
          'src/app/slug.ts',
          { module: 'zod/v4/core/regexes.js', optinal: true },
        ] as never,
        undefined,
      ),
    ).toThrow(
      `pluginAngularLynx(): scriptChecksAllow[1] has "optinal", which an entry doesn't take: an entry is a module's path, or an object with "module" and, optionally, "optional", such as { module: 'zod/v4/core/regexes.js', optional: true }.`,
    );
  });

  it('needs a module, as a path with text', () => {
    for (const entry of [
      { optional: true },
      { module: '' },
      { module: '  ', optional: true },
      { module: 1 },
    ]) {
      expect(() =>
        resolveScriptChecksAllow([entry] as never, undefined),
      ).toThrow(
        `pluginAngularLynx(): scriptChecksAllow[0] needs "module", the path of a file or its end, such as { module: 'zod/v4/core/regexes.js', optional: true }, not ${JSON.stringify(entry)}.`,
      );
    }
  });

  it('takes optional as true or false only', () => {
    expect(() =>
      resolveScriptChecksAllow(
        [{ module: 'zod/v4/core/regexes.js', optional: 'yes' }] as never,
        undefined,
      ),
    ).toThrow(
      `pluginAngularLynx(): scriptChecksAllow[0] has "optional": "yes", which must be true or false.`,
    );
  });

  it('refuses an array or null as an entry, as before', () => {
    for (const value of [[['a.js']], [null]]) {
      expect(() => resolveScriptChecksAllow(value as never, undefined)).toThrow(
        'scriptChecksAllow must be an array of module paths',
      );
    }
  });
});

describe('staleAllowEntries', () => {
  const zod = '/app/node_modules/zod/v4/core/regexes.js';
  const entries = (values: readonly ScriptChecksAllowEntry[]) =>
    resolveScriptChecksAllow(values, undefined);

  it('keeps a plain entry that accepted nothing, whether its module is in the build or not', () => {
    expect(
      staleAllowEntries(
        ['zod/v4/core/regexes.js', 'src/gone.ts'],
        entries(['zod/v4/core/regexes.js', 'src/gone.ts']),
        [zod],
        '/',
      ),
    ).toEqual([
      { module: 'zod/v4/core/regexes.js', inBuild: true },
      { module: 'src/gone.ts', inBuild: false },
    ]);
  });

  it('leaves out an optional entry whose module isn’t in the build, and keeps one whose module is', () => {
    const optional = entries([
      { module: 'zod/v4/core/regexes.js', optional: true },
    ]);
    expect(
      staleAllowEntries(
        ['zod/v4/core/regexes.js'],
        optional,
        ['/app/src/main.ts'],
        '/',
      ),
    ).toEqual([]);
    expect(
      staleAllowEntries(['zod/v4/core/regexes.js'], optional, [zod], '/'),
    ).toEqual([{ module: 'zod/v4/core/regexes.js', inBuild: true }]);
    // Named the way an entry names a file: its end, after a /.
    expect(
      staleAllowEntries(
        ['zod/v4/core/regexes.js'],
        optional,
        ['/app/node_modules/not-zod/v4/core/regexes.js'],
        '/',
      ),
    ).toEqual([]);
    expect(
      staleAllowEntries(
        ['zod/v4/core/regexes.js'],
        optional,
        [String.raw`C:\app\node_modules\zod\v4\core\regexes.js`],
        '\\',
      ),
    ).toHaveLength(1);
  });

  it('counts a package as in the build once any of its files is, so a wrong path in it warns', () => {
    // A folder, a glob, a misspelled file, and a file the package has moved
    // emoji() out of: each accepts nothing once Zod is bundled.
    const wrong = [
      'zod/v4/core',
      'zod/**/regexes.js',
      'zod/v4/core/regex.js',
      'zod/v5/core/regexes.js',
    ];
    const stale = staleAllowEntries(
      wrong,
      entries(wrong.map((module) => ({ module, optional: true }))),
      [zod],
      '/',
    );
    expect(stale).toEqual(wrong.map((module) => ({ module, inBuild: true })));
    // So the warning doesn't offer optional, which would quiet it.
    expect(unusedAllowMessage(stale)).not.toContain('"optional": true');
    // And a plain entry the same.
    expect(staleAllowEntries(wrong, entries(wrong), [zod], '/')).toEqual(stale);
  });

  it('reads the package of a pnpm path, a scoped package, and an entry written from node_modules', () => {
    const optional = (module: string) => entries([{ module, optional: true }]);
    const pnpm =
      '/repo/node_modules/.pnpm/zod@4.1.0/node_modules/zod/v4/core/regexes.js';
    expect(
      staleAllowEntries(
        ['zod/v4/core/regex.js'],
        optional('zod/v4/core/regex.js'),
        [pnpm],
        '/',
      ),
    ).toHaveLength(1);
    const scoped = '/app/node_modules/@acme/words/dist/slug.js';
    expect(
      staleAllowEntries(
        ['@acme/words/dist/slugs.js'],
        optional('@acme/words/dist/slugs.js'),
        [scoped],
        '/',
      ),
    ).toEqual([{ module: '@acme/words/dist/slugs.js', inBuild: true }]);
    // Another package of the same scope isn't this one.
    expect(
      staleAllowEntries(
        ['@acme/other/slug.js'],
        optional('@acme/other/slug.js'),
        [scoped],
        '/',
      ),
    ).toEqual([]);
    // A scope alone is a folder a bundled file is in.
    expect(
      staleAllowEntries(['@acme'], optional('@acme'), [scoped], '/'),
    ).toEqual([{ module: '@acme', inBuild: true }]);
    expect(
      staleAllowEntries(
        ['node_modules/zod/v4/core/regex.js'],
        optional('node_modules/zod/v4/core/regex.js'),
        [zod],
        '/',
      ),
    ).toHaveLength(1);
    // A package whose name another's starts with isn't it.
    expect(
      staleAllowEntries(
        ['zod/v4/core/regexes.js'],
        optional('zod/v4/core/regexes.js'),
        ['/app/node_modules/zod-extra/index.js'],
        '/',
      ),
    ).toEqual([]);
  });

  it('reads the app’s own paths by the file, or a folder a bundled file is in', () => {
    const optional = (module: string) => entries([{ module, optional: true }]);
    const files = ['/app/src/app/app.ts', '/app/src/main.ts'];
    // A file the app doesn't bundle (yet) stays quiet.
    expect(
      staleAllowEntries(
        ['src/app/slug.ts'],
        optional('src/app/slug.ts'),
        files,
        '/',
      ),
    ).toEqual([]);
    // One it does, a folder a bundled file is in, and a glob, warn.
    for (const module of [
      'src/app/app.ts',
      'src/app',
      './src/app/',
      '/app/src',
      'src/**/*.ts',
    ]) {
      expect(staleAllowEntries([module], optional(module), files, '/')).toEqual(
        [{ module, inBuild: true }],
      );
    }
    // A folder is matched after a /, as a file is.
    expect(staleAllowEntries(['app'], optional('app'), files, '/')).toEqual([
      { module: 'app', inBuild: true },
    ]);
    expect(staleAllowEntries(['pp'], optional('pp'), files, '/')).toEqual([]);
    // On Windows.
    expect(
      staleAllowEntries(
        ['src/app'],
        optional('src/app'),
        [String.raw`C:\app\src\app\app.ts`],
        '\\',
      ),
    ).toHaveLength(1);
  });

  it('lets a plain listing of the same module win over an optional one', () => {
    expect(
      staleAllowEntries(
        ['src/gone.ts'],
        entries([{ module: 'src/gone.ts', optional: true }, 'src/gone.ts']),
        [],
        '/',
      ),
    ).toEqual([{ module: 'src/gone.ts', inBuild: false }]);
  });

  it('uses the host’s separator by default', () => {
    expect(
      staleAllowEntries(['src/gone.ts'], entries(['src/gone.ts']), []),
    ).toEqual([{ module: 'src/gone.ts', inBuild: false }]);
  });
});

describe('allowCallTimePatterns', () => {
  const call = {
    escape: String.raw`\p{L}`,
    flagsKnown: true,
    onCall: true as const,
  };
  const load = { escape: String.raw`\p{N}`, flagsKnown: true };
  const exported = {
    escape: String.raw`\p{M}`,
    flagsKnown: false,
    exportedAs: 'MARK',
  };
  const zod = '/app/node_modules/zod/v4/core/regexes.js';
  const problem = (
    file: string,
    patterns: readonly (typeof call | typeof load | typeof exported)[],
  ) => ({ file, layers: ['main'], patterns });

  it('leaves out a listed module’s patterns built when called, named by its end after a /', () => {
    expect(
      allowCallTimePatterns(
        [problem(zod, [call]), problem('/app/src/slug.ts', [call])],
        ['zod/v4/core/regexes.js'],
      ),
    ).toEqual({ problems: [problem('/app/src/slug.ts', [call])], unused: [] });
    expect(
      allowCallTimePatterns(
        [problem('/app/node_modules/not-zod/v4/core/regexes.js', [call])],
        ['zod/v4/core/regexes.js'],
      ).problems,
    ).toHaveLength(1);
  });

  it('keeps a pattern built when called whose flags it can’t read', () => {
    const unknownFlags = { ...call, flagsKnown: false };
    expect(
      allowCallTimePatterns(
        [problem(zod, [unknownFlags])],
        ['zod/v4/core/regexes.js'],
      ),
    ).toEqual({
      problems: [problem(zod, [unknownFlags])],
      unused: ['zod/v4/core/regexes.js'],
    });
  });

  it('keeps an escape one function builds with known flags and another with flags it can’t read', () => {
    const code = String.raw`export function known() { return new RegExp('\\p{L}', 'u'); }
export function unknown(flags) { return new RegExp('\\p{L}', flags); }`;
    const [pattern] = findPropertyEscapePatterns(code, zod);
    expect(pattern).toEqual({
      escape: String.raw`\p{L}`,
      flagsKnown: true,
      onCall: true,
      someFlagsUnknown: true,
    });
    expect(
      allowCallTimePatterns(
        [problem(zod, [pattern!])],
        ['zod/v4/core/regexes.js'],
      ).problems,
    ).toHaveLength(1);
    // Either order of the two calls.
    const [reversed] = findPropertyEscapePatterns(
      code.split('\n').reverse().join('\n'),
      zod,
    );
    expect(reversed).toEqual(pattern);
  });

  it('takes a project path, a whole path, ./ and Windows’ backslashes', () => {
    for (const [file, entry, sep] of [
      ['/app/src/app/slug.ts', 'src/app/slug.ts', '/'],
      ['/app/src/app/slug.ts', './src/app/slug.ts', '/'],
      ['/app/src/app/slug.ts', '/app/src/app/slug.ts', '/'],
      [String.raw`C:\app\src\app\slug.ts`, 'src/app/slug.ts', '\\'],
      [String.raw`C:\app\src\app\slug.ts`, String.raw`src\app\slug.ts`, '\\'],
      ['/app/src/app/slug.ts', String.raw`src\app\slug.ts`, '/'],
    ] as const) {
      expect(
        allowCallTimePatterns([problem(file, [call])], [entry], sep),
      ).toEqual({ problems: [], unused: [] });
    }
  });

  it('reads a backslash in a file’s path as part of its name where folders are split by /', () => {
    const file = String.raw`/app/src/a\b.js`;
    expect(
      allowCallTimePatterns([problem(file, [call])], ['src/a/b.js'], '/'),
    ).toEqual({ problems: [problem(file, [call])], unused: ['src/a/b.js'] });
  });

  it('still reports what the module builds as it loads, or exports', () => {
    expect(
      allowCallTimePatterns(
        [problem(zod, [load, call, exported])],
        ['zod/v4/core/regexes.js'],
      ).problems,
    ).toEqual([problem(zod, [load, exported])]);
  });

  it('lists, once, the entries that accepted nothing: no such module, or none it builds when called', () => {
    expect(
      allowCallTimePatterns(
        [problem(zod, [load])],
        ['zod/v4/core/regexes.js', 'zod/v4/core', 'src/**/*.ts', 'zod/v4/core'],
      ),
    ).toEqual({
      problems: [problem(zod, [load])],
      unused: ['zod/v4/core/regexes.js', 'zod/v4/core', 'src/**/*.ts'],
    });
  });
});

describe('unusedAllowMessage', () => {
  const inBuild = (...modules: string[]) =>
    modules.map((module) => ({ module, inBuild: true }));

  it('names the entries, what one is, and what to do', () => {
    // A folder of a package the build holds, as staleAllowEntries finds it.
    const folder = staleAllowEntries(
      ['zod/v4/core'],
      resolveScriptChecksAllow(['zod/v4/core'], undefined),
      ['/app/node_modules/zod/v4/core/regexes.js'],
      '/',
    );
    expect(folder).toEqual(inBuild('zod/v4/core'));
    const one = unusedAllowMessage(folder);
    expect(one).toContain(
      '"scriptChecksAllow" lists "zod/v4/core", which accepted no pattern in this build of the Lynx bundle.',
    );
    // The module may be there, building only patterns no entry accepts.
    expect(one).not.toContain('no module');
    expect(one).toContain(
      'An entry accepts only a pattern with a Unicode property escape that its module builds in a function, with flags the check can read; a pattern built as the module loads is always reported.',
    );
    expect(one).toContain('not a folder or a glob');
    expect(one).toContain(
      'Remove it, or correct the path if it names the wrong file.',
    );
    const two = unusedAllowMessage(inBuild('a.js', 'b.js'));
    expect(two).toContain('lists "a.js", "b.js", which accepted no pattern');
    expect(two).toContain(
      'Remove them, or correct the path of any that names the wrong file.',
    );
    // Every module is in the build, so optional wouldn't quiet them.
    expect(one).not.toContain('optional');
    expect(two).not.toContain('optional');
  });

  it('says how to set an entry ahead of its module, for one whose module isn’t in the build', () => {
    const absent = unusedAllowMessage([
      { module: 'zod/v4/core/regexes.js', inBuild: false },
    ]);
    expect(absent).toContain(
      `If the path is right but the app doesn't bundle that module yet, write the entry as { "module": "zod/v4/core/regexes.js", "optional": true }, which warns only once its module is in the build and accepts nothing.`,
    );
    const some = unusedAllowMessage([
      { module: 'a.js', inBuild: true },
      { module: 'b.js', inBuild: false },
      { module: 'c.js', inBuild: false },
    ]);
    expect(some).toContain(
      `If the path of "b.js" or "c.js" is right but the app doesn't bundle that module yet, write its entry as { "module": "b.js", "optional": true }, which warns only once its module is in the build and accepts nothing.`,
    );
  });
});

describe('scriptCheckMessages, for a pattern built when called', () => {
  const call = {
    escape: String.raw`\p{L}`,
    flagsKnown: true,
    onCall: true as const,
  };
  const suggestion = (file: string, rootPath = '/app') =>
    messagesOf([{ file, layers: ['main'], patterns: [call] }], rootPath)[0];

  it('suggests the entry that accepts it: the path in its package, or in the project', () => {
    expect(suggestion('/app/node_modules/zod/v4/core/regexes.js')).toContain(
      'If the app never calls that function on Lynx, list "zod/v4/core/regexes.js" in "scriptChecksAllow".',
    );
    expect(
      suggestion(
        '/repo/node_modules/.pnpm/zod@4.1.0/node_modules/zod/v4/core/regexes.js',
        '/repo/apps/app',
      ),
    ).toContain('list "zod/v4/core/regexes.js"');
    expect(suggestion('/app/src/app/slug.ts')).toContain(
      'list "src/app/slug.ts"',
    );
    expect(
      suggestion('/repo/libs/words/src/slug.ts', '/repo/apps/app'),
    ).toContain('list "libs/words/src/slug.ts"');
    expect(suggestion('/app/src/app/slug.ts')).not.toContain(
      '"scriptChecks": "off"',
    );
  });

  it('suggests no entry that wouldn’t name the file, where a backslash is part of its name', () => {
    const message = suggestion(String.raw`/app/src/a\b.js`);
    expect(message).not.toContain('"scriptChecksAllow"');
    expect(message).toContain('"scriptChecks": "off"');
  });
});

describe('ScriptChecksPlugin, with scriptChecksAllow', () => {
  const zod = '/app/node_modules/zod/v4/core/regexes.js';
  const collector = createScriptProblemCollector();
  collector.record(
    zod,
    'main',
    String.raw`const _emoji = '^\\p{Extended_Pictographic}$'; export function emoji() { return new RegExp(_emoji, "u"); }`,
  );
  collector.record(
    '/app/src/legacy.ts',
    'main',
    String.raw`export function word() { return new RegExp('\\p{L}', 'u'); } export const load = new RegExp('\\p{N}', 'u');`,
  );
  const modules = [module(zod), module('/app/src/legacy.ts')];

  it('says nothing about a listed module’s pattern built when called', () => {
    const { warnings, errors } = runPlugin([module(zod)], {
      collector,
      allow: ['zod/v4/core/regexes.js'],
    });
    expect(warnings).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('still fails on a listed module’s pattern built as it loads', () => {
    const { warnings, errors } = runPlugin(modules, {
      collector,
      level: 'error',
      allow: ['zod/v4/core/regexes.js', 'src/legacy.ts'],
    });
    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain(
      String.raw`src/legacy.ts passes \p{N} to RegExp in a string on the main thread`,
    );
  });

  it('says nothing about an optional entry whose module isn’t in the build', () => {
    const { warnings, errors } = runPlugin([module('/app/src/main.ts')], {
      collector,
      level: 'error',
      allow: [{ module: 'zod/v4/core/regexes.js', optional: true }],
    });
    expect(warnings).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('accepts with an optional entry as with a path', () => {
    const { warnings, errors } = runPlugin([module(zod)], {
      collector,
      allow: [{ module: 'zod/v4/core/regexes.js', optional: true }],
    });
    expect(warnings).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('warns about an optional entry whose module is in the build and accepted nothing', () => {
    const { warnings, errors } = runPlugin(modules, {
      collector,
      level: 'error',
      allow: [
        'zod/v4/core/regexes.js',
        { module: 'src/legacy.ts', optional: true },
        { module: 'src/main.ts', optional: true },
      ],
    });
    // legacy.ts's load-time pattern still fails; its call-time one is
    // accepted, so only main.ts, which isn't bundled, stays quiet.
    expect(errors).toHaveLength(1);
    expect(warnings).toEqual([]);
    const present = runPlugin([...modules, module('/app/src/plain.ts')], {
      collector,
      allow: [
        'zod/v4/core/regexes.js',
        { module: 'src/plain.ts', optional: true },
      ],
    });
    const stale = present.warnings.filter(({ message }) =>
      message.includes('"scriptChecksAllow" lists'),
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]?.message).toContain(
      '"scriptChecksAllow" lists "src/plain.ts", which accepted no pattern',
    );
    expect(stale[0]?.message).not.toContain('"optional": true');
  });

  it('warns once about entries that accepted nothing, even at error', () => {
    const { warnings, errors } = runPlugin([module(zod)], {
      collector,
      level: 'error',
      allow: ['zod/v4/core/regexes.js', 'zod/v4/core', 'src/gone.ts'],
    });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.name).toBe('ScriptCheckWarning');
    expect(warnings[0]?.message).toContain(
      '"scriptChecksAllow" lists "zod/v4/core", "src/gone.ts", which accepted no pattern',
    );
  });
});

describe('findPropertyEscapePatterns, fourth review', () => {
  const patterns = (code: string) =>
    findPropertyEscapePatterns(code, '/app/src/app.ts');
  const call = { escape: String.raw`\p{L}`, flagsKnown: true, onCall: true };
  const load = { escape: String.raw`\p{L}`, flagsKnown: true };
  const regExp = String.raw`new RegExp('\\p{L}', 'u')`;

  it('counts a local function or class the module calls or creates as it loads as run then', () => {
    for (const runs of [
      `function make() { return ${regExp}; } export const value = make();`,
      `make(); function make() { return ${regExp}; }`,
      `const make = () => ${regExp}; make();`,
      `const make = function () { ${regExp}; }; new make();`,
      `class C { r = ${regExp}; } new C();`,
      `class C { constructor() { ${regExp}; } } export const c = new C();`,
      `const C = class { r = ${regExp}; }; new C();`,
      `for (const make = () => ${regExp}; ; ) { make(); break; }`,
      // Through other local functions, each called as the one before runs.
      `function inner() { return ${regExp}; } function outer() { return inner(); } outer();`,
      `function a() { return b(); } function b() { return c(); } function c() { return ${regExp}; } a();`,
      `function outer() { function inner() { return ${regExp}; } return inner(); } outer();`,
      // Functions that call each other, one of them called as it loads.
      `function a(n) { return n ? b(n - 1) : ${regExp}; } function b(n) { return a(n); } b(1);`,
      // A generator's parameters' defaults run when it's called.
      `function* g(r = ${regExp}) {} g();`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
  });

  it('keeps a local function or class nothing runs as the module loads as run when called', () => {
    for (const kept of [
      `function make() { return ${regExp}; }`,
      `function make() { return ${regExp}; } export function later() { return make(); }`,
      `function a() { b(); } function b() { a(); ${regExp}; }`,
      // A created class's methods run only when called, and calling a class
      // without new throws before its fields or constructor run.
      `class C { m() { ${regExp}; } } new C();`,
      `class C { r = ${regExp}; } C();`,
      // A generator's body runs only when something iterates it.
      `function* g() { ${regExp}; } g();`,
      // The name, out of the function's scope, isn't the function.
      `function outer() { function make() { return ${regExp}; } } make();`,
      `for (const make = () => ${regExp}; ; ) break; make();`,
      // A name bound more than once, or a method, isn't followed.
      `function make() { return ${regExp}; } function other(make) { make(); }`,
      `function make() { return ${regExp}; } const o = { make }; o.make();`,
      `let make = () => ${regExp}; make();`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
  });

  it('follows a long chain of local calls in linear time', GROWTH, () => {
    /**
     * Each function calls the one declared before it, the last called as
     * the module loads.
     */
    const chain = (size: number) =>
      [
        `function f0() { return ${regExp}; }`,
        ...Array.from(
          { length: size },
          (_, index) => `function f${index + 1}() { return f${index}(); }`,
        ),
        `f${size}();`,
      ].join('\n');
    expect(patterns(chain(400))).toEqual([load]);
    expect(growth(chain, 80, patterns)).toBeLessThan(LINEAR);
  });

  it('parses a module whose text splits an escape after an escaped backslash', () => {
    expect(
      patterns("const slash = '\\\\'; new RegExp(`${slash}p{L}`, 'u');"),
    ).toEqual([load]);
    expect(patterns("new RegExp('\\\\' + 'p{L}', 'u');")).toEqual([load]);
    expect(patterns('new RegExp("\\\\" + "p{L}", "u");')).toEqual([load]);
    expect(patterns("new RegExp(`\\\\${'p{L}'}`, 'u');")).toEqual([load]);
  });
});

describe('scriptChecksAllow, as reviewed', () => {
  const words = '/app/src/words.ts';
  const L = String.raw`\p{L}`;
  // Built with flags the check can't read as the module loads, and with
  // 'u' in a function.
  const unknownAtLoad = String.raw`const r = new RegExp('\\p{L}', getFlags()); export function f() { return new RegExp('\\p{L}', 'u'); }`;

  it('keeps a call-time escape with known flags beside the same one built as the module loads with flags it can’t read', () => {
    const patterns = (code: string) => findPropertyEscapePatterns(code, words);
    expect(patterns(unknownAtLoad)).toEqual([
      { escape: L, flagsKnown: false },
      { escape: L, flagsKnown: true, onCall: true },
    ]);
    // The one built as it loads says all the call would.
    expect(
      patterns(
        String.raw`const r = new RegExp('\\p{L}', 'u'); export function f() { return new RegExp('\\p{L}', flags); }`,
      ),
    ).toEqual([{ escape: L, flagsKnown: true }]);
    expect(
      patterns(
        String.raw`const r = new RegExp('\\p{L}', a); export function f() { return new RegExp('\\p{L}', b); }`,
      ),
    ).toEqual([{ escape: L, flagsKnown: false }]);
  });

  it('lets an entry accept that call-time escape, and still fails on the one built as the module loads', () => {
    const collector = createScriptProblemCollector();
    collector.record(words, 'main', unknownAtLoad);
    const { warnings, errors } = runPlugin([module(words)], {
      collector,
      level: 'error',
      allow: ['src/words.ts'],
    });
    expect(warnings).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain(
      String.raw`src/words.ts passes \p{L} to RegExp in a string on the main thread`,
    );
    expect(errors[0]?.message).toContain('if its flags include u or v');
  });

  it('suggests scriptChecksAllow only for the escapes an entry can accept', () => {
    const message = (
      ...patterns: Parameters<typeof scriptCheckMessages>[0][number]['patterns']
    ) => messagesOf([{ file: words, layers: ['main'], patterns }], '/app')[0];
    const known = { escape: L, flagsKnown: true, onCall: true as const };
    const unknown = {
      escape: String.raw`\p{N}`,
      flagsKnown: false,
      onCall: true as const,
    };
    const someUnknown = {
      escape: String.raw`\p{Lu}`,
      flagsKnown: true,
      onCall: true as const,
      someFlagsUnknown: true as const,
    };
    for (const [patterns, them] of [
      [[unknown], 'it'],
      [[someUnknown], 'it'],
      [[unknown, someUnknown], 'them'],
    ] as const) {
      const text = message(...patterns);
      expect(text).not.toContain('list "src/words.ts"');
      expect(text).toContain(
        `"scriptChecksAllow" can't accept ${them}: the check can't read the flags of every call that builds ${them}. If the code never runs on Lynx, set "scriptChecks": "off".`,
      );
    }
    expect(message(known, unknown, someUnknown)).toContain(
      String.raw`If the app never calls that function on Lynx, list "src/words.ts" in "scriptChecksAllow", which accepts \p{L} but not \p{N}, \p{Lu}: the check can't read the flags of every call that builds them.`,
    );
    expect(message(known, unknown)).toContain(
      String.raw`which accepts \p{L} but not \p{N}: the check can't read the flags of every call that builds it.`,
    );
  });
});

describe('findPropertyEscapePatterns, fifth review', () => {
  const patterns = (code: string) =>
    findPropertyEscapePatterns(code, '/app/src/app.ts');
  const call = { escape: String.raw`\p{L}`, flagsKnown: true, onCall: true };
  const load = { escape: String.raw`\p{L}`, flagsKnown: true };
  const regExp = String.raw`new RegExp('\\p{L}', 'u')`;

  it('counts the base class of a class the module creates as it loads as created too', () => {
    for (const runs of [
      `class Base { constructor() { ${regExp}; } } class Derived extends Base {} new Derived();`,
      `class Base { r = ${regExp}; } class Derived extends Base { constructor() { super(); } } new Derived();`,
      `class A { r = ${regExp}; } class B extends A {} class C extends B {} new C();`,
      `const Base = class { r = ${regExp}; }; class Derived extends Base {} new Derived();`,
      `class Base { r = ${regExp}; } new (class extends Base {})();`,
      `function Base() { ${regExp}; } class Derived extends Base {} new Derived();`,
      // Classes that extend each other end the chain.
      `class A extends B { r = ${regExp}; } class B extends A {} new A();`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    for (const kept of [
      // The base's methods still run only when called.
      `class Base { m() { ${regExp}; } } class Derived extends Base {} new Derived();`,
      `class Base { r = ${regExp}; } class Derived extends Base {}`,
      `class Base { r = ${regExp}; } (class extends Base {});`,
      `class Base { r = ${regExp}; } export function later() { return new (class extends Base {})(); }`,
      // A base the check can't name, or out of its scope.
      `class Base { r = ${regExp}; } class Derived extends mixin(Base) {} new Derived();`,
      `function f() { class Base { r = ${regExp}; } } class Derived extends Base {} new Derived();`,
      `class Base { r = ${regExp}; } class Derived implements Base {} new Derived();`,
      // An arrow function can't be extended: the class throws as it's defined.
      `const Base = () => ${regExp}; class Derived extends Base {} new Derived();`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
  });

  it('counts a generator’s body as run once the module steps through it as it loads', () => {
    const g = `function* g() { yield ${regExp}; }`;
    for (const runs of [
      `function* g() { return ${regExp}; } export const r = g().next();`,
      `${g} for (const x of g()) {}`,
      `${g} const all = [...g()];`,
      `${g} f(...g());`,
      `${g} Array.from(g());`,
      `${g} const [first] = g();`,
      `${g} function* outer() { yield* g(); } [...outer()];`,
      `const g = function* () { yield ${regExp}; }; g().next();`,
      `(function* () { yield ${regExp}; })().next();`,
      // A literal key names the step as surely as a property does.
      `${g} g()['next']();`,
      `${g} (g())[\`next\`]();`,
      `(function* () { yield ${regExp}; })()['next']();`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    for (const kept of [
      // Calling it only makes the iterator.
      `${g} export const r = g();`,
      // A fresh generator's return() and throw() end it without running
      // its body.
      `${g} g().return();`,
      `${g} try { (g()).throw(new Error()); } catch {}`,
      `${g} g()['return']();`,
      `${g} try { g()[\`throw\`](new Error()); } catch {}`,
      // One kept and stepped later isn't followed.
      `${g} const it = g(); it.next();`,
      `${g} export function later() { return [...g()]; }`,
      `${g} g().value;`,
      `${g} g().next;`,
      `${g} g()[key]();`,
      `${g} g()[\`\${key}\`]();`,
      `${g} g()['next'];`,
      `${g} function* outer() { yield* g(); } outer();`,
      `${g} function* outer() { yield g(); } [...outer()];`,
      `${g} const { first } = g();`,
      `${g} const first = g();`,
      `${g} Other.from(g());`,
      `${g} Array.of(g());`,
      `${g} Array.from(x, g());`,
      `${g} for (const x in g()) {}`,
      `${g} const o = { ...g() };`,
      `(function* () { yield ${regExp}; })();`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
  });
});

describe('findPropertyEscapePatterns, sixth review', () => {
  const patterns = (code: string) =>
    findPropertyEscapePatterns(code, '/app/src/app.ts');
  const call = { escape: String.raw`\p{L}`, flagsKnown: true, onCall: true };
  const load = { escape: String.raw`\p{L}`, flagsKnown: true };
  const regExp = String.raw`new RegExp('\\p{L}', 'u')`;
  const g = `function* g() { yield ${regExp}; }`;

  it('runs a generator’s body for an array pattern only when it takes a value', () => {
    expect(patterns(`${g} const [] = g();`)).toEqual([call]);
    expect(patterns(`${g} const [,] = g();`)).toEqual([load]);
  });

  it('counts a base class as created only through a super() that runs', () => {
    for (const runs of [
      `class A { r = ${regExp}; } class B extends A { constructor() { super(); } } class C extends B {} new C();`,
      `class A { r = ${regExp}; } class B extends A { constructor() { (() => super())(); } } new B();`,
      `class D extends (class { r = ${regExp}; }) {} new D();`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    for (const kept of [
      `class B { r = ${regExp}; } class D extends B { constructor() { return {}; } } new D();`,
      `class A { r = ${regExp}; } class B extends A { constructor() { return {}; } } class C extends B {} new C();`,
      `class B { r = ${regExp}; } class D extends B { constructor() { super(); } }`,
      `class B { r = ${regExp}; } class D extends B { constructor() { setTimeout(() => super()); } } new D();`,
      // A super() outside a constructor doesn't parse as JavaScript.
      `class B { r = ${regExp}; } class D extends B { constructor() { return {}; } m() { super(); } } new D();`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
  });

  it('leaves a callback an empty array literal’s method gets uncalled', () => {
    expect(patterns(`[].map(() => ${regExp});`)).toEqual([call]);
    expect(patterns(`([]).map(...[() => ${regExp}]);`)).toEqual([call]);
    expect(patterns(`[1].map(() => ${regExp});`)).toEqual([load]);
  });

  it('reads a const only where its binding is visible', () => {
    for (const unseen of [
      `{ const piece = '\\\\p{L}'; } new RegExp(\`\${piece}\`, 'u');`,
      `{ const piece = '\\\\p{L}'; } new RegExp(String.raw\`\${piece}\`, 'u');`,
      `function f() { const piece = '\\\\p{L}'; } new RegExp(piece + '', 'u');`,
    ]) {
      expect(patterns(unseen)).toEqual([]);
    }
    expect(
      patterns(`const piece = '\\\\p{L}'; { new RegExp(\`\${piece}\`, 'u'); }`),
    ).toEqual([load]);
    expect(
      patterns(`{ const list = [1]; } list.map(() => ${regExp});`),
    ).toEqual([call]);
  });

  it('finds a callback’s place through parentheses and nested literal spreads', () => {
    for (const runs of [
      `[1].map(...([() => ${regExp}]));`,
      `[1].map(...[...[() => ${regExp}]]);`,
      `[1].map(...[...([(() => ${regExp})])]);`,
      `Array.from(...[[1], ...[() => ${regExp}]]);`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    for (const kept of [
      `[1].map(...[...xs, () => ${regExp}]);`,
      `[1].map(...[...[...xs], () => ${regExp}]);`,
      `[1].map(...[(x) => x, ...[() => ${regExp}]]);`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
  });
});

describe('findPropertyEscapePatterns, seventh review', () => {
  const patterns = (code: string) =>
    findPropertyEscapePatterns(code, '/app/src/app.ts');
  const call = { escape: String.raw`\p{L}`, flagsKnown: true, onCall: true };
  const load = { escape: String.raw`\p{L}`, flagsKnown: true };
  const regExp = String.raw`new RegExp('\\p{L}', 'u')`;

  it('reads a const a case declares in the later cases of its switch', () => {
    expect(
      patterns(
        `switch (0) { case 0: const piece = '\\\\p{L}'; case 1: new RegExp(\`\${piece}\`, 'u'); }`,
      ),
    ).toEqual([load]);
    expect(
      patterns(
        `switch (0) { case 0: const list = [1]; default: list.map(() => ${regExp}); }`,
      ),
    ).toEqual([load]);
    for (const unseen of [
      `switch (0) { case 0: const piece = '\\\\p{L}'; } new RegExp(\`\${piece}\`, 'u');`,
      `switch (0) { case 0: { const piece = '\\\\p{L}'; } case 1: new RegExp(\`\${piece}\`, 'u'); }`,
    ]) {
      expect(patterns(unseen)).toEqual([]);
    }
  });

  it('sets a derived class’s fields only once its super() runs, and a base’s whatever its constructor returns', () => {
    for (const runs of [
      `class A {} class D extends (class extends A { r = ${regExp}; constructor() { super(); } }) {} new D();`,
      `class A {} class D extends (class extends A { r = ${regExp}; }) {} new D();`,
      `class D extends (class { r = ${regExp}; constructor() { return {}; } }) {} new D();`,
      `class B { r = ${regExp}; constructor() { return {}; } } new B();`,
      `class A {} new (class extends A { r = ${regExp}; constructor() { super(); } })();`,
      // A field before the constructor whose super() sets it.
      `function make() { return ${regExp}; } class A {} class D extends A { r = make(); constructor() { super(); } } new D();`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
    for (const kept of [
      `class A {} class D extends (class extends A { r = ${regExp}; constructor() { return {}; } }) {} new D();`,
      `class A {} class D extends A { r = ${regExp}; constructor() { return {}; } } new D();`,
      `class A {} new (class extends A { r = ${regExp}; constructor() { return {}; } })();`,
      `class A {} class D extends A { r = ${regExp}; constructor() { setTimeout(() => super()); return {}; } } new D();`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
    // The constructor itself still runs.
    expect(
      patterns(
        `class A {} class D extends (class extends A { constructor() { ${regExp}; return {}; } }) {} new D();`,
      ),
    ).toEqual([load]);
  });

  it('leaves a callback uncalled by a method that skips the holes a literal is made of', () => {
    for (const kept of [
      `[,].map(() => ${regExp});`,
      `[, ,].forEach(() => ${regExp});`,
      `[,].sort(() => ${regExp});`,
      `[,].map(...([() => ${regExp}]));`,
    ]) {
      expect(patterns(kept)).toEqual([call]);
    }
    for (const runs of [
      `[undefined].map(() => ${regExp});`,
      `[,].find(() => ${regExp});`,
      `[,].findLastIndex(...[() => ${regExp}]);`,
      `[, 1].map(() => ${regExp});`,
      `Array.from([,], () => ${regExp});`,
    ]) {
      expect(patterns(runs)).toEqual([load]);
    }
  });
});
