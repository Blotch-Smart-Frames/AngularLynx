import type { Rule, Tree } from '@angular-devkit/schematics';
import { JSONFile } from '@schematics/angular/utility/json-file';
import { posix } from 'node:path';

/**
 * Adds `entry` to a tsconfig's `compilerOptions.types`, after the entries
 * already there, so TypeScript loads those types for every file of that
 * project. It's how an app names types no source file imports (Vite's
 * `vite/client`, Vitest's `vitest/globals`), rather than with a `.d.ts` in
 * `src/` that references them: that file is app source naming a build tool,
 * which a strict lint or dependency check flags.
 *
 * `ng new` writes `types` in each of its tsconfigs. One without a list of its
 * own gets the list it inherits through `extends` (see {@link inheritedTypes})
 * and this entry, since a local list replaces an inherited one rather than
 * adding to it. One that inherits none gets this entry alone, as Angular's own
 * `ng add @angular/localize` does. A missing tsconfig, or one listing the
 * entry already, is left alone.
 */
export const addTsconfigTypes =
  (tsconfigPath: string, entry: string): Rule =>
  (tree: Tree) => {
    if (!tree.exists(tsconfigPath)) return;
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const list =
      localTypes(tsconfig) ??
      inheritedTypes(tree, tsconfig, tsconfigPath) ??
      [];
    if (list.includes(entry)) return;
    tsconfig.modify(['compilerOptions', 'types'], [...list, entry]);
  };

/**
 * A tsconfig's own `compilerOptions.types`, if it sets one.
 */
const localTypes = (tsconfig: JSONFile) => {
  const types = tsconfig.get(['compilerOptions', 'types']);
  return Array.isArray(types) ? (types as string[]) : undefined;
};

/**
 * The `types` a tsconfig inherits through `extends`: the list of the nearest
 * config up the chain that sets one, trying the last of an `extends` array
 * first, as it wins in TypeScript's merge. The entries are copied as they
 * are, relative ones too: TypeScript resolves `types` from the directory of
 * the tsconfig being compiled, not of the one that lists them, so `./typings`
 * in a base already means the extending config's `./typings`.
 *
 * Only configs in the workspace are read: one from a package
 * (`@tsconfig/strictest`) isn't in the schematic's tree, so a list it sets
 * isn't kept.
 */
const inheritedTypes = (
  tree: Tree,
  tsconfig: JSONFile,
  tsconfigPath: string,
  seen = new Set([tsconfigPath]),
): string[] | undefined => {
  const extendsValue = tsconfig.get(['extends']);
  const bases = (
    Array.isArray(extendsValue) ? extendsValue : [extendsValue]
  ).filter(
    (base): base is string =>
      typeof base === 'string' &&
      (base.startsWith('./') || base.startsWith('../')),
  );
  for (const base of bases.reverse()) {
    const basePath = resolveBase(tree, tsconfigPath, base);
    if (!basePath || seen.has(basePath)) continue;
    seen.add(basePath);
    const baseConfig = new JSONFile(tree, basePath);
    const types =
      localTypes(baseConfig) ??
      inheritedTypes(tree, baseConfig, basePath, seen);
    if (types) return types;
  }
  return undefined;
};

/**
 * The path of a relative `extends` entry, which TypeScript also finds
 * without its `.json`.
 */
const resolveBase = (tree: Tree, tsconfigPath: string, base: string) => {
  const basePath = posix.join(posix.dirname(tsconfigPath), base);
  // Outside the workspace, so not in the tree.
  if (basePath.startsWith('../')) return undefined;
  return [basePath, `${basePath}.json`].find((candidate) =>
    tree.exists(candidate),
  );
};
