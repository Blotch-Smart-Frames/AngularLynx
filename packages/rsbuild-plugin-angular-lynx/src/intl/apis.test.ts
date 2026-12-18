import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  INTL_APIS,
  intlApiPackages,
  parseIntlOption,
  resolveIntlApis,
} from './apis';

describe('parseIntlOption', () => {
  it('is empty when the option is unset', () => {
    expect(parseIntlOption(undefined, 'angular.json')).toEqual([]);
    expect(parseIntlOption(null, 'angular.json')).toEqual([]);
  });

  it('takes a list of the APIs, or one alone', () => {
    expect(parseIntlOption(['NumberFormat', 'Collator'], 'x')).toEqual([
      'NumberFormat',
      'Collator',
    ]);
    expect(parseIntlOption('DisplayNames', 'x')).toEqual(['DisplayNames']);
    expect(parseIntlOption([...INTL_APIS], 'x')).toEqual([...INTL_APIS]);
  });

  it('names the ones it has no polyfill for, and where they were written', () => {
    expect(() =>
      parseIntlOption(
        ['DurationFormat', 'NumberFormat', 1],
        'pluginAngularLynx()',
      ),
    ).toThrow(
      'pluginAngularLynx(): `intl` lists "DurationFormat", 1, which the build can\'t add. It takes any of Collator, DateTimeFormat, DisplayNames, ListFormat, NumberFormat, PluralRules, RelativeTimeFormat, Segmenter.',
    );
  });
});

describe('resolveIntlApis', () => {
  it('adds the APIs each polyfill calls, in the order they load', () => {
    expect(resolveIntlApis(['DateTimeFormat'])).toEqual([
      'PluralRules',
      'NumberFormat',
      'DateTimeFormat',
    ]);
    expect(resolveIntlApis(['RelativeTimeFormat'])).toEqual([
      'PluralRules',
      'NumberFormat',
      'RelativeTimeFormat',
    ]);
    expect(resolveIntlApis(['Collator', 'DisplayNames'])).toEqual([
      'DisplayNames',
      'Collator',
    ]);
    expect(resolveIntlApis(['Collator', 'Segmenter', 'ListFormat'])).toEqual([
      'ListFormat',
      'Segmenter',
      'Collator',
    ]);
    expect(resolveIntlApis(['NumberFormat', 'NumberFormat'])).toEqual([
      'PluralRules',
      'NumberFormat',
    ]);
  });
});

describe('intlApiPackages', () => {
  it("lists FormatJS's package for each API but the Collator, which is ours", () => {
    expect(
      intlApiPackages(
        resolveIntlApis(['ListFormat', 'Collator', 'NumberFormat']),
      ),
    ).toEqual([
      {
        api: 'PluralRules',
        package: '@formatjs/intl-pluralrules',
        perLanguage: true,
        ownData: false,
        settableDefault: true,
      },
      {
        api: 'NumberFormat',
        package: '@formatjs/intl-numberformat',
        perLanguage: false,
        ownData: false,
        settableDefault: true,
      },
      {
        api: 'ListFormat',
        package: '@formatjs/intl-listformat',
        perLanguage: false,
        ownData: false,
        settableDefault: false,
      },
    ]);
  });

  it("marks the Segmenter's polyfill as carrying every locale's data", () => {
    expect(intlApiPackages(['Segmenter'])).toEqual([
      {
        api: 'Segmenter',
        package: '@formatjs/intl-segmenter',
        perLanguage: false,
        ownData: true,
        settableDefault: false,
      },
    ]);
  });
});

describe('INTL_APIS', () => {
  // The builder's schema checks angular.json's `intl` before the plugin
  // reads it, so an API missing there is refused even though the plugin
  // takes it. The build package depends on this one, so the test reads its
  // schema rather than importing it.
  it("is the application builder's `intl` enum", () => {
    const schema = JSON.parse(
      fs.readFileSync(
        path.join(
          import.meta.dirname,
          '../../../build/builders/application/schema.json',
        ),
        'utf-8',
      ),
    );
    expect(schema.properties.intl.items.enum).toEqual([...INTL_APIS]);
  });
});
