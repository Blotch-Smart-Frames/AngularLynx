import { once } from 'node:events';
import { describe, expect, it } from 'vitest';

import { quoteForCmd, start } from './process.ts';

describe('quoteForCmd', () => {
  it('leaves package names, flags and paths as they are', () => {
    for (const arg of [
      'install',
      '--no',
      '--save-dev',
      '@blotch/angular-lynx-build',
      '@formatjs/intl-locale@5.4.2',
      '--registry=http://localhost:4873/',
      'D:\\a\\_temp\\angular-lynx-e2e-aHaIO7',
      'projects/e2e-prebuilt-library/tsconfig.json',
    ]) {
      expect(quoteForCmd(arg)).toBe(arg);
    }
  });

  // The install that failed the nightly run on Windows (issue #1257): cmd.exe
  // ran `^4.0.0 @formatjs/intl-locale@^5.4.2` as a second command, and took
  // `^` as its escape character.
  it("quotes a peer range's || and ^, so cmd.exe reads them as text", () => {
    expect(
      quoteForCmd('@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0'),
    ).toBe('"@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0"');
    expect(quoteForCmd('@formatjs/intl-locale@^5.4.2')).toBe(
      '"@formatjs/intl-locale@^5.4.2"',
    );
  });

  it("quotes cmd.exe's other operators, and spaces", () => {
    for (const arg of [
      'a&b',
      'a<b',
      'a>b',
      'a|b',
      'C:\\Program Files\\nodejs',
    ]) {
      expect(quoteForCmd(arg)).toBe(`"${arg}"`);
    }
  });

  it('doubles a quote inside, and keeps an empty argument', () => {
    expect(quoteForCmd('say "hi"')).toBe('"say ""hi"""');
    expect(quoteForCmd('')).toBe('""');
  });
});

// Without a shell (every platform but Windows), the arguments reach the
// program as they were given, so they mustn't be quoted.
describe.skipIf(process.platform === 'win32')('start without a shell', () => {
  it('passes a peer range on unchanged', async () => {
    const range = '@formatjs/intl-getcanonicallocales@^3.3.0 || ^4.0.0';
    const { child, output } = start(
      process.execPath,
      ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', range],
      { cwd: process.cwd(), echo: false },
    );
    await once(child, 'close');
    expect(JSON.parse(output())).toEqual([range]);
  });
});
