import type { Rule, SchematicContext, Tree } from '@angular-devkit/schematics';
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
 *
 * A base the rule can't read (a package that isn't installed in the
 * workspace, a file outside it) may set a list that the written one replaces.
 * The rule still writes the list, since without the entry the project can't
 * use what it was added for, and warns which base to check.
 */
export const addTsconfigTypes =
  (tsconfigPath: string, entry: string): Rule =>
  (tree: Tree, context: SchematicContext) => {
    if (!tree.exists(tsconfigPath)) return;
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const local = localTypes(tsconfig);
    const inherited = local
      ? { types: local, unread: [] }
      : inheritedTypes(tree, tsconfig, tsconfigPath);
    const list = inherited.types ?? [];
    if (list.includes(entry)) return;
    tsconfig.modify(['compilerOptions', 'types'], [...list, entry]);
    if (inherited.unread.length > 0) {
      context.logger.warn(
        `${tsconfigPath} extends ${inherited.unread.join(', ')}, which ` +
          `couldn't be read, so its compilerOptions.types now lists ` +
          `${list.length > 0 ? 'only what was found and ' : ''}"${entry}". ` +
          'If one of those bases sets types, add its entries to that list.',
      );
    }
  };

/**
 * A tsconfig's own `compilerOptions.types`, if it sets one.
 */
const localTypes = (tsconfig: JSONFile) => {
  const types = tsconfig.get(['compilerOptions', 'types']);
  return Array.isArray(types) ? (types as string[]) : undefined;
};

/**
 * The inherited list, if a base sets one, and the bases outranking it that
 * couldn't be read, any of which could set a list that replaces it.
 */
type Inherited = {
  types: string[] | undefined;
  unread: string[];
};

/**
 * The `types` a tsconfig inherits through `extends`: the list of the nearest
 * config up the chain that sets one, trying the last of an `extends` array
 * first, as it wins in TypeScript's merge. The entries are copied as they
 * are, relative ones too: TypeScript resolves `types` from the directory of
 * the tsconfig being compiled, not of the one that lists them, so `./typings`
 * in a base already means the extending config's `./typings`.
 *
 * A base is found as TypeScript finds it (see {@link resolveBase}), in the
 * schematic's tree, which holds the workspace and its `node_modules`.
 */
const inheritedTypes = (
  tree: Tree,
  tsconfig: JSONFile,
  tsconfigPath: string,
  seen = new Set([tsconfigPath]),
): Inherited => {
  const extendsValue = tsconfig.get(['extends']);
  const bases = (
    Array.isArray(extendsValue) ? extendsValue : [extendsValue]
  ).filter((base): base is string => typeof base === 'string' && base !== '');
  const unread: string[] = [];
  for (const base of bases.reverse()) {
    const resolved = resolveBase(tree, tsconfigPath, base);
    if (resolved === UNREADABLE) {
      unread.push(base);
      continue;
    }
    // A missing base, which TypeScript reports itself, or one read already.
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    const baseConfig = new JSONFile(tree, resolved);
    const own = localTypes(baseConfig);
    if (own) return { types: own, unread };
    const fromBase = inheritedTypes(tree, baseConfig, resolved, seen);
    unread.push(...fromBase.unread);
    if (fromBase.types) return { types: fromBase.types, unread };
  }
  return { types: undefined, unread };
};

/**
 * A base that exists, or may, where the rule can't read it.
 */
const UNREADABLE = Symbol('unreadable');

/**
 * The tree path of an `extends` entry, resolved as TypeScript's
 * `getExtendsConfigPath` does: with either separator, a relative or absolute
 * path from the extending config's directory, also found without its `.json`,
 * and anything else as a package config.
 */
