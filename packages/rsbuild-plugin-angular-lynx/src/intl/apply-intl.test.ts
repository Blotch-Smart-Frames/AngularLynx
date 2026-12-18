import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rspack } from '@rspack/core';
import {
  applyIntl,
  renderIntlModule,
  UNICODE_PROPERTY_REGEX_SWC_OPTIONS,
} from './apply-intl';

/**
 * FormatJS's packages are this package's dev dependencies, so a project
 * inside it resolves them, as an app that installed them does.
 */
const packageRoot = path.resolve(import.meta.dirname, '../..');
/**
 * Where they are, by real path. Node's resolution follows symlinks, so with
 * node_modules linked in (a git worktree sharing the main clone's), the
 * module names files under the link's target, not under this checkout.
 * Comparing real paths, on both sides, holds in either layout, and under
 * NODE_PRESERVE_SYMLINKS too.
 */
const formatJs = fs.realpathSync(
  path.resolve(packageRoot, '../../node_modules/@formatjs'),
);

/**
 * A FormatJS file the module names, as `<package>/<file>`.
 */
const formatJsFile = (file: string): string =>
  path.relative(formatJs, fs.realpathSync(file)).replaceAll(path.sep, '/');

let rootPath: string;

beforeEach(() => {
  fs.mkdirSync(path.join(packageRoot, 'node_modules/.cache'), {
    recursive: true,
  });
  rootPath = fs.mkdtempSync(
    path.join(packageRoot, 'node_modules/.cache/intl-'),
  );
});

afterEach(() => {
  fs.rmSync(rootPath, { recursive: true, force: true });
});

const imports = (source: string): string[] =>
  [...source.matchAll(/^import "(.*)";$/gm)].map(([, file]) =>
    path.isAbsolute(file!) ? formatJsFile(file!) : file!,
  );

const setupOf = (source: string) =>
  JSON.parse(JSON.parse(/setUpIntl\(JSON\.parse\((.*)\)\);/.exec(source)![1]!));

