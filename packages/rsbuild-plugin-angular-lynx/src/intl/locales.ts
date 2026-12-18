import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * The locales an app is built for: angular.json's `i18n.sourceLocale` first,
 * then each of `i18n.locales`, canonicalized (`en-us` becomes `en-US`) and
 * without repeats. The source locale comes first because it's the fallback
 * when the phone's language isn't one of them.
 */
export const appLocales = (
  sourceLocale: string,
  locales: readonly string[],
): string[] => {
  const tags = [sourceLocale, ...locales].map((tag) => {
    try {
      return Intl.getCanonicalLocales(tag)[0]!;
    } catch {
      throw new Error(
        `angular.json's i18n lists ${JSON.stringify(tag)}, which isn't a locale. Use a BCP 47 tag such as "fr" or "pt-BR".`,
      );
    }
  });
  return [...new Set(tags)];
};

/**
 * The tags whose data could serve `tag`, most specific first. FormatJS has
 * data for `en` but not `en-US`, for `zh-Hant` but not `zh-TW`, and for `pt`
 * (Brazilian) and `pt-PT`, so the tag alone isn't enough: `zh-TW` has to find
 * `zh-Hant` before it falls back to `zh`, whose data is Simplified Chinese.
 * So the script that the tag implies (its likely subtags) comes before the
 * tag's own shorter forms.
 */
export const dataLocaleCandidates = (tag: string): string[] => {
  const locale = new Intl.Locale(tag);
  const max = locale.maximize();
  const truncations = (name: string): string[] => {
    const parts = name.split('-');
    return parts.map((_, end) => parts.slice(0, parts.length - end).join('-'));
  };
  const candidates = [
    locale.baseName,
    `${max.language}-${max.script}-${max.region}`,
    `${max.language}-${max.script}`,
    ...truncations(locale.baseName),
  ];
  return [...new Set(candidates)];
};

/**
 * The tag of the data that serves `tag`, as {@link dataLocaleCandidates}
 * orders them, or `undefined` when there's none.
 *
 * @param has - Whether there's data for a tag.
 */
export const findDataLocale = (
  tag: string,
  has: (candidate: string) => boolean,
): string | undefined => dataLocaleCandidates(tag).find(has);

/**
 * FormatJS's locale matcher, `match()` from `@formatjs/intl-localematcher`:
 * which of `available` serves `requested`, or `defaultLocale` when none does.
 */
export type LocaleMatch = (
  requested: readonly string[],
  available: readonly string[],
  defaultLocale: string,
) => string;

/**
 * An export of `@formatjs/intl-localematcher`, as the FormatJS package in
 * `dir` resolves it, or `undefined` when there's no such function.
 */
const localeMatcherExport = (dir: string, name: string): unknown => {
  try {
    const exported = (
      createRequire(path.join(dir, 'package.json'))(
        '@formatjs/intl-localematcher',
      ) as Record<string, unknown>
    )[name];
    return typeof exported === 'function' ? exported : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The locale matcher the FormatJS package in `dir` resolves locales with, as
 * the app installed it, or `undefined` when it can't be loaded.
 */
export const loadLocaleMatcher = (dir: string): LocaleMatch | undefined =>
  localeMatcherExport(dir, 'match') as LocaleMatch | undefined;

/**
 * `FilterLocales()` from `@formatjs/intl-localematcher`, which FormatJS's
 * `supportedLocalesOf` calls: which of `requested` the `available` data
 * serves, by the `best fit` matcher.
 */
export type SupportedLocales = (
  available: readonly string[],
  requested: readonly string[],
  matcher: 'best fit',
) => string[];

/**
 * The `supportedLocalesOf` filter of the FormatJS package in `dir`, or
 * `undefined` when it can't be loaded.
 */
export const loadSupportedLocales = (
  dir: string,
): SupportedLocales | undefined =>
  localeMatcherExport(dir, 'FilterLocales') as SupportedLocales | undefined;

/**
 * Whether FormatJS uses `dataLocale`'s data for `tag`. Its best-fit matcher,
 * the default, measures how far apart two locales are, as ICU's does, so it
 * doesn't always take a shorter form of the tag: it matches a pseudo-locale
 * (`en-XA`, `ar-XB`) only to data of its own, and `az-IR` (Arabic script) not
 * to `az` (Latin). Given no data that serves it, FormatJS uses its default
 * locale.
 *
 * @param match - FormatJS's matcher, or none to take every candidate.
 */
export const usesData = (
  match: LocaleMatch | undefined,
  tag: string,
  dataLocale: string,
): boolean =>
  match === undefined || match([tag], [dataLocale], 'und') === dataLocale;

/**
 * Whether FormatJS's `supportedLocalesOf` says `dataLocale`'s data serves
 * `tag`. Where it does and {@link usesData} says the constructors don't use
 * it, as for `zh`'s plural rules and `zh-TW`, the two disagree
 * (formatjs/formatjs#8512); for a pseudo-locale, they agree it doesn't.
 *
 * @param supported - FormatJS's filter, or none to claim nothing.
 */
export const claimsSupport = (
  supported: SupportedLocales | undefined,
  tag: string,
  dataLocale: string,
): boolean =>
  supported !== undefined &&
  supported([dataLocale], [tag], 'best fit').length > 0;
