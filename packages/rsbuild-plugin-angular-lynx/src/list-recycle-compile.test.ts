import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRecyclingListCopies } from './list-recycle-copies.js';
import { takeSourceMap } from './source-map-comment.js';
import { trackSourceMap } from './source-map-edits.js';
import {
  createAngularCompilation,
  DiagnosticModes,
} from './utils/angular/build-internals.js';

/**
 * The copies through Angular's own compiler, as the build runs it
 * (angular.ts): what the unit tests of list-recycle-template.ts and
 * list-recycle-component.ts can't show is that Angular takes the rewritten
 * template, type-checks it, and that what it says of a copy is put back on
 * the original.
 */

// Inside the package, so the project resolves @angular/core and
// @blotch/angular-lynx as an app does. `.angular/` is ignored by git.
const packageDir = fileURLToPath(new URL('..', import.meta.url));

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const CONTACTS = `import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { CONTACTS, type Contact } from './data';

@Component({
  selector: 'app-contacts',
  template: \`
    <list recycle class="list">
      @for (c of contacts(); track c.id; let i = $index) {
        <list-item [estimated-main-axis-size-px]="c.height" (tap)="open(c)">
          <text>{{ i }} {{ c.name }} {{ $count }} {{ c.missing }}</text>
        </list-item>
      } @empty {
        <list-item><text>None</text></list-item>
      }
    </list>
  \`,
  imports: [LYNX_ELEMENTS],
})
export class Contacts {
  readonly contacts = signal<Contact[]>(CONTACTS);
  open(contact: Contact): void {}
}
`;

describe('<list recycle> copies compiled by Angular', () => {
  let project: string;
  const file = (name: string) => path.join(project, 'src/app', name);

  beforeAll(() => {
    // The copies are checked against LynxListFor's real types, from the
    // runtime's build, which turbo runs before this package's tests (`test`
    // depends on `^build`) and a bare `vitest` doesn't.
    const runtimeTypes = path.join(
      packageDir,
      '../runtime/dist/types/blotch-angular-lynx.d.ts',
    );
    if (!fs.existsSync(runtimeTypes)) {
      throw new Error(
        'This test compiles against @blotch/angular-lynx as built. Build it first (npx turbo run build --filter=@blotch/angular-lynx), or run the tests through turbo, which does.',
      );
    }
    fs.mkdirSync(path.join(packageDir, '.angular'), { recursive: true });
    project = fs.mkdtempSync(
      path.join(packageDir, '.angular', 'list-recycle-'),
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
          // Which the copies, under .angular, aren't in: the build gives the
          // compile a tsconfig whose rootDir holds them.
          rootDir: 'src',
        },
        angularCompilerOptions: { strictTemplates: true },
        // As `ng new`'s does: the originals are compiled too.
        include: ['src/**/*.ts'],
      }),
    );
    write(
      file('data.ts'),
      `export type Contact = { id: string; name: string; height: number };
export const CONTACTS: Contact[] = [];
`,
    );
    write(file('contacts.ts'), CONTACTS);
    write(
      file('gallery.ts'),
      `import { Component } from '@angular/core';
import { LynxList, LynxListItem, LynxText } from '@blotch/angular-lynx';

@Component({
  selector: 'app-gallery',
  templateUrl: './gallery.html',
  styleUrl: './gallery.css',
  imports: [LynxList, LynxListItem, LynxText],
})
export class Gallery {
  readonly photos = ['a', 'b'];
}
`,
    );
    write(
      file('gallery.html'),
      `<list recycle>
  @for (photo of photos; track photo) {
    <list-item [full-span]="true"><text>{{ photo }}</text></list-item>
  }
</list>
`,
    );
    write(file('gallery.css'), `.photo { color: red; }\n`);
    write(
      path.join(project, 'src/main.ts'),
      `import { Contacts } from './app/contacts';
import { Gallery } from './app/gallery';
export const app = [Contacts, Gallery];
`,
    );
  });

  afterAll(() => {
    if (project) fs.rmSync(project, { recursive: true, force: true });
  });

  it('compiles each copy, and puts what Angular says of it on its original', async () => {
    const copies = createRecyclingListCopies({
      basePath: project,
      cacheDir: path.join(project, '.angular/cache/recycled-lists'),
      loadCompiler: () => import('@angular/compiler'),
    });
    const updated = await copies.update(
      ['main.ts', 'app/data.ts', 'app/contacts.ts', 'app/gallery.ts'].map(
        (name) => path.join(project, 'src', name),
      ),
    );
    expect(updated.replacementsChanged).toBe(true);
    expect(updated.changed.map((copy) => copies.originalOf(copy))).toEqual([
      file('contacts.ts'),
      file('gallery.html'),
      file('gallery.ts'),
    ]);

    const stylesheets: string[] = [];
    const compilation = await createAngularCompilation(false, true);
    try {
      await compilation.initialize(
        copies.tsconfig(path.join(project, 'tsconfig.json')),
        {
          fileReplacements: copies.fileReplacements(),
          transformStylesheet: async (
            _data,
            _containingFile,
            stylesheetFile,
          ) => {
            stylesheets.push(stylesheetFile!);
            return '';
          },
          processWebWorker: (workerFile) => workerFile,
        },
        { sourcemap: true },
      );

      // The build's emit loop, as angular.ts runs it.
      const emitted = new Map<
        string,
        { code: string; map?: ReturnType<typeof takeSourceMap>['map'] }
      >();
      for (const {
        filename,
        contents,
      } of await compilation.emitAffectedFiles()) {
        if (copies.hasCopy(filename)) continue;
        const copyFile = copies.originalOf(filename) && filename;
        const original = copies.originalOf(filename) ?? filename;
        let module = takeSourceMap(
          typeof contents === 'string'
            ? contents
            : Buffer.from(contents).toString(),
          original,
        );
        if (copyFile) {
          const restored = trackSourceMap(module.code, module.map, (input) =>
            copies.restoreEmitted(input, copyFile),
          );
          module = {
            code: restored.code,
            map: copies.restoreSourceMap(restored.map, copyFile),
          };
        }
        emitted.set(original, module);
      }

      const contacts = emitted.get(file('contacts.ts'))!;
      expect(contacts.code).toContain('"lynxListForOf"');
      expect(contacts.code).toContain('ɵɵpipe(2, "lynxListItems")');
      expect(contacts.code).not.toContain('ɵɵrepeaterCreate');
      expect(contacts.code).toContain(`from './data'`);
      expect(contacts.code).not.toContain(project);
      expect(contacts.map?.sources).toEqual(['contacts.ts']);
      expect(contacts.map?.sourcesContent).toEqual([CONTACTS]);

      const gallery = emitted.get(file('gallery.ts'))!;
      expect(gallery.code).toContain('"lynxListForOf"');
      expect(gallery.code).toContain('"full-span": true');
      expect(gallery.code).not.toContain('ɵɵrepeaterCreate');
      expect(stylesheets).toEqual([file('gallery.css')]);

      // The original, compiled too, and the copy both find the error: it's
      // reported once, on the original's line.
      const diagnostics = copies.restoreDiagnostics(
        await compilation.diagnoseFiles(DiagnosticModes.All),
      );
      expect(diagnostics.errors).toEqual([
        expect.objectContaining({
          text: "TS2339: Property 'missing' does not exist on type 'Contact'.",
          location: expect.objectContaining({
            file: file('contacts.ts'),
            line: 11,
            lineText: CONTACTS.split('\n')[10],
          }),
        }),
      ]);
    } finally {
      await compilation.close?.();
    }
  }, 120_000);
});