const resolveBase = (
  tree: Tree,
  tsconfigPath: string,
  base: string,
): string | typeof UNREADABLE | undefined => {
  const spec = base.replaceAll('\\', '/');
  // An absolute path is on the disk, not in the workspace.
  if (spec.startsWith('/') || /^[a-z]:\//i.test(spec)) return UNREADABLE;
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    return resolvePackageBase(tree, posix.dirname(tsconfigPath), spec);
  }
  const basePath = posix.join(posix.dirname(tsconfigPath), spec);
  // Outside the workspace, so not in the tree.
  if (basePath.startsWith('../')) return UNREADABLE;
  return [basePath, `${basePath}.json`].find((candidate) =>
    tree.exists(candidate),
  );
};

/**
 * The tree path of a package config, from the `node_modules` nearest the
 * extending config's directory up to the workspace root, as TypeScript's
 * `nodeNextJsonConfigResolver` finds it: through the package's `exports` if it
 * has them, else the file named (with `.json` added if it lacks it), else the
 * package's `tsconfig` field or its `tsconfig.json`. An `exports` map is
 * followed only where it maps the subpath straight to a file; one needing
 * conditions, and a package not installed in the workspace (or hoisted above
 * it), can't be read.
 */
const resolvePackageBase = (
  tree: Tree,
  fromDirectory: string,
  spec: string,
) => {
  const segments = spec.split('/');
  const nameLength = spec.startsWith('@') ? 2 : 1;
  const name = segments.slice(0, nameLength).join('/');
  const subpath = segments.slice(nameLength).join('/');
  for (const directory of ancestors(fromDirectory)) {
    if (posix.basename(directory) === 'node_modules') continue;
    const packageDirectory = posix.join(directory, 'node_modules', name);
    const manifest = readManifest(tree, `${packageDirectory}/package.json`);
    if (manifest?.exports != null) {
      const target = exportsTarget(manifest.exports, subpath);
      if (target === undefined) return UNREADABLE;
      const path = posix.join(packageDirectory, target);
      if (tree.exists(path)) return path;
      continue;
    }
    const candidate = posix.join(packageDirectory, subpath);
    const candidates = [
      candidate.endsWith('.json') ? candidate : `${candidate}.json`,
      ...(subpath === '' && typeof manifest?.tsconfig === 'string'
        ? [posix.join(packageDirectory, manifest.tsconfig)]
        : []),
      posix.join(candidate, 'tsconfig.json'),
    ];
    const found = candidates.find((path) => tree.exists(path));
    if (found) return found;
  }
  return UNREADABLE;
};

/**
 * A directory and each one above it, to the tree's root.
 */
const ancestors = (directory: string) => {
  const directories = [directory];
  for (
    let parent = posix.dirname(directory);
    parent !== directories.at(-1);
    parent = posix.dirname(parent)
  ) {
    directories.push(parent);
  }
  return directories;
};

type Manifest = {
  exports?: unknown;
  tsconfig?: unknown;
};

/**
 * A package's `package.json`, if it has one that parses.
 */
const readManifest = (tree: Tree, path: string) => {
  if (!tree.exists(path)) return undefined;
  try {
    return tree.readJson(path) as Manifest;
  } catch {
    return undefined;
  }
};

/**
 * The file an `exports` map gives a subpath, where it names one plainly: the
 * map as a string, an exact key, or a key with one `*` whose target has one.
 */
const exportsTarget = (exports: unknown, subpath: string) => {
  const key = subpath === '' ? '.' : `./${subpath}`;
  if (typeof exports === 'string') return key === '.' ? exports : undefined;
  if (typeof exports !== 'object' || exports === null) return undefined;
  const map = exports as Record<string, unknown>;
  const exact = map[key];
  if (exact !== undefined) {
    return typeof exact === 'string' ? exact : undefined;
  }
  for (const [pattern, target] of Object.entries(map)) {
    const [prefix, suffix, ...rest] = pattern.split('*');
    if (
      suffix === undefined ||
      rest.length > 0 ||
      typeof target !== 'string' ||
      !key.startsWith(prefix) ||
      !key.endsWith(suffix) ||
      key.length < prefix.length + suffix.length
    ) {
      continue;
    }
    return target.replaceAll(
      '*',
      key.slice(prefix.length, key.length - suffix.length),
    );
  }
  return undefined;
};