describe('renderIntlModule', () => {
  it('loads the polyfills each after those it calls, with every locale’s data, the source locale’s first', () => {
    const module = renderIntlModule({
      apis: ['DateTimeFormat'],
      sourceLocale: 'fr',
      locales: ['en-US', 'zh-TW'],
      rootPath,
      runtimePath: '/plugin/dist/intl-runtime.js',
    });
    expect(imports(module.source)).toEqual([
      './canonical-locales.js',
      'intl-locale/polyfill.js',
      'intl-pluralrules/polyfill.js',
      'intl-pluralrules/locale-data/fr.js',
      'intl-pluralrules/locale-data/en.js',
      'intl-pluralrules/locale-data/zh.js',
      'intl-numberformat/polyfill.js',
      'intl-numberformat/locale-data/fr.js',
      'intl-numberformat/locale-data/en.js',
      'intl-numberformat/locale-data/zh-Hant.js',
      'intl-datetimeformat/polyfill.js',
      'intl-datetimeformat/locale-data/fr.js',
      'intl-datetimeformat/locale-data/en.js',
      'intl-datetimeformat/locale-data/zh-Hant.js',
    ]);
    expect(module.source).toContain(
      'import { setUpIntl } from "/plugin/dist/intl-runtime.js";',
    );
    // FormatJS's matcher won't use zh's plural rules for zh-TW, though they
    // are the only ones it has, so the setup registers them under zh-TW too
    // (formatjs/formatjs#8512). NumberFormat and DateTimeFormat have zh-Hant.
    expect(setupOf(module.source)).toEqual({
      sourceLocale: 'fr',
      localeDataAliases: { PluralRules: { 'zh-TW': 'zh' } },
    });
    expect(
      formatJsFile(module.dataFiles.get('PluralRules')!.get('zh-TW')!),
    ).toBe('intl-pluralrules/locale-data/zh.js');
    // Intl.getCanonicalLocales from the index intl-locale imports, not
    // the polyfill's own bundle with a second copy of its data.
    const canonicalLocales =
      /^import \{ getCanonicalLocales \} from (".*");$/m.exec(
        module.canonicalLocalesSource,
      );
    expect(formatJsFile(JSON.parse(canonicalLocales![1]!))).toBe(
      'intl-getcanonicallocales/index.js',
    );
    // And the phone's language as the host's default, which FormatJS's
    // locale matcher reads once, when the first polyfill after it loads it.
    expect(module.canonicalLocalesSource).toContain(
      'import { useAppLocaleAsHostDefault } from "/plugin/dist/intl-runtime.js";',
    );
    expect(module.canonicalLocalesSource).toMatch(
      /\nuseAppLocaleAsHostDefault\("fr"\);\n$/,
    );
    expect(
      formatJsFile(module.dataFiles.get('DateTimeFormat')!.get('zh-TW')!),
    ).toBe('intl-datetimeformat/locale-data/zh-Hant.js');
    expect(module.missingLocales.size).toBe(0);
  });

  it('loads a data file once when two locales share it', () => {
    const module = renderIntlModule({
      apis: ['PluralRules'],
      sourceLocale: 'en-US',
      locales: ['en-GB', 'en-AU'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    expect(imports(module.source)).toEqual([
      './canonical-locales.js',
      'intl-locale/polyfill.js',
      'intl-pluralrules/polyfill.js',
      'intl-pluralrules/locale-data/en.js',
    ]);
    // FormatJS uses en's data for both, so there's nothing to register.
    expect(setupOf(module.source)).toEqual({ sourceLocale: 'en-US' });
  });

  it('adds the collation tables for the Collator, which has no package', () => {
    const module = renderIntlModule({
      apis: ['Collator'],
      sourceLocale: 'en-US',
      locales: ['sv'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    expect(imports(module.source)).toEqual([
      './canonical-locales.js',
      'intl-locale/polyfill.js',
    ]);
    const { collation } = setupOf(module.source);
    expect(Object.keys(collation.l)).toEqual(['en-US', 'sv']);
    expect(collation.t).toHaveLength(2);
  });

  it("loads the Segmenter's polyfill alone, as it carries every locale's rules", () => {
    const module = renderIntlModule({
      apis: ['Segmenter'],
      sourceLocale: 'en-US',
      locales: ['ko', 'tlh'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    expect(imports(module.source)).toEqual([
      './canonical-locales.js',
      'intl-locale/polyfill.js',
      'intl-segmenter/polyfill.js',
    ]);
    // No locale is missing: Unicode's rules cover a language without its own.
    expect(module.missingLocales.size).toBe(0);
    expect(module.dataFiles.has('Segmenter')).toBe(false);
  });

  it('lists the locales FormatJS has no data for', () => {
    const module = renderIntlModule({
      apis: ['ListFormat'],
      sourceLocale: 'en',
      locales: ['tlh'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    expect(module.missingLocales.get('ListFormat')).toEqual(['tlh']);
  });

  it("counts as missing the data FormatJS's matcher won't use for a locale, as en's for the pseudo-locale en-XA", () => {
    const module = renderIntlModule({
      apis: ['NumberFormat'],
      sourceLocale: 'en-US',
      locales: ['en-GB', 'en-XA', 'az-IR'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    // On a device, `new Intl.NumberFormat('en-XA')` resolves to the phone's
    // language, not en: FormatJS's best-fit matcher, as ICU's, matches a
    // pseudo-locale only to its own data, and az-IR (Arabic script) not to
    // az's (Latin). Plural rules go by language alone, so az's serve az-IR,
    // registered under its tag (formatjs/formatjs#8512); a pseudo-locale
    // stays without, as FormatJS's supportedLocalesOf says too.
    expect(module.missingLocales.get('PluralRules')).toEqual(['en-XA']);
    expect(setupOf(module.source).localeDataAliases).toEqual({
      PluralRules: { 'az-IR': 'az' },
    });
    expect(module.missingLocales.get('NumberFormat')).toEqual([
      'en-XA',
      'az-IR',
    ]);
    expect(module.unusedDataLocales).toEqual(
      new Map([
        ['en-XA', 'en'],
        ['az-IR', 'az'],
      ]),
    );
    expect(module.dataFiles.get('NumberFormat')?.has('en-XA')).toBe(false);
    expect(
      formatJsFile(module.dataFiles.get('NumberFormat')!.get('en-GB')!),
    ).toBe('intl-numberformat/locale-data/en-GB.js');
    expect(imports(module.source)).not.toContain(
      'intl-numberformat/locale-data/az.js',
    );
    expect(imports(module.source)).toContain(
      'intl-pluralrules/locale-data/az.js',
    );
  });

  it("loads the data a locale's language has when no locale has any the API uses, as FormatJS has no fallback without data", () => {
    const module = renderIntlModule({
      apis: ['NumberFormat'],
      sourceLocale: 'en-XA',
      locales: [],
      rootPath,
      runtimePath: '/runtime.js',
    });
    // Without any, every call throws "Missing locale data". With en's, en-XA
    // formats in the phone's language, or in en.
    expect(imports(module.source)).toEqual([
      './canonical-locales.js',
      'intl-locale/polyfill.js',
      'intl-pluralrules/polyfill.js',
      'intl-pluralrules/locale-data/en.js',
      'intl-numberformat/polyfill.js',
      'intl-numberformat/locale-data/en.js',
    ]);
    expect(module.missingLocales.get('NumberFormat')).toEqual(['en-XA']);
    expect(module.fallbackLocales).toEqual(
      new Map([
        ['PluralRules', 'en'],
        ['NumberFormat', 'en'],
      ]),
    );
  });

  it("falls back, for each API, to the first of the app's locales it has data for", () => {
    const module = renderIntlModule({
      apis: ['NumberFormat'],
      sourceLocale: 'az-IR',
      locales: ['zh-TW', 'en-XA'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    // PluralRules uses az's rules for az-IR; NumberFormat has none for it.
    expect(module.fallbackLocales).toEqual(
      new Map([
        ['PluralRules', 'az-IR'],
        ['NumberFormat', 'zh-TW'],
      ]),
    );
    // en's isn't loaded: the app's other locales give the fallback.
    expect(imports(module.source)).not.toContain(
      'intl-numberformat/locale-data/en.js',
    );
  });

  it("falls back, for the APIs whose default the setup picks, to the source locale's language when the app has its data", () => {
    const module = renderIntlModule({
      apis: ['NumberFormat', 'ListFormat'],
      sourceLocale: 'en-XA',
      locales: ['fr', 'en'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    // The setup makes NumberFormat's and PluralRules' default the phone's
    // language or else the source locale's shortest form with data
    // (runtime.ts's pickLocale): en. ListFormat keeps the first it loaded.
    expect(module.fallbackLocales).toEqual(
      new Map([
        ['PluralRules', 'en'],
        ['NumberFormat', 'en'],
        ['ListFormat', 'fr'],
      ]),
    );
  });

  it('counts the shorter forms FormatJS registers data under, naming the locale whose data it is', () => {
    const module = renderIntlModule({
      apis: ['NumberFormat'],
      sourceLocale: 'ar-XB',
      locales: ['fr', 'ar-EG'],
      rootPath,
      runtimePath: '/runtime.js',
    });
    // ar-EG's NumberFormat data is registered as ar too, which ar-XB's
    // shortest form finds; plural rules have ar's own.
    expect(module.fallbackLocales).toEqual(
      new Map([
        ['PluralRules', 'ar-EG'],
        ['NumberFormat', 'ar-EG'],
      ]),
    );
  });

  it('says which packages to install when they are missing', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'intl-'));
    try {
      expect(() =>
        renderIntlModule({
          apis: ['DisplayNames'],
          sourceLocale: 'en',
          locales: [],
          rootPath: elsewhere,
          runtimePath: '/runtime.js',
        }),
      ).toThrow(
        "The `intl` build option (DisplayNames) uses FormatJS's polyfills, which aren't installed. Install them: npm install @formatjs/intl-getcanonicallocales @formatjs/intl-locale @formatjs/intl-displaynames",
      );
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('applyIntl', () => {
  const createApi = () => {
    let handler: ((config: any, context: { name: string }) => void) | undefined;
    let chainHandler:
      | ((chain: any, context: { environment: { name: string } }) => void)
      | undefined;
    const api = {
      context: { rootPath },
      logger: { warn: vi.fn() },
      modifyEnvironmentConfig: vi.fn((h) => {
        handler = h;
      }),
      modifyBundlerChain: vi.fn((h) => {
        chainHandler = h;
      }),
    };
    return {
      api,
      /** The rules the chain hook adds in environment `name`. */
      chain: (name: string) => {
        const rules: Record<string, any>[] = [];
        const chain = {
          module: {
            rule: (ruleName: string) => {
              const rule: Record<string, any> = { name: ruleName };
              rules.push(rule);
              const builder = {
                test: (test: unknown) => ((rule['test'] = test), builder),
                enforce: (enforce: string) => (
                  (rule['enforce'] = enforce),
                  builder
                ),
                use: (useName: string) => {
                  const use: Record<string, unknown> = { name: useName };
                  rule['use'] = [use];
                  const useBuilder = {
                    loader: (loader: string) => (
                      (use['loader'] = loader),
                      useBuilder
                    ),
                    options: (options: unknown) => (
                      (use['options'] = options),
                      useBuilder
                    ),
                  };
                  return useBuilder;
                },
              };
              return builder;
            },
          },
        };
        chainHandler!(chain, { environment: { name } });
        return rules;
      },
      run: (name: string, preEntry: string | string[] | undefined) => {
        const config = { source: { preEntry } };
        handler!(config, { name });
        return config.source.preEntry;
      },
    };
  };
  const file = () =>
    path.join(rootPath, 'node_modules/.cache/angular-lynx/intl/intl.js');

  it('does nothing without APIs', () => {
    const { api } = createApi();
    applyIntl(api as never, {
      apis: [],
      sourceLocale: 'en',
      locales: [],
      polyfillsEntry: '/polyfills',
    });
    expect(api.modifyEnvironmentConfig).not.toHaveBeenCalled();
    expect(fs.existsSync(file())).toBe(false);
  });

  it('writes the module and puts it after the polyfills, in the lynx environment only', () => {
    const { api, run } = createApi();
    applyIntl(api as never, {
      apis: ['PluralRules'],
      sourceLocale: 'en',
      locales: [],
      polyfillsEntry: '/polyfills',
    });
    expect(fs.readFileSync(file(), 'utf8')).toContain('intl-runtime.js');
    expect(run('lynx', ['/polyfills', 'app-polyfill', 'styles.css'])).toEqual([
      '/polyfills',
      file(),
      'app-polyfill',
      'styles.css',
    ]);
    expect(run('lynx', '/other')).toEqual([file(), '/other']);
    expect(run('lynx', undefined)).toEqual([file()]);
    expect(run('web', ['/polyfills'])).toEqual(['/polyfills']);
  });

  it("leaves the module as it is when it hasn't changed, so a watch build doesn't rebuild it", () => {
    const options = {
      apis: ['PluralRules'] as const,
      sourceLocale: 'en',
      locales: [],
      polyfillsEntry: '/polyfills',
      runtimePath: '/runtime.js',
    };
    applyIntl(createApi().api as never, options);
    const written = fs.statSync(file()).mtimeMs;
    fs.utimesSync(file(), new Date(0), new Date(0));
    applyIntl(createApi().api as never, options);
    expect(fs.statSync(file()).mtimeMs).toBe(0);
    expect(written).toBeGreaterThan(0);
  });

  it("spells out our runtime's Unicode property escapes for PrimJS outside node_modules, in the lynx environment only", async () => {
    const { api, chain } = createApi();
    const runtimePath = '/repo/packages/plugin/dist/intl-runtime.js';
    applyIntl(api as never, {
      apis: ['ListFormat'],
      sourceLocale: 'en',
      locales: [],
      polyfillsEntry: '/polyfills',
      runtimePath,
    });
    expect(chain('web')).toEqual([]);
    expect(chain('lynx')).toEqual([
      {
        name: 'intl-unicode-property-regex',
        // In this repository, the runtime every `intl` list imports isn't in
        // `node_modules`, where the plugin spells out every package's
        // escapes, FormatJS's among them (#316, #473).
        test: runtimePath,
        enforce: 'pre',
        use: [
          {
            name: 'swc',
            loader: 'builtin:swc-loader',
            options: UNICODE_PROPERTY_REGEX_SWC_OPTIONS,
          },
        ],
      },
    ]);
    // What SWC makes of a package's escape has none PrimJS can't compile:
    // here the one FormatJS's ListFormat 9.0 had, for Hebrew's "and".
    const { code } = await rspack.experiments.swc.transform(
      'export const hebrew = (next) => /^\\p{Script=Hebrew}/u.test(next);',
      UNICODE_PROPERTY_REGEX_SWC_OPTIONS,
    );
    expect(code).not.toMatch(/\\p\{/);
    // Hebrew's letters, written out.
    expect(code).toContain('u05D0-');

    // Nor what it makes of our Collator's, punctuation and spaces among them.
    const collator = fs.readFileSync(
      path.join(import.meta.dirname, 'collator.ts'),
      'utf8',
    );
    expect(collator).toMatch(/\\p\{/);
    const { code: collatorCode } = await rspack.experiments.swc.transform(
      collator,
      {
        ...UNICODE_PROPERTY_REGEX_SWC_OPTIONS,
        jsc: { parser: { syntax: 'typescript' } },
      },
    );
    expect(collatorCode).not.toMatch(/\\p\{/);
    // U+3000, the ideographic space, written out.
    expect(collatorCode).toContain('u3000');
  });

  it('leaves an installed runtime to the rule for every package', () => {
    const { api } = createApi();
    applyIntl(api as never, {
      apis: ['ListFormat'],
      sourceLocale: 'en',
      locales: [],
      polyfillsEntry: '/polyfills',
      runtimePath: '/app/node_modules/@blotch/plugin/dist/intl-runtime.js',
    });
    expect(api.modifyBundlerChain).not.toHaveBeenCalled();
  });

  describe('warns about each locale FormatJS has no data for', () => {
    const warnings = (
      apis: Parameters<typeof applyIntl>[1]['apis'],
      sourceLocale: string,
      locales: string[],
    ) => {
      const { api, run, chain } = createApi();
      applyIntl(api as never, {
        apis,
        sourceLocale,
        locales,
        polyfillsEntry: '/polyfills',
        runtimePath: '/repo/intl-runtime.js',
      });
      // The build's hooks, which run once per environment, add none.
      run('lynx', ['/polyfills']);
      run('web', ['/polyfills']);
      chain('lynx');
      return api.logger.warn.mock.calls.map(([message]) => message);
    };

    it('once per locale, naming every API without its data, what it falls back to and the fix', () => {
      expect(
        warnings(['DateTimeFormat', 'RelativeTimeFormat'], 'en-US', [
          'en-GB',
          'en-XA',
        ]),
      ).toEqual([
        "Intl.PluralRules, Intl.NumberFormat, Intl.DateTimeFormat and Intl.RelativeTimeFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so they format en-XA in the phone's language, which differs from phone to phone, or in en-US when the app has no data for that. Leave en-XA out of angular.json's i18n.locales, or list en in its place.",
      ]);
    });

    it('names one API alone, and a locale without a parent to list', () => {
      expect(warnings(['ListFormat'], 'en', ['tlh', 'ain'])).toEqual([
        "Intl.ListFormat: FormatJS has no data for tlh, so it formats tlh in the phone's language, which differs from phone to phone, or in en when the app has no data for that. Leave tlh out of angular.json's i18n.locales.",
        "Intl.ListFormat: FormatJS has no data for ain, so it formats ain in the phone's language, which differs from phone to phone, or in en when the app has no data for that. Leave ain out of angular.json's i18n.locales.",
      ]);
    });

    it('asks for another source locale when the source locale has none', () => {
      expect(warnings(['ListFormat'], 'en-XA', ['fr'])).toEqual([
        "Intl.ListFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so it formats en-XA in the phone's language, which differs from phone to phone, or in fr when the app has no data for that. Set angular.json's i18n.sourceLocale to one it has data for, such as en.",
      ]);
    });

    it("says an API can't format at all when it has no data for any locale", () => {
      expect(warnings(['ListFormat'], 'tlh', [])).toEqual([
        "Intl.ListFormat: FormatJS has no data for tlh, nor for any of the app's locales, so it can't format at all on the phone. Set angular.json's i18n.sourceLocale to one it has data for.",
      ]);
    });

    it("names the fallback of an API without data for any locale's own tag: the data of its language", () => {
      expect(warnings(['NumberFormat'], 'en-XA', [])).toEqual([
        "Intl.PluralRules and Intl.NumberFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so they format en-XA in the phone's language, which differs from phone to phone, or in en when the app has no data for that. Set angular.json's i18n.sourceLocale to one it has data for, such as en.",
      ]);
    });

    it('names the source locale’s language as the fallback of the APIs whose default the setup picks', () => {
      expect(
        warnings(['NumberFormat', 'ListFormat'], 'en-XA', ['fr', 'en']),
      ).toEqual([
        "Intl.PluralRules and Intl.NumberFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so they format en-XA in the phone's language, which differs from phone to phone, or in en when the app has no data for that. Set angular.json's i18n.sourceLocale to one it has data for, such as en.",
        "Intl.ListFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so it formats en-XA in the phone's language, which differs from phone to phone, or in fr when the app has no data for that. Set angular.json's i18n.sourceLocale to one it has data for, such as en.",
      ]);
    });

    it('groups APIs only when they fall back to the same locale', () => {
      expect(warnings(['NumberFormat'], 'az-IR', ['zh-TW', 'en-XA'])).toEqual([
        "Intl.NumberFormat: FormatJS has no data for az-IR (it doesn't use az's for it), so it formats az-IR in the phone's language, which differs from phone to phone, or in zh-TW when the app has no data for that. Set angular.json's i18n.sourceLocale to one it has data for, such as az.",
        "Intl.PluralRules: FormatJS has no data for en-XA (it doesn't use en's for it), so it formats en-XA in the phone's language, which differs from phone to phone, or in az-IR when the app has no data for that. Leave en-XA out of angular.json's i18n.locales, or list en in its place.",
        "Intl.NumberFormat: FormatJS has no data for en-XA (it doesn't use en's for it), so it formats en-XA in the phone's language, which differs from phone to phone, or in zh-TW when the app has no data for that. Leave en-XA out of angular.json's i18n.locales, or list en in its place.",
      ]);
    });

    it('not for locales with data, their own or a parent’s', () => {
      expect(
        warnings(['DateTimeFormat'], 'en-US', ['en-GB', 'fr', 'zh-TW']),
      ).toEqual([]);
    });
  });
});
