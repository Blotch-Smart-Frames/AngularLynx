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
 * own gets the list it inherits through `extends` (see {@link effectiveList})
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
    const types = effectiveList(tree, tsconfigPath, TYPES);
    const list = types.found?.entries ?? [];
    if (list.includes(entry)) return;
    new JSONFile(tree, tsconfigPath).modify(TYPES, [...list, entry]);
    warnUnreadBases(context, tsconfigPath, TYPES, types, entry);
  };

const TYPES = ['compilerOptions', 'types'];

/**
 * A list a tsconfig has at a key (`compilerOptions.types`, `include`,
 * `exclude`) and the tree path of the config that sets it, if one does, and
 * the bases outranking that config that couldn't be read, any of which could
 * set a list that replaces it.
 */
export type EffectiveList = {
  found: { entries: string[]; from: string } | undefined;
  unread: string[];
};

/**
 * The list a tsconfig has at `key`: its own, else the one it inherits through
 * `extends` (see {@link inheritedList}). The entries are as the config that
 * sets them writes them, which for `include` and `exclude` are relative to
 * that config's directory.
 */
export const effectiveList = (
  tree: Tree,
  tsconfigPath: string,
  key: string[],
): EffectiveList => {
  const tsconfig = new JSONFile(tree, tsconfigPath);
  const local = localList(tsconfig, key);
  return local
    ? { found: { entries: local, from: tsconfigPath }, unread: [] }
    : inheritedList(tree, tsconfig, tsconfigPath, key);
};

/**
 * Warns, after `entry` was written to a list at `key`, which bases couldn't be
 * read: one of them may set a list that the written one now replaces.
 */
export const warnUnreadBases = (
  context: SchematicContext,
  tsconfigPath: string,
  key: string[],
  { found, unread }: EffectiveList,
  entry: string,
) => {
  if (unread.length === 0) return;
  context.logger.warn(
    `${tsconfigPath} extends ${unread.join(', ')}, which ` +
      `couldn't be read, so its ${key.join('.')} now lists ` +
      `${found && found.entries.length > 0 ? 'only what was found and ' : ''}"${entry}". ` +
      `If one of those bases sets ${key.at(-1)}, add its entries to that list.`,
  );
};

/**
 * A tsconfig's own list at `key`, if it sets one.
 */
const localList = (tsconfig: JSONFile, key: string[]) => {
  const list = tsconfig.get(key);
  return Array.isArray(list) ? (list as string[]) : undefined;
};

/**
 * The list a tsconfig inherits at `key` through `extends`: the list of the
 * nearest config up the chain that sets one, trying the last of an `extends`
 * array first, as it wins in TypeScript's merge. `compilerOptions.types`
 * entries, relative ones too, mean the same in the extending config:
 * TypeScript resolves them from the directory of the tsconfig being compiled,
 * so `./typings` in a base already means the extending config's `./typings`.
 * `include` and `exclude` entries are resolved from the base's directory.
 *
 * A base is found as TypeScript finds it (see {@link resolveBase}), in the
 * schematic's tree, which holds the workspace and its `node_modules`.
 */
const inheritedList = (
  tree: Tree,
  tsconfig: JSONFile,
  tsconfigPath: string,
  key: string[],
  seen = new Set([tsconfigPath]),
): EffectiveList => {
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
    const own = localList(baseConfig, key);
    if (own) return { found: { entries: own, from: resolved }, unread };
    const fromBase = inheritedList(tree, baseConfig, resolved, key, seen);
    unread.push(...fromBase.unread);
    if (fromBase.found) return { found: fromBase.found, unread };
  }
  return { found: undefined, unread };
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
 * has them (see exportsTarget), else the file named (with `.json` added if it
 * lacks it), else the package's `tsconfig` field or its `tsconfig.json`. A
 * package not installed in the workspace (or hoisted above it), or whose
 * `exports` give the config no path under TypeScript's conditions, can't be
 * read.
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
 * The conditions TypeScript matches in a package's `exports` when it resolves
 * a tsconfig's `extends` (`nodeNextJsonConfigResolver`: a CommonJS lookup
 * under NodeNext), plus `default`, which always matches.
 */
const EXTENDS_CONDITIONS = new Set(['require', 'types', 'node', 'default']);

/**
 * The file an `exports` map gives a subpath, as TypeScript reads it for an
 * `extends`: the map as a target, an exact key, or the most specific key with
 * one `*`, each
 * target a path, a conditions object (the first of its keys in
 * EXTENDS_CONDITIONS, in the map's order, that gives a path) or an array
 * (its first entry that gives one).
 */
const exportsTarget = (exports: unknown, subpath: string) => {
  const key = subpath === '' ? '.' : `./${subpath}`;
  if (
    typeof exports !== 'object' ||
    exports === null ||
    isConditions(exports)
  ) {
    return key === '.' ? exportTarget(exports) : undefined;
  }
  const map = exports as Record<string, unknown>;
  if (key in map) return exportTarget(map[key]);
  // The patterns that match, most specific first, as Node and TypeScript
  // order them: the longer part before the `*`, then the longer pattern.
  // Only the first is tried, as there.
  const [best] = Object.keys(map)
    .filter((pattern) => {
      const [prefix, suffix, ...rest] = pattern.split('*');
      return (
        suffix !== undefined &&
        rest.length === 0 &&
        key.startsWith(prefix!) &&
        key.endsWith(suffix) &&
        key.length >= prefix!.length + suffix.length
      );
    })
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);
  if (best === undefined) return undefined;
  const [prefix, suffix] = best.split('*') as [string, string];
  return exportTarget(map[best])?.replaceAll(
    '*',
    key.slice(prefix.length, key.length - suffix.length),
  );
};

/**
 * Whether an `exports` object is conditions rather than subpaths: its keys
 * don't start with `.` (Node's rule; a map mixing the two is invalid).
 */
const isConditions = (exports: object) =>
  !Array.isArray(exports) &&
  Object.keys(exports).every((key) => !key.startsWith('.'));

/**
 * The path one `exports` target gives under EXTENDS_CONDITIONS, if any.
 */
const exportTarget = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) {
    for (const entry of target) {
      const path = exportTarget(entry);
      if (path !== undefined) return path;
    }
    return undefined;
  }
  if (typeof target !== 'object' || target === null) return undefined;
  for (const [condition, value] of Object.entries(target)) {
    if (!EXTENDS_CONDITIONS.has(condition)) continue;
    const path = exportTarget(value);
    if (path !== undefined) return path;
  }
  return undefined;
};
