import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';
import { bundleEntryName } from './budgets-plugin.js';

const PLUGIN_NAME = 'angular-lynx-bundled-fonts';

/**
 * The folder the `lynx` environment writes beside its bundle, which `ng build
 * --platform ios|android` copies into the app with it. The shells register
 * its fonts before they load the bundle (`BundledFonts` in each of
 * packages/native's templates, which read it under the same name).
 *
 * The fonts are in the bundle too, as the data URIs css.ts makes of them, but
 * Lynx starts to load one of those only when it lays out the first text that
 * names it. That text is drawn in a fallback font, and on some cold starts
 * stays in it.
 */
export const BUNDLED_FONTS_DIR = 'angular-lynx-fonts';

/** The list of the fonts in BUNDLED_FONTS_DIR. */
export const BUNDLED_FONTS_FILE = 'fonts.json';

/** A font of the app's main bundle: its `@font-face` name and its file. */
export type BundledFont = {
  readonly family: string;
  readonly data: Buffer;
};

/** The parts read here of a rule as Lynx's CSS parser gives it. */
type StyleNode = {
  readonly type: string;
  readonly style?: readonly {
    readonly name: string;
    readonly value: string;
  }[];
};

/** A Base64 data URI in a `src`, quoted or not. */
const DATA_URL = /url\(\s*["']?data:[^,)]*;base64,([\d+/=A-Za-z]+)["']?\s*\)/;

/**
 * The fonts that rules declare with `@font-face`, by the first embedded file
 * of each `src`. A family declared twice has the last one's, as in CSS. A font
 * that isn't embedded (an `https:` URL, `local()`) is left to Lynx, even when
 * an earlier declaration of its family is: the shell would register that one
 * in its place.
 *
 * @param cssMap - A bundle's rules, by stylesheet.
 */
export const bundledFonts = (
  cssMap: Readonly<Record<string, readonly StyleNode[]>>,
): BundledFont[] => {
  const fonts = new Map<string, BundledFont>();
  for (const rule of Object.values(cssMap).flat()) {
    if (rule.type !== 'FontFaceRule') continue;
    const descriptor = (name: string): string | undefined =>
      rule.style?.filter((declaration) => declaration.name === name).pop()
        ?.value;
    // Lynx looks a family up without its quotes.
    const family = descriptor('font-family')?.replaceAll(
      /^["'\s]+|["'\s]+$/g,
      '',
    );
    const src = descriptor('src');
    // Without both, a rule declares no font, so it replaces none either.
    if (!family || !src) continue;
    const base64 = DATA_URL.exec(src)?.[1];
    if (base64) {
      fonts.set(family, { family, data: Buffer.from(base64, 'base64') });
    } else {
      fonts.delete(family);
    }
  }
  return [...fonts.values()];
};

/**
 * Writes the main bundle's fonts to BUNDLED_FONTS_DIR. A lazy bundle's fonts
 * aren't needed for the first screen, so registering them would only cost
 * time at launch.
 */
export class BundledFontsPlugin {
  apply(compiler: Rspack.Compiler): void {
    let fonts: BundledFont[] = [];
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      fonts = [];
      LynxTemplatePlugin.getLynxTemplatePluginHooks(
        compilation as unknown as Parameters<
          typeof LynxTemplatePlugin.getLynxTemplatePluginHooks
        >[0],
      ).beforeEncode.tap(PLUGIN_NAME, (args) => {
        if (
          bundleEntryName(args.chunkGroups, compilation.entrypoints) === 'main'
        ) {
          fonts = bundledFonts(
            args.encodeData.css.cssMap as Record<string, StyleNode[]>,
          );
        }
        return args;
      });
    });
    // Written once the bundle is out, rather than emitted as assets, like
    // NATIVE_FEATURES_FILE: the bundle holds the fonts already, so counting
    // these copies would double them in angular.json's budgets.
    compiler.hooks.afterEmit.tap(PLUGIN_NAME, () => {
      const dir = path.join(compiler.outputPath, BUNDLED_FONTS_DIR);
      rmSync(dir, { recursive: true, force: true });
      if (fonts.length === 0) return;
      mkdirSync(dir, { recursive: true });
      // Numbered files: a family's name can hold what a file's name can't.
      const list = fonts.map(({ family }, index) => ({
        family,
        file: `${index}.font`,
      }));
      for (const [index, { data }] of fonts.entries()) {
        writeFileSync(path.join(dir, `${index}.font`), data);
      }
      writeFileSync(
        path.join(dir, BUNDLED_FONTS_FILE),
        `${JSON.stringify(list, null, 2)}\n`,
      );
    });
  }
}

/**
 * Adds BundledFontsPlugin to the `lynx` environment, the one the native
 * builder takes its bundle from. A browser loads the web preview's fonts.
 */
export const applyBundledFonts = (
  api: Pick<RsbuildPluginAPI, 'modifyBundlerChain'>,
): void => {
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain.plugin(PLUGIN_NAME).use(BundledFontsPlugin);
  });
};
