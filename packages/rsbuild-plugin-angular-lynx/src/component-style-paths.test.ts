import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';
import { afterAll, describe, expect, it } from 'vitest';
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
    // Tailwind scans an @source from the stylesheet's folder, never a package.
    [
      '@source "components/**/*.html";',
      '@source "../../../src/app/card/components/**/*.html";',
    ],
    ['@source not "legacy";', '@source not "../../../src/app/card/legacy";'],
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
    // A bare name with no file of that name beside the stylesheet: a package.
    '@import "theme.css";',
    "@reference 'theme.css';",
    // An @source that's already absolute.
    '@source "/app/src/**/*.html";',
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

  describe('a bare @import of a file beside the stylesheet', () => {
    // As esbuild (Angular's web build) and css-loader do, a bare @import
    // resolves beside the stylesheet first, and from node_modules after.
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'style-paths-'));
    const card = path.join(project, 'src', 'app', 'card');
    const cache = path.join(project, 'node_modules', '.cache', 'css');
    fs.mkdirSync(card, { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(
      path.join(card, 'theme.css'),
      '@theme { --color-brand: #123456; }\n',
    );

    afterAll(() => {
      fs.rmSync(project, { recursive: true, force: true });
    });

    it('rebases it onto the file, for a plain CSS stylesheet', () => {
      const rebased = rebaseStylesheetPaths(
        '@import "theme.css";\n@import "tailwindcss";',
        card,
        cache,
      );

      expect(rebased).toBe(
        '@import "../../../src/app/card/theme.css";\n@import "tailwindcss";',
      );
      // css-loader finds it from the cache folder.
      expect(
        fs.existsSync(path.resolve(cache, '../../../src/app/card/theme.css')),
      ).toBe(true);
    });

    it('lets Tailwind 4, which reads a bare name as a package, import it', async () => {
      const file = path.join(cache, 'card.css');
      const css = rebaseStylesheetPaths(
        '@import "theme.css";\n.a { @apply bg-brand; }',
        card,
        cache,
      );
      fs.writeFileSync(file, css);

      const { css: compiled } = await postcss([
        tailwindcss({ base: project }),
      ]).process(css, { from: file });

      expect(compiled).toContain('background-color: var(--color-brand);');
    });
  });
});
