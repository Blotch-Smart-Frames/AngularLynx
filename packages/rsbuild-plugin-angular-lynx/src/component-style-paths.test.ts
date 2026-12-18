import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rebaseStylesheetPaths } from './component-style-paths';

describe('rebaseStylesheetPaths', () => {
  // A component's folder, and the cache folder the build compiles its
  // extracted CSS from (angular.ts).
  const from = path.join('/app', 'src', 'app', 'card');
  const to = path.join('/app', 'node_modules', '.cache', 'angular-lynx-css');
  const rebase = (css: string) => rebaseStylesheetPaths(css, from, to);

  it.each([
    ['@reference "../../styles.css";', '@reference "../../../src/styles.css";'],
    [
      "@import './card.theme.css';",
      "@import '../../../src/app/card/card.theme.css';",
    ],
    [
      '@import "../../theme.css" layer(theme);',
      '@import "../../../src/theme.css" layer(theme);',
    ],
    ['@import url(../../theme.css);', '@import url(../../../src/theme.css);'],
    [
      '@config "./tailwind.config.js";',
      '@config "../../../src/app/card/tailwind.config.js";',
    ],
    ['@plugin "../plugin.js";', '@plugin "../../../src/app/plugin.js";'],
    ['@source "../**/*.html";', '@source "../../../src/app/**/*.html";'],
    ['@source not "./legacy";', '@source not "../../../src/app/card/legacy";'],
    [
      '.a { background-image: url("./bg.png"); }',
      '.a { background-image: url("../../../src/app/card/bg.png"); }',
    ],
    [
      '@font-face { src: url(fonts/a.ttf) format("truetype"); }',
      '@font-face { src: url(../../../src/app/card/fonts/a.ttf) format("truetype"); }',
    ],
  ])('rebases %s onto the folder the CSS is compiled from', (css, rebased) => {
    expect(rebase(css)).toBe(rebased);
  });

  it('rebases every path a stylesheet names, nested ones too', () => {
    expect(
      rebase(
        '@reference "../../styles.css";\n@media (min-width: 1px) { .a { background: url(./a.png) no-repeat, url(./b.png); } }',
      ),
    ).toBe(
      '@reference "../../../src/styles.css";\n@media (min-width: 1px) { .a { background: url(../../../src/app/card/a.png) no-repeat, url(../../../src/app/card/b.png); } }',
    );
  });

  it('keeps a path explicitly relative when it lands under the compile folder', () => {
    expect(
      rebaseStylesheetPaths(
        '@reference "./styles.css";',
        path.join(to, 'x'),
        to,
      ),
    ).toBe('@reference "./x/styles.css";');
  });

  it.each([
    // Packages, which Tailwind and css-loader resolve from node_modules.
    '@import "tailwindcss";',
    "@reference '@blotch/ui/theme.css';",
    '@plugin "@tailwindcss/typography";',
    // A bare name in an at-rule's string is a package to Tailwind.
    '@import "theme.css";',
    // Tailwind's inline safelist names classes, not files.
    '@source inline("underline");',
    '@source not inline("underline");',
    // Absolute and other non-relative URLs.
    '@import url(/theme.css);',
    '.a { background: url(/bg.png); }',
    '.a { background: url("https://example.com/bg.png"); }',
    '.a { background: url(data:image/png;base64,AAAA); }',
    '.a { filter: url(#blur); }',
    '.a { background: url(~pkg/bg.png); }',
    '.a { background: url(); }',
    // At-rules and declarations that name no file.
    '@import "tailwindcss"; @media (min-width: 1px) { .a { color: red; } }',
    '@import;',
  ])('leaves %s as it is', (css) => {
    expect(rebase(css)).toBe(css);
  });

  it("returns CSS PostCSS can't parse unchanged, for the build to report", () => {
    // SCSS's line comments, say: the stylesheet's own compile reports it.
    const css = '// note\n@reference "../../styles.css"; .a { color: red';
    expect(rebase(css)).toBe(css);
  });

  it('returns CSS that names no file without parsing it', () => {
    const css = '.a { color: red }}}';
    expect(rebase(css)).toBe(css);
  });
});
