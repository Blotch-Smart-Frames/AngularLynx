import { describe, expect, it, vi } from 'vitest';
import {
  applyScriptChecks,
  createScriptProblemCollector,
  findPropertyEscapePatterns,
  resolveScriptChecks,
  scriptCheckMessages,
  ScriptChecksPlugin,
} from './script-checks.js';

/**
 * The escapes `code` passes to RegExp in a string, with `?` when unsure.
 */
const found = (code: string): string[] =>
  findPropertyEscapePatterns(code, '/app/src/app.ts').map(
    ({ escape, flagsKnown }) => (flagsKnown ? escape : `${escape}?`),
  );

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
    const [message] = scriptCheckMessages(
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
    const [message] = scriptCheckMessages(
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

  it('says who can fix a package’s code', () => {
    const [message] = scriptCheckMessages(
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
  new ScriptChecksPlugin({ collector, level, rootPath: '/app' }).apply(
    compiler as never,
  );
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
      { level: 'warning', collector: createScriptProblemCollector() },
    );
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    modify!(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    modify!(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(ScriptChecksPlugin, [
      expect.objectContaining({ level: 'warning', rootPath: '/app' }),
    ]);
  });
});
