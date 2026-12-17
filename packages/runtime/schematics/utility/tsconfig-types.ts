import type { Rule, Tree } from '@angular-devkit/schematics';
import { JSONFile } from '@schematics/angular/utility/json-file';

/**
 * Adds `entry` to a tsconfig's `compilerOptions.types`, after the entries
 * already there, so TypeScript loads those types for every file of that
 * project. It's how an app names types no source file imports (Vite's
 * `vite/client`, Vitest's `vitest/globals`), rather than with a `.d.ts` in
 * `src/` that references them: that file is app source naming a build tool,
 * which a strict lint or dependency check flags.
 *
 * `ng new` writes `types` in each of its tsconfigs. One that has none gets the
 * list with this entry alone, as Angular's own `ng add @angular/localize`
 * does. A missing tsconfig, or one listing the entry already, is left alone.
 */
export const addTsconfigTypes =
  (tsconfigPath: string, entry: string): Rule =>
  (tree: Tree) => {
    if (!tree.exists(tsconfigPath)) return;
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const types = tsconfig.get(['compilerOptions', 'types']);
    const list = Array.isArray(types) ? (types as string[]) : [];
    if (list.includes(entry)) return;
    tsconfig.modify(['compilerOptions', 'types'], [...list, entry]);
  };
