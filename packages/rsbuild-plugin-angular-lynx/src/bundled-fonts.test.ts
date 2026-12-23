import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyBundledFonts,
  BUNDLED_FONTS_DIR,
  BUNDLED_FONTS_FILE,
  bundledFonts,
  BundledFontsPlugin,
} from './bundled-fonts.js';

/**
 * An `@font-face` rule as Lynx's CSS parser gives it.
 */
const fontFace = (family: string | undefined, src: string | undefined) => ({
  type: 'FontFaceRule',
  style: [
    ...(family === undefined ? [] : [{ name: 'font-family', value: family }]),
    ...(src === undefined ? [] : [{ name: 'src', value: src }]),
  ],
});

/**
 * A `src` with the file embedded, as css.ts leaves it.
 */
const embedded = (text: string, quote = '') =>
  `url(${quote}data:font/ttf;base64,${Buffer.from(text).toString('base64')}${quote}) format('truetype')`;

const read = (cssMap: Parameters<typeof bundledFonts>[0]) =>
  bundledFonts(cssMap).map(({ family, data }) => [family, data.toString()]);

describe('bundledFonts', () => {
  it('reads each embedded font of every stylesheet, with its family unquoted', () => {
    expect(
      read({
        0: [fontFace('Roboto', embedded('one'))],
        1: [
          {
            type: 'StyleRule',
            style: [{ name: 'src', value: embedded('no') }],
          },
          fontFace(`'Inter Bold'`, embedded('two', '"')),
          fontFace('"Lora"', embedded('three', "'")),
        ],
      }),
    ).toEqual([
      ['Roboto', 'one'],
      ['Inter Bold', 'two'],
      ['Lora', 'three'],
    ]);
  });

  it('takes the last declaration of a family, and the first embedded file of its src', () => {
    expect(
      read({
        0: [
          fontFace('Roboto', embedded('old')),
          fontFace(
            'Roboto',
            `local('Roboto'), ${embedded('new')}, ${embedded('next')}`,
          ),
        ],
      }),
    ).toEqual([['Roboto', 'new']]);
  });

  it('leaves a family to Lynx when its last declaration embeds no file', () => {
    expect(
      read({
        0: [
          fontFace('Remote', embedded('old')),
          fontFace('Kept', embedded('one')),
        ],
        1: [
          fontFace('Remote', 'url(https://example.com/a.ttf)'),
          fontFace('Kept', undefined),
        ],
      }),
    ).toEqual([['Kept', 'one']]);
  });

  it('leaves out a font with no embedded file or no family', () => {
    expect(
      read({
        0: [
          fontFace('Remote', 'url(https://example.com/a.ttf)'),
          fontFace('Installed', `local('Georgia')`),
          fontFace('No source', undefined),
          fontFace(undefined, embedded('one')),
          { type: 'FontFaceRule' },
        ],
      }),
    ).toEqual([]);
  });
});

describe('BundledFontsPlugin', () => {
  let outputPath: string;
  beforeEach(() => {
    outputPath = mkdtempSync(path.join(tmpdir(), 'bundled-fonts-'));
  });
  afterEach(() => rmSync(outputPath, { recursive: true, force: true }));

  /**
   * Runs one build per list of bundles, each a chunk group's name and rules.
   */
  const build = async (
    ...builds: [name: string, rules: ReturnType<typeof fontFace>[]][][]
  ) => {
    let start: (compilation: unknown) => void;
    let finish: () => void;
    new BundledFontsPlugin().apply({
      outputPath,
      hooks: {
        thisCompilation: { tap: (_: string, fn: never) => (start = fn) },
        afterEmit: { tap: (_: string, fn: never) => (finish = fn) },
      },
    } as never);
    for (const bundles of builds) {
      const compilation = { entrypoints: new Map([['main', {}]]) };
      start!(compilation);
      const { beforeEncode } = LynxTemplatePlugin.getLynxTemplatePluginHooks(
        compilation as never,
      );
      for (const [name, rules] of bundles) {
        await beforeEncode.promise({
          chunkGroups: [{ name }],
          encodeData: { css: { cssMap: { 0: rules } } },
        } as never);
      }
      finish!();
    }
    const dir = path.join(outputPath, BUNDLED_FONTS_DIR);
    if (!existsSync(dir)) return undefined;
    return Object.fromEntries(
      readdirSync(dir).map((file) => {
        const text = readFileSync(path.join(dir, file), 'utf8');
        return [file, file === BUNDLED_FONTS_FILE ? JSON.parse(text) : text];
      }),
    );
  };

  it('writes the main bundle’s fonts and their list, without a lazy bundle’s', async () => {
    expect(
      await build([
        [
          'main',
          [fontFace('A/B', embedded('one')), fontFace('C', embedded('two'))],
        ],
        ['settings', [fontFace('Lazy', embedded('three'))]],
      ]),
    ).toEqual({
      '0.font': 'one',
      '1.font': 'two',
      [BUNDLED_FONTS_FILE]: [
        { family: 'A/B', file: '0.font' },
        { family: 'C', file: '1.font' },
      ],
    });
  });

  it('writes nothing for an app with no fonts, and removes the last build’s', async () => {
    expect(await build([['main', []]])).toBeUndefined();
    expect(
      await build([['main', [fontFace('A', embedded('one'))]]], [['main', []]]),
    ).toBeUndefined();
  });
});

describe('applyBundledFonts', () => {
  it('adds the plugin to the lynx environment alone', () => {
    let modify: (chain: unknown, utils: unknown) => void;
    applyBundledFonts({
      modifyBundlerChain: (fn: never) => (modify = fn),
    } as never);
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    modify!(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    modify!(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(BundledFontsPlugin);
  });
});
