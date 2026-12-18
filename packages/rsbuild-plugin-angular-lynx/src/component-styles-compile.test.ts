import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';
import { createTransformStylesheet } from './component-styles-cache.js';
import { extractComponentStyles } from './component-styles.js';
import { createAngularCompilation } from './utils/angular/build-internals.js';

/**
 * A component's stylesheets through Angular's own compiler, as the build runs
 * it (angular.ts): what the unit tests of component-styles-cache.ts can't
 * show is what Angular's compiler host hands the callback. Since
 * @angular/build 22.2.4 it hands `''` for a `styleUrl` file, which shipped
 * every such component without its styles.
 */

// Inside the package, so the project resolves @angular/core as an app does.
// `.angular/` is ignored by git.
const packageDir = fileURLToPath(new URL('..', import.meta.url));

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe('component stylesheets compiled by Angular', () => {
  let project: string;

  beforeAll(() => {
    fs.mkdirSync(path.join(packageDir, '.angular'), { recursive: true });
    project = fs.mkdtempSync(
      path.join(packageDir, '.angular', 'component-styles-'),
    );
    write(
      path.join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'preserve',
          moduleResolution: 'bundler',
          skipLibCheck: true,
          types: [],
        },
        include: ['src/**/*.ts'],
      }),
    );
    write(
      path.join(project, 'src/app/card.ts'),
      `import { Component } from '@angular/core';

@Component({
  selector: 'app-card',
  template: '<view class="from-url from-inline"></view>',
  styleUrl: './card.css',
  styles: ['.from-inline { opacity: 0.5; }'],
})
export class Card {}
`,
    );
    write(
      path.join(project, 'src/app/card.css'),
      '.from-url { border-width: 3px; }\n',
    );
  });

  afterAll(() => {
    fs.rmSync(project, { recursive: true, force: true });
  });

  it('embeds both the styleUrl file and the inline styles', async () => {
    const compilation = await createAngularCompilation(false, true);
    try {
      await compilation.initialize(
        path.join(project, 'tsconfig.json'),
        {
          transformStylesheet: createTransformStylesheet({
            basePath: project,
            cacheDir: project,
          }),
          processWebWorker: (workerFile) => workerFile,
        },
        {},
      );
      const card = [...(await compilation.emitAffectedFiles())].find(
        ({ filename }) => filename.endsWith('card.ts'),
      );
      const code =
        typeof card?.contents === 'string'
          ? card.contents
          : Buffer.from(card!.contents).toString();
      expect(code).toContain('border-width: 3px');
      expect(code).toContain('opacity: 0.5');
    } finally {
      await compilation.close?.();
    }
  }, 120_000);
  it("resolves a relative @reference from the component's folder, though Tailwind compiles the CSS from the cache folder", async () => {
    // The global styles, which a component's stylesheets @reference for the
    // theme, and a component two folders down that names them relative to
    // itself in its styleUrl file and its inline styles, as on the web.
    write(
      path.join(project, 'src/styles.css'),
      '@theme { --color-brand: #123456; --color-tint: #654321; }\n',
    );
    write(
      path.join(project, 'src/app/deep/badge.ts'),
      `import { Component } from '@angular/core';

@Component({
  selector: 'app-badge',
  template: '<view class="badge tint"></view>',
  styleUrl: './badge.css',
  styles: ['@reference "../../styles.css"; .tint { @apply text-tint; }'],
})
export class Badge {}
`,
    );
    write(
      path.join(project, 'src/app/deep/badge.css'),
      '@reference "../../styles.css";\n.badge { @apply bg-brand; }\n',
    );
    // Where angular.ts writes the extracted CSS: node_modules/.cache.
    const cacheDir = path.join(
      project,
      'node_modules',
      '.cache',
      'angular-lynx-css',
    );
    fs.mkdirSync(cacheDir, { recursive: true });

    const compilation = await createAngularCompilation(false, true);
    try {
      await compilation.initialize(
        path.join(project, 'tsconfig.json'),
        {
          transformStylesheet: createTransformStylesheet({
            basePath: project,
            cacheDir,
          }),
          processWebWorker: (workerFile) => workerFile,
        },
        {},
      );
      const badgeFile = path.join(project, 'src/app/deep/badge.ts');
      const badge = [...(await compilation.emitAffectedFiles())].find(
        ({ filename }) => filename.endsWith('badge.ts'),
      );
      const code =
        typeof badge?.contents === 'string'
          ? badge.contents
          : Buffer.from(badge!.contents).toString();
      const [component] = extractComponentStyles(code, badgeFile).components;

      // Each stylesheet as the build compiles it: written to the cache folder
      // and run through Tailwind from there.
      const compiled = await Promise.all(
        component!.stylesheets.map(async (css, index) => {
          const file = path.join(cacheDir, `badge.${index}.css`);
          fs.writeFileSync(file, css);
          return (
            await postcss([tailwindcss({ base: project })]).process(css, {
              from: file,
            })
          ).css;
        }),
      );
      // `@reference` brings in the theme, with its values as fallbacks.
      expect(compiled.join('\n')).toContain(
        'background-color: var(--color-brand, #123456);',
      );
      expect(compiled.join('\n')).toContain(
        'color: var(--color-tint, #654321);',
      );
    } finally {
      await compilation.close?.();
    }
  }, 120_000);
});
