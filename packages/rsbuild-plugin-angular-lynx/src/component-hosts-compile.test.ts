import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanCompiledOutputForHtmlElements } from './lynx-diagnostics.js';
import { createAngularCompilation } from './utils/angular/build-internals.js';

/**
 * Component hosts through Angular's own compiler, as the build runs it
 * (angular.ts): what the unit tests of component-hosts.ts can't show is that
 * the consts and selectors they read are the ones Angular writes.
 */

// Inside the package, so the project resolves @angular/core as an app does.
// `.angular/` is ignored by git.
const packageDir = fileURLToPath(new URL('..', import.meta.url));

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** The tags the runtime draws, from its own drawn-tags.json. */
const DRAWN_TAGS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    JSON.parse(
      fs.readFileSync(
        path.join(packageDir, '../runtime/drawn-tags.json'),
        'utf-8',
      ),
    ) as Record<string, string>,
  ),
);

describe('component hosts compiled by Angular', () => {
  let project: string;

  beforeAll(() => {
    fs.mkdirSync(path.join(packageDir, '.angular'), { recursive: true });
    project = fs.mkdtempSync(
      path.join(packageDir, '.angular', 'component-hosts-'),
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
      path.join(project, 'src/app/table.ts'),
      `import { Component, input } from '@angular/core';

@Component({
  selector: 'table[appTable], grid.wide',
  template: '<view></view>',
})
export class AppTable {
  readonly appTable = input<string>();
}
`,
    );
    write(
      path.join(project, 'src/app/hosts.ts'),
      `import { Component } from '@angular/core';
import { AppTable } from './table';

@Component({
  selector: 'app-hosts',
  imports: [AppTable],
  template: \`
    <table appTable></table>
    <table [appTable]="kind" title="Rows"></table>
    <grid class="wide"></grid>
    <table appTable ngProjectAs="rows"></table>
    @if (kind) {
      <table appTable #rows (click)="pick()"></table>
    }
    @if (!kind) {}
  \`,
})
export class Hosts {
  readonly kind = 'rows';
  pick(): void {}
}
`,
    );
    write(
      path.join(project, 'src/app/plain.ts'),
      `import { Component } from '@angular/core';
import { AppTable } from './table';

@Component({
  selector: 'app-plain',
  imports: [AppTable],
  template: '<table></table><grid></grid>',
})
export class Plain {}
`,
    );
  });

  afterAll(() => {
    fs.rmSync(project, { recursive: true, force: true });
  });

  it("reports only the elements no component's selector matches", async () => {
    const compilation = await createAngularCompilation(false, true);
    try {
      await compilation.initialize(
        path.join(project, 'tsconfig.json'),
        {
          transformStylesheet: () => Promise.resolve(''),
          processWebWorker: (workerFile) => workerFile,
        },
        {},
      );
      const files = new Map<string, string | Uint8Array>(
        [...(await compilation.emitAffectedFiles())].map(
          ({ filename, contents }) => [filename, contents],
        ),
      );
      expect(
        scanCompiledOutputForHtmlElements(files, DRAWN_TAGS).map(
          ({ file, message }) =>
            `${path.basename(file)} ${/<(\w+)>/.exec(message)![1]!}`,
        ),
      ).toEqual(['plain.ts table', 'plain.ts grid']);
    } finally {
      await compilation.close?.();
    }
  }, 120_000);
});
