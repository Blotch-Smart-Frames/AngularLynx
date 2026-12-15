import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTransformStylesheet } from './component-styles-cache.js';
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
});
