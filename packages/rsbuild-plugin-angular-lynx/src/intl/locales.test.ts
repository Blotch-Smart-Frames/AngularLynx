import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appLocales,
  claimsSupport,
  dataLocaleCandidates,
  findDataLocale,
  loadLocaleMatcher,
  loadSupportedLocales,
  usesData,
} from './locales';

describe('appLocales', () => {
  it('puts the source locale first, canonicalized, without repeats', () => {
    expect(appLocales('en-us', ['fr', 'EN-US', 'zh-hant-tw'])).toEqual([
      'en-US',
      'fr',
      'zh-Hant-TW',
    ]);
  });

  it('names a locale that is no locale', () => {
    expect(() => appLocales('en-US', ['not a locale'])).toThrow(
      'angular.json\'s i18n lists "not a locale", which isn\'t a locale.',
    );
  });
});

describe('dataLocaleCandidates', () => {
  it("tries the script a tag implies before the tag's shorter forms", () => {
    expect(dataLocaleCandidates('zh-TW')).toEqual([
      'zh-TW',
      'zh-Hant-TW',
      'zh-Hant',
      'zh',
    ]);
    expect(dataLocaleCandidates('en-US')).toEqual([
      'en-US',
      'en-Latn-US',
      'en-Latn',
      'en',
    ]);
  });

  it('leaves out Unicode extensions', () => {
    expect(dataLocaleCandidates('de-DE-u-co-phonebk')[0]).toBe('de-DE');
  });
});

describe('findDataLocale', () => {
  const files = new Set(['en', 'en-GB', 'zh', 'zh-Hant', 'pt', 'pt-PT']);
  const has = (tag: string) => files.has(tag);

  it('finds the data that serves a tag', () => {
    expect(findDataLocale('en-US', has)).toBe('en');
    expect(findDataLocale('en-GB', has)).toBe('en-GB');
    expect(findDataLocale('zh-TW', has)).toBe('zh-Hant');
    expect(findDataLocale('zh-CN', has)).toBe('zh');
    expect(findDataLocale('pt-BR', has)).toBe('pt');
    expect(findDataLocale('pt-PT', has)).toBe('pt-PT');
  });

  it("is undefined when there's none", () => {
    expect(findDataLocale('tlh', has)).toBeUndefined();
  });
});

describe("FormatJS's matcher", () => {
  // Its packages are this package's dev dependencies, as an app's own.
  const formatJs = path.resolve(
    import.meta.dirname,
    '../../../../node_modules/@formatjs/intl-pluralrules',
  );

  it("disagrees with its own supportedLocalesOf on a language's only data for another script (formatjs/formatjs#8512)", () => {
    const match = loadLocaleMatcher(formatJs);
    const supported = loadSupportedLocales(formatJs);
    expect(usesData(match, 'zh-TW', 'zh')).toBe(false);
    expect(claimsSupport(supported, 'zh-TW', 'zh')).toBe(true);
    // A pseudo-locale, neither.
    expect(usesData(match, 'en-XA', 'en')).toBe(false);
    expect(claimsSupport(supported, 'en-XA', 'en')).toBe(false);
  });

  it('is none where it can’t be loaded, and claims nothing then', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'matcher-'));
    try {
      expect(loadLocaleMatcher(elsewhere)).toBeUndefined();
      expect(loadSupportedLocales(elsewhere)).toBeUndefined();
      // A release without the functions.
      const dir = path.join(
        elsewhere,
        'node_modules/@formatjs/intl-localematcher',
      );
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};');
      expect(loadLocaleMatcher(elsewhere)).toBeUndefined();
      expect(loadSupportedLocales(elsewhere)).toBeUndefined();
      expect(usesData(undefined, 'zh-TW', 'zh')).toBe(true);
      expect(claimsSupport(undefined, 'zh-TW', 'zh')).toBe(false);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
