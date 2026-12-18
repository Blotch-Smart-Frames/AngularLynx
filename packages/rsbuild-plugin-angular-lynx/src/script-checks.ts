// cspell:words Keycap
import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import * as ts from 'typescript';
import { LAYERS } from './layers.js';

/**
 * How the build reports JavaScript that builds but that Lynx's engine can't
 * run on the device:
 *
 * - `'warning'`, the default: as warnings, which leave the build passing.
 * - `'error'`: as errors, which fail it.
 * - `'off'`: not at all.
 *
 * The same levels as `elementChecks` and `intlChecks`.
 */
export type ScriptChecks = 'warning' | 'error' | 'off';

/** The values `scriptChecks` takes, for checking angular.json's. */
const LEVELS: readonly ScriptChecks[] = ['warning', 'error', 'off'];

/**
 * The level a build uses: the plugin's own option wins, as `intlChecks`'
 * does, since a plain rspeedy app has no Angular CLI build options to set it
 * in. Otherwise angular.json's `scriptChecks` build option, and `'warning'`
 * without either.
 *
 * @param option - The plugin's `scriptChecks` option.
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns The level to report at.
 */
export const resolveScriptChecks = (
  option: ScriptChecks | undefined,
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): ScriptChecks => {
  const value = option ?? buildOptions?.['scriptChecks'] ?? 'warning';
  if (!LEVELS.includes(value as ScriptChecks)) {
    // A plain rspeedy app's lynx.config.ts may be JavaScript, which nothing
    // type-checks.
    throw new Error(
      `pluginAngularLynx(): scriptChecks must be 'warning', 'error' or 'off', not ${JSON.stringify(value)}.`,
    );
  }
  return value as ScriptChecks;
};

/**
 * A `scriptChecksAllow` entry as an app writes it: the path of a file or its
 * end, or an object with that path as `module`. `optional: true` sets the
 * entry ahead of its module, such as a package the app will take on: it
 * warns that it accepted nothing only once its module is in the build (see
 * {@link staleAllowEntries}).
 */
export type ScriptChecksAllowEntry =
  | string
  | { readonly module: string; readonly optional?: boolean };

/**
 * A `scriptChecksAllow` entry as the check reads it, whichever way it was
 * written.
 */
export type AllowEntry = {
  readonly module: string;
  readonly optional: boolean;
};

/** The keys an entry object takes. */
const ENTRY_KEYS: readonly string[] = ['module', 'optional'];

/** An entry object, as the error messages show one. */
const ENTRY_EXAMPLE = "{ module: 'zod/v4/core/regexes.js', optional: true }";

/**
 * One entry, checked: a path with text, or an object with only `module`, a
 * path with text, and `optional`, true or false.
 *
 * @returns The entry, or undefined when it's neither a string nor an object,
 *   which the caller reports for the whole list, as it did before entries
 *   could be objects.
 * @throws When the entry is an object the check can't take, naming what's
 *   wrong with it.
 */
const allowEntry = (entry: unknown, index: number): AllowEntry | undefined => {
  if (typeof entry === 'string') {
    return entry.trim() === '' ? undefined : { module: entry, optional: false };
  }
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return undefined;
  }
  const where = `pluginAngularLynx(): scriptChecksAllow[${index}]`;
  // A mistyped `optional` would otherwise leave the entry required, and
  // warn on every build without saying why.
  const unknown = Object.keys(entry).find((key) => !ENTRY_KEYS.includes(key));
  if (unknown !== undefined) {
    throw new Error(
      `${where} has ${JSON.stringify(unknown)}, which an entry doesn't take: an entry is a module's path, or an object with "module" and, optionally, "optional", such as ${ENTRY_EXAMPLE}.`,
    );
  }
  const { module, optional = false } = entry as {
    readonly module?: unknown;
    readonly optional?: unknown;
  };
  if (typeof module !== 'string' || module.trim() === '') {
    throw new Error(
      `${where} needs "module", the path of a file or its end, such as ${ENTRY_EXAMPLE}, not ${JSON.stringify(entry)}.`,
    );
  }
  if (typeof optional !== 'boolean') {
    throw new Error(
      `${where} has "optional": ${JSON.stringify(optional)}, which must be true or false.`,
    );
  }
  return { module, optional };
};

/**
 * The entries of `scriptChecksAllow`, whose modules' call-time patterns the
 * app accepts (see {@link allowCallTimePatterns}): the plugin's own option
 * wins, as with `scriptChecks`, then angular.json's `scriptChecksAllow`
 * build option, and none without either.
 *
 * @param option - The plugin's `scriptChecksAllow` option.
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns The entries, each as the check reads it.
 * @throws When the value isn't an array of non-empty strings and entry
 *   objects, or an entry object has a key it doesn't take, no `module`, or
 *   an `optional` that isn't true or false.
 */
export const resolveScriptChecksAllow = (
  option: readonly ScriptChecksAllowEntry[] | undefined,
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): readonly AllowEntry[] => {
  // Only an unset option falls through: an explicit null is checked below.
  const fromBuild = buildOptions?.['scriptChecksAllow'];
  const value: unknown =
    option !== undefined ? option : fromBuild !== undefined ? fromBuild : [];
  // Each index, as the matcher reads them: not the array's own iterator,
  // which a JavaScript config could replace, and a hole as undefined, which
  // map() would skip.
  const entries = Array.isArray(value)
    ? Array.from({ length: value.length }, (_, index): AllowEntry | undefined =>
        allowEntry(value[index], index),
      )
    : undefined;
  if (!entries?.every((entry) => entry !== undefined)) {
    // angular.json's schema checks the type, but not that an entry has
    // text, and a plain rspeedy app's lynx.config.ts may be JavaScript.
    throw new Error(
      `pluginAngularLynx(): scriptChecksAllow must be an array of module paths, such as ['zod/v4/core/regexes.js'], not ${JSON.stringify(value)}.`,
    );
  }
  return entries as readonly AllowEntry[];
};

/**
 * A path with `/` between its folders, on Windows as well.
 */
const slashed = (file: string): string => file.replaceAll('\\', '/');

/**
 * Whether a `scriptChecksAllow` entry names `file`: the entry is the whole
 * path or its end, starting after a `/` (`zod/v4/core/regexes.js` names
 * `…/node_modules/zod/v4/core/regexes.js`, not `…/not-zod/v4/core/regexes.js`).
 * One file only: a folder or a glob would accept patterns nobody has looked
 * at, which is what the check is there to catch. The entry may be written
 * with Windows' backslashes on any host, but a backslash in `file` splits
 * folders only where `sep` is one: elsewhere `/app/src/a\b.js` is a file
 * named `a\b.js`, which `src/a/b.js` doesn't name.
 */
const namesFile = (entry: string, file: string, sep: string): boolean => {
  const name = slashed(entry).replace(/^\.\//, '');
  const filePath = sep === '\\' ? slashed(file) : file;
  return filePath === name || filePath.endsWith(`/${name}`);
};

/**
 * What {@link allowCallTimePatterns} leaves: the problems still to report,
 * and the entries that accepted nothing, to report as stale.
 */
export type AllowedProblems = {
  readonly problems: ScriptProblem[];
  readonly unused: string[];
};

/**
 * Whether an allow entry can accept `pattern`: built only when a function is
 * called, with flags the check read as `u` or `v` at every such call.
 */
const isAcceptable = (pattern: PropertyEscapePattern): boolean =>
  pattern.onCall === true &&
  pattern.flagsKnown &&
  pattern.someFlagsUnknown !== true;

/**
 * Leaves out the patterns built only when a function is called (`onCall`)
 * in the modules `allow` names, which the app accepts: Zod's
 * `function emoji() { return new RegExp(_emoji, 'u') }` throws only if the
 * app validates emoji. A pattern such a module builds as it loads, a
 * string it exports, or one whose flags the check can't read, is still
 * reported: that one can blank the screen at start, reach a `RegExp` in
 * another module, or be one the entry wasn't written for.
 *
 * @param problems - The bundle's (ScriptProblemCollector.problemsIn).
 * @param allow - The `scriptChecksAllow` entries.
 * @param sep - The separator between folders in the bundler's paths: the
 *   host's, a backslash on Windows.
 * @returns The problems left, and the entries that left nothing out, in
 *   `allow`'s order.
 */
export const allowCallTimePatterns = (
  problems: readonly ScriptProblem[],
  allow: readonly string[],
  sep: string = path.sep,
): AllowedProblems => {
  const used = new Set<string>();
  const kept = problems.flatMap((problem) => {
    if (!problem.patterns.some(isAcceptable)) return [problem];
    const entries = allow.filter((entry) =>
      namesFile(entry, problem.file, sep),
    );
    if (entries.length === 0) return [problem];
    for (const entry of entries) used.add(entry);
    const patterns = problem.patterns.filter(
      (pattern) => !isAcceptable(pattern),
    );
    return patterns.length > 0 ? [{ ...problem, patterns }] : [];
  });
  return {
    problems: kept,
    unused: [...new Set(allow)].filter((entry) => !used.has(entry)),
  };
};

/**
 * An entry that accepted nothing in a build, and whether what it's for is
 * in that build: its package, or for the app's own paths its file or folder.
 */
export type StaleAllowEntry = {
  readonly module: string;
  readonly inBuild: boolean;
};

/**
 * The npm package an entry's path starts with (`zod`, `@scope/name`), read
 * after its last `node_modules/` if it has one, or undefined for a path
 * that can't name one (a scope alone, or an absolute path).
 */
const entryPackage = (name: string): string | undefined => {
  const marker = 'node_modules/';
  const at = name.lastIndexOf(marker);
  const [first, second] = name
    .slice(at === -1 ? 0 : at + marker.length)
    .split('/');
  if (!first) return undefined;
  if (!first.startsWith('@')) return first;
  return second ? `${first}/${second}` : undefined;
};

/**
 * Whether the build holds what an entry is for, as {@link staleAllowEntries}
 * decides it. A package's path counts once any of the package's files is
 * bundled, so a folder, a glob, a misspelled file or one the package has
 * moved warns once the package is there. The app's own paths, such as
 * `src/app/slug.ts`, count when the file is bundled, or a file in the folder
 * the entry names. A glob, which never names a file, always counts.
 */
const isInBuild = (
  entry: string,
  files: readonly string[],
  sep: string,
): boolean => {
  const name = slashed(entry).replace(/^\.\//, '');
  if (name.includes('*')) return true;
  const folder = `${name.replace(/\/+$/, '')}/`;
  const packageFolder = entryPackage(name);
  return files.some((file) => {
    const filePath = sep === '\\' ? slashed(file) : file;
    return (
      namesFile(entry, file, sep) ||
      filePath.includes(`/${folder}`) ||
      (folder.startsWith('/') && filePath.startsWith(folder)) ||
      (packageFolder !== undefined &&
        filePath.includes(`/node_modules/${packageFolder}/`))
    );
  });
};

/**
 * The entries that accepted nothing (AllowedProblems.unused) to warn about:
 * every one written as a path, and an optional one only when what it's for
 * is in the build (see {@link isInBuild}), so a template can set an entry
 * ahead of the package it's for. While the package is absent an optional
 * entry is quiet, a mistyped one too: the trade for being quiet until the
 * package arrives. Once it's there, a wrong path warns as a plain one does.
 * A module listed both ways warns as a path does.
 *
 * @param unused - The entries' modules that accepted nothing.
 * @param allow - The entries, to tell which are optional.
 * @param files - The bundle's modules' files.
 * @param sep - The separator between folders in the bundler's paths.
 * @returns The entries to warn about, in `unused`'s order.
 */
export const staleAllowEntries = (
  unused: readonly string[],
  allow: readonly AllowEntry[],
  files: readonly string[],
  sep: string = path.sep,
): StaleAllowEntry[] =>
  unused.flatMap((module) => {
    const inBuild = isInBuild(module, files, sep);
    const optional = allow
      .filter((entry) => entry.module === module)
      .every((entry) => entry.optional);
    return optional && !inBuild ? [] : [{ module, inBuild }];
  });

/**
 * The warning about `scriptChecksAllow` entries that accepted nothing in
 * this build: a mistyped path, a folder or a glob, a module the app no
 * longer bundles, or doesn't yet, or one that no longer builds such a
 * pattern (a package that fixed it), or builds it only as it loads or with
 * flags the check can't read, which an entry never accepts. So it says what
 * an entry accepts, not that the path is wrong, and, for an entry whose
 * module isn't in the build, how to set it ahead of that module.
 *
 * @param unused - The entries (see {@link staleAllowEntries}), at least one.
 * @returns The message.
 */
export const unusedAllowMessage = (
  unused: readonly StaleAllowEntry[],
): string => {
  const one = unused.length === 1;
  const quoted = (entries: readonly StaleAllowEntry[], and: string) =>
    entries.map(({ module }) => JSON.stringify(module)).join(and);
  const absent = unused.filter(({ inBuild }) => !inBuild);
  const ahead =
    absent[0] === undefined
      ? ''
      : ` If ${one ? 'the path' : `the path of ${quoted(absent, ' or ')}`} is right but the app doesn't bundle that module yet, write ${one ? 'the' : 'its'} entry as { "module": ${JSON.stringify(absent[0].module)}, "optional": true }, which warns only once its module is in the build and accepts nothing.`;
  return `"scriptChecksAllow" lists ${quoted(unused, ', ')}, which accepted no pattern in this build of the Lynx bundle. An entry accepts only a pattern with a Unicode property escape that its module builds in a function, with flags the check can read; a pattern built as the module loads is always reported. An entry is a file's path or its end, such as "zod/v4/core/regexes.js" or "src/app/slug.ts", not a folder or a glob. ${one ? 'Remove it, or correct the path if it names' : 'Remove them, or correct the path of any that names'} the wrong file.${ahead}`;
};

/**
 * A Unicode property escape (`\p{L}`, `\P{Script=Greek}`) in a pattern's
 * text, after an even number of backslashes: `\\p{L}` is a backslash and then
 * `p{L}`. Between the braces, only what a property's name and value are
 * made of (letters, digits, `_` and `=`), so a `\p{` that never closes stops
 * at the first other character rather than reading on to the end.
 */
const PROPERTY_ESCAPE = /(?<!\\)(?:\\\\)*(\\[pP]\{[\w=]*\})/g;

/**
 * Text a module needs before it's worth parsing: a `\\p` or `\\P`, which an
 * escape needs unless its pattern is split right after the backslash; an
 * escaped backslash that ends a string or a template's part (`'\\\\'`,
 * `` `\\\\${…}` ``), where such a split starts (`'\\\\' + 'p{L}'`,
 * `` `${slash}p{L}` ``), rather than any backslash, which would parse nearly
 * every module; or a backslash written as an escape of its own
 * (`'\\x5cp{L}'`, `'\\u005cp{L}'`), which the parse decodes. Not `RegExp`
 * too: a module can export a pattern another module gives it.
 */
const HINT = /\\[pP]|\\\\(?:['"`]|\$\{)|\\(?:x5[cC]|u005[cC]|u\{0*5[cC]\})/;

/**
 * The properties of strings (`\\p{RGI_Emoji}`), which match a sequence of
 * characters rather than one, and so only the `v` flag allows. Lynx's engine
 * has no `v` flag at all, so no regular expression with one runs there.
 */
const STRING_PROPERTIES: ReadonlySet<string> = new Set([
  'Basic_Emoji',
  'Emoji_Keycap_Sequence',
  'RGI_Emoji',
  'RGI_Emoji_Flag_Sequence',
  'RGI_Emoji_Modifier_Sequence',
  'RGI_Emoji_Tag_Sequence',
  'RGI_Emoji_ZWJ_Sequence',
]);

/**
 * Whether `escape` is a property of strings, which needs the `v` flag.
 */
const needsV = (escape: string): boolean =>
  STRING_PROPERTIES.has(escape.slice(3, -1));

/** The globals code reaches `RegExp` through: `globalThis.RegExp`. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set([
  'globalThis',
  'window',
  'self',
  'global',
]);

/** A Unicode property escape in a pattern a module builds from a string. */
export type PropertyEscapePattern = {
  /** The escape, as written in the pattern: `\p{L}`. */
  readonly escape: string;
  /**
   * Whether the flags are known to hold `u` or `v`, which make `\p{…}` an
   * escape. False when the module passes flags the check can't read.
   */
  readonly flagsKnown: boolean;
  /**
   * The name a module exports the string under, when the module only
   * exports it (`export const NAME = '\\p{L}+'`): another module may give it
   * to `RegExp`, which the check can't follow, so `flagsKnown` is false.
   */
  readonly exportedAs?: string;
  /**
   * Whether the call is in a function, which builds the pattern only when
   * it's called (`function emoji() { return new RegExp(…, 'u') }`), rather
   * than while the module loads. Such a call throws only if the function
   * runs, so it's reported as a warning at every level.
   */
  readonly onCall?: true;
  /**
   * Whether another call in the module passes the same escape with flags
   * the check can't read, though `flagsKnown` is true for this one. An
   * allow entry doesn't accept it (see {@link allowCallTimePatterns}).
   */
  readonly someFlagsUnknown?: true;
};

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

/**
 * Whether `node` names the global `RegExp`: `RegExp` or `globalThis.RegExp`.
 */
const isRegExp = (node: ts.Expression): boolean => {
  const expression = unwrap(node);
  if (ts.isIdentifier(expression)) return expression.text === 'RegExp';
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === 'RegExp' &&
    ts.isIdentifier(expression.expression) &&
    GLOBAL_OBJECTS.has(expression.expression.text)
  );
};

/**
 * The declarations, other than a `const`'s, that bind a name: a parameter,
 * a destructured name, a function, a class, an import or an enum.
 */
const OTHER_BINDINGS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.EnumDeclaration,
]);

/**
 * The declaration of each name a module binds once, in any scope and in any
 * way (a `const`, a `let`, a parameter, a function, an import). A name bound
 * more than once is left out: which binding a use reads would need scopes,
 * and reading the wrong one would report a pattern the code never builds.
 */
const singleBindings = (
  sourceFile: ts.SourceFile,
): ReadonlyMap<string, ts.Node> => {
  const bindings = new Map<string, ts.Node | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || OTHER_BINDINGS.has(node.kind)) {
      const name = (node as ts.Node & { readonly name?: ts.Node }).name;
      if (name && ts.isIdentifier(name)) {
        bindings.set(name.text, bindings.has(name.text) ? undefined : node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return new Map(
    [...bindings].filter(
      (entry): entry is [string, ts.Node] => entry[1] !== undefined,
    ),
  );
};

/**
 * Whether `node` declares a `const`.
 */
const isConstDeclaration = (node: ts.Node): node is ts.VariableDeclaration =>
  ts.isVariableDeclaration(node) &&
  ts.isVariableDeclarationList(node.parent) &&
  (node.parent.flags & ts.NodeFlags.Const) !== 0;

/**
 * The block, function body, module or `for` loop a `const`'s or `let`'s name
 * is bound in. One a `case` declares is bound in the whole `switch`'s block,
 * so the later cases read it.
 */
const scopeOf = (declaration: ts.VariableDeclaration): ts.Node => {
  const list = declaration.parent;
  const scope = ts.isVariableStatement(list.parent)
    ? list.parent.parent
    : list.parent;
  return ts.isCaseOrDefaultClause(scope) ? scope.parent : scope;
};

/**
 * Whether `use` is inside `scope`, where a name bound there is visible.
 */
const isWithin = (use: ts.Node, scope: ts.Node): boolean =>
  use.pos >= scope.pos && use.end <= scope.end;

/**
 * The value of the `const` ({@link constValues}) `name` reads, when that
 * `const` is visible where it's read: outside the block that binds it, the
 * name is another binding, such as a global.
 */
const constAt = (
  consts: ReadonlyMap<string, ts.Expression>,
  name: ts.Identifier,
): ts.Expression | undefined => {
  const value = consts.get(name.text);
  return value &&
    isWithin(name, scopeOf(value.parent as ts.VariableDeclaration))
    ? value
    : undefined;
};

/**
 * The `const`s a module declares once with a value, by name, for a pattern
 * kept in one (`const WORD = '\\p{L}+'`).
 */
const constValues = (
  bindings: ReadonlyMap<string, ts.Node>,
): ReadonlyMap<string, ts.Expression> => {
  const values = new Map<string, ts.Expression>();
  for (const [name, node] of bindings) {
    if (isConstDeclaration(node) && node.initializer) {
      values.set(name, node.initializer);
    }
  }
  return values;
};

/**
 * A function or class a module declares once, and where its name reaches.
 */
type Callable = {
  /**
   * The function or class: its declaration, or the expression a `const` holds.
   */
  readonly fn: ts.Node;
  /**
   * The block, function body or module its name is bound in.
   */
  readonly scope: ts.Node;
};

/**
 * The functions and classes a module declares once, by name: a function or
 * class declaration, or a `const` holding a function, arrow function or class
 * expression, so a call or `new` of that name in its scope runs it.
 */
const callables = (
  bindings: ReadonlyMap<string, ts.Node>,
): ReadonlyMap<string, Callable> => {
  const found = new Map<string, Callable>();
  for (const [name, node] of bindings) {
    if (
      (ts.isFunctionDeclaration(node) && node.body) ||
      ts.isClassDeclaration(node)
    ) {
      found.set(name, { fn: node, scope: node.parent });
    } else if (isConstDeclaration(node) && node.initializer) {
      const value = unwrap(node.initializer);
      if (
        ts.isFunctionExpression(value) ||
        ts.isArrowFunction(value) ||
        ts.isClassExpression(value)
      ) {
        found.set(name, { fn: value, scope: scopeOf(node) });
      }
    }
  }
  return found;
};

/**
 * What runs as the module loads, beyond what's written where it runs
 * ({@link runAtLoad}).
 */
type LoadTime = {
  /**
   * The local functions and classes the module calls or creates as it
   * loads, and the base classes of those it creates.
   */
  readonly called: ReadonlySet<ts.Node>;
  /**
   * The generators the module steps through as it loads, whose bodies a
   * call alone doesn't run.
   */
  readonly started: ReadonlySet<ts.Node>;
  /**
   * The derived classes whose constructor's `super()` runs as the module
   * loads, which sets their instance fields.
   */
  readonly initialized: ReadonlySet<ts.Node>;
};

/**
 * The member `access` reads, if its source names it: `o.name`, `o['name']`
 * or ``o[`name`]``, and not a computed key.
 */
const memberName = (
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): string | undefined => {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  const key = access.argumentExpression;
  return ts.isStringLiteralLike(key) ? key.text : undefined;
};

/**
 * Whether the iterator `call` returns is stepped through where it's made:
 * `g().next()` (or `g()['next']()`), `for (… of g())`, `[...g()]`,
 * `f(...g())`, `yield* g()`, `Array.from(g())` or `const [a] = g()`. A fresh
 * generator's `return()` and `throw()` end it without running its body, and
 * so does `const [] = g()`. One kept and stepped later (`const it = g();
 * it.next()`) isn't followed.
 */
const isStepped = (call: ts.Expression): boolean => {
  let at: ts.Node = call;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const { parent } = at;
  if (
    ts.isPropertyAccessExpression(parent) ||
    ts.isElementAccessExpression(parent)
  ) {
    return (
      memberName(parent) === 'next' &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    );
  }
  if (ts.isCallExpression(parent)) {
    const callee = unwrap(parent.expression);
    return (
      parent.arguments[0] === at &&
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === 'from' &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === 'Array'
    );
  }
  return (
    (ts.isForOfStatement(parent) && parent.expression === at) ||
    ts.isSpreadElement(parent) ||
    (ts.isYieldExpression(parent) && parent.asteriskToken !== undefined) ||
    (ts.isVariableDeclaration(parent) &&
      ts.isArrayBindingPattern(parent.name) &&
      parent.name.elements.length > 0)
  );
};

/**
 * Whether a class has a constructor of its own, written with a body.
 */
const hasConstructor = (fn: ts.ClassLikeDeclaration): boolean =>
  fn.members.some(
    (member) => ts.isConstructorDeclaration(member) && member.body,
  );

/**
 * The constructor a `super()` call is made in, for the class it initializes.
 */
const superOwner = (
  call: ts.CallExpression | ts.NewExpression,
): ts.ConstructorDeclaration | undefined =>
  call.expression.kind === ts.SyntaxKind.SuperKeyword
    ? ts.findAncestor(call, ts.isConstructorDeclaration)
    : undefined;

/**
 * What runs as the module loads ({@link LoadTime}): each local function or
 * class ({@link callables}) a call or `new` that runs as it loads names, and
 * then each one a call in those names, and so on. A class counts only when
 * created with `new`, as calling one throws before its fields or constructor
 * run. Creating one runs its base's constructor and fields too, through
 * the `super()` its default constructor makes, or one its own constructor
 * makes where it runs: one that returns another object without `super()`
 * doesn't, and doesn't set its own fields either ({@link LoadTime.initialized}).
 * A generator's body counts once the module steps through what a
 * call returns as it loads ({@link isStepped}), a local one's or one written
 * where it's called. Each function is read once for each of these, for the
 * calls it makes, so a long chain takes time in step with the module.
 */
const runAtLoad = (
  sourceFile: ts.SourceFile,
  bindings: ReadonlyMap<string, ts.Node>,
  consts: ReadonlyMap<string, ts.Expression>,
): LoadTime => {
  const named = callables(bindings);
  const called = new Set<ts.Node>();
  const started = new Set<ts.Node>();
  const initialized = new Set<ts.Node>();
  const load = { called, started, initialized };
  const queue: ts.Node[] = [sourceFile];
  /**
   * The local function or class `name` names where it's written.
   */
  const resolve = (name: ts.Expression): ts.Node | undefined => {
    const expression = unwrap(name);
    const target = ts.isIdentifier(expression)
      ? named.get(expression.text)
      : undefined;
    return target && isWithin(name, target.scope) ? target.fn : undefined;
  };
  /**
   * The class or function a class extends, whose constructor and fields
   * `super()` runs: a class written there, or a local one, not an arrow
   * function, which a class can't extend.
   */
  const baseOf = (fn: ts.ClassLikeDeclaration): ts.Node | undefined => {
    const base = fn.heritageClauses?.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types[0];
    if (!base) return undefined;
    const written = unwrap(base.expression);
    if (ts.isClassExpression(written)) return written;
    const target = resolve(base.expression);
    return target && !ts.isArrowFunction(target) ? target : undefined;
  };
  /**
   * The base whose constructor creating `fn` runs through the `super()` of
   * its default constructor. One written as a constructor of its own runs
   * its base only through a `super()` it makes ({@link superBaseOf}).
   */
  const defaultBaseOf = (fn: ts.Node): ts.Node | undefined =>
    ts.isClassLike(fn) && !hasConstructor(fn) ? baseOf(fn) : undefined;
  /**
   * The base a `super()` call runs: its constructor's class's.
   */
  const superBaseOf = (
    call: ts.CallExpression | ts.NewExpression,
  ): ts.Node | undefined => {
    const constructor = superOwner(call);
    return constructor && baseOf(constructor.parent);
  };
  const add = (to: Set<ts.Node>, fn: ts.Node): void => {
    to.add(fn);
    queue.push(fn);
  };
  /**
   * Whether a `super()` that `constructor` makes runs where it does: read
   * before the class's fields, whose calls run only if it does.
   */
  const reachesSuper = (constructor: ts.ConstructorDeclaration): boolean => {
    const find = (node: ts.Node): boolean =>
      ((ts.isCallExpression(node) &&
        superOwner(node) === constructor &&
        !runsOnCall(node, consts, load)) ||
        ts.forEachChild(node, find)) ??
      false;
    return find(constructor);
  };
  const visit = (node: ts.Node): void => {
    const constructor = ts.isClassLike(node)
      ? node.members.find(ts.isConstructorDeclaration)
      : undefined;
    if (constructor && !initialized.has(node) && reachesSuper(constructor)) {
      initialized.add(node);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = unwrap(node.expression);
      const local = resolve(node.expression);
      const fn =
        local ??
        (ts.isFunctionExpression(callee) || ts.isClassExpression(callee)
          ? callee
          : undefined);
      const runs =
        fn !== undefined && (ts.isNewExpression(node) || !ts.isClassLike(fn));
      const calls = runs && local !== undefined && !called.has(fn);
      const base = runs ? defaultBaseOf(fn) : superBaseOf(node);
      const steps =
        runs &&
        ts.isFunctionLike(fn) &&
        isGenerator(fn) &&
        !started.has(fn) &&
        isStepped(node);
      if (
        (calls || (base && !called.has(base)) || steps) &&
        !runsOnCall(node, consts, load)
      ) {
        if (calls) add(called, fn);
        for (
          let next = base;
          next && !called.has(next);
          next = defaultBaseOf(next)
        ) {
          add(called, next);
        }
        if (steps) add(started, fn);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (let next = queue.pop(); next; next = queue.pop()) visit(next);
  return load;
};

/**
 * The most text one pattern can hold before the check stops joining it: a
 * pattern is a line or two, but `const b = a + a; const c = b + b; …` doubles
 * at each step, past what a string can hold.
 */
const MAX_TEXT = 1 << 20;

/** What the check reads of an expression the module writes out. */
type Text = {
  /**
   * The text, when all of it is known: no part comes from code the check
   * can't read, and it isn't past {@link MAX_TEXT}.
   */
  readonly text: string | undefined;
  /**
   * The escapes in it: in the text when it's known, otherwise in each part
   * that is, on its own.
   */
  readonly escapes: ReadonlySet<string>;
  /** The `const`s it reads, so an export a call reads isn't named again. */
  readonly consts: ReadonlySet<string>;
};

const NONE: ReadonlySet<string> = new Set();

/**
 * The escapes in `text`, in the order it writes them.
 */
const escapesIn = (text: string): Set<string> =>
  new Set(Array.from(text.matchAll(PROPERTY_ESCAPE), (match) => match[1]!));

const knownText = (text: string): Text => ({
  text,
  escapes: escapesIn(text),
  consts: NONE,
});

/**
 * Code the check can't read. Joined to known text, it leaves each side's
 * escapes, read on its own: one ending in `\\p` and the next starting `{L}`
 * aren't an escape with code between them.
 */
const UNREAD: Text = { text: undefined, escapes: NONE, consts: NONE };

/**
 * The text of `parts`, one after another. Known parts next to each other are
 * read as one, so an escape split across them (`'\\p' + '{L}'`) counts and a
 * backslash that ends one escapes what starts the next. Each such run is read
 * once, at its end, so a template with thousands of `${…}` takes time in
 * step with its length. An unknown part, or a run that would pass
 * {@link MAX_TEXT}, ends the run, and the whole is then unknown.
 */
const joined = (parts: Iterable<Text>): Text => {
  const consts = new Set<string>();
  const escapes = new Set<string>();
  let run: string[] = [];
  let runLength = 0;
  let known = true;
  const endRun = (): void => {
    for (const escape of escapesIn(run.join(''))) escapes.add(escape);
    run = [];
    runLength = 0;
  };
  for (const part of parts) {
    for (const name of part.consts) consts.add(name);
    if (part.text === undefined) {
      endRun();
      known = false;
      for (const escape of part.escapes) escapes.add(escape);
      continue;
    }
    if (run.length > 0 && runLength + part.text.length > MAX_TEXT) {
      endRun();
      known = false;
    }
    run.push(part.text);
    runLength += part.text.length;
  }
  if (known) return { ...knownText(run.join('')), consts };
  endRun();
  return { text: undefined, escapes, consts };
};

const isPlus = (node: ts.Expression): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.PlusToken;

/**
 * Reads the text an expression holds that the module writes out: a string, a
 * template's literal parts, `String.raw`'s raw text, strings joined with
 * `+`, and a `const` holding one of these. What it can't read counts as an
 * unknown part, so `/\p{L}/u.source + '+'` holds no escape (the build spells
 * the literal out, which is the fix).
 *
 * Each `const` is read once, as `const b = a + a; const c = b + b; …` would
 * otherwise double the work at each step. One that names itself reads as
 * unknown there.
 */
const textReader = (
  consts: ReadonlyMap<string, ts.Expression>,
): ((node: ts.Expression) => Text) => {
  const read = new Map<string, Text>();
  const reading = new Set<string>();
  const textOf = (node: ts.Expression): Text => {
    const expression = unwrap(node);
    if (ts.isStringLiteralLike(expression)) return knownText(expression.text);
    if (ts.isTemplateExpression(expression)) {
      return templateText(
        expression.head.text,
        expression.templateSpans.map((span) => [
          span.expression,
          span.literal.text,
        ]),
      );
    }
    if (
      ts.isTaggedTemplateExpression(expression) &&
      ts.isPropertyAccessExpression(expression.tag) &&
      ts.isIdentifier(expression.tag.expression) &&
      expression.tag.expression.text === 'String' &&
      expression.tag.name.text === 'raw'
    ) {
      // `String.raw` keeps the backslashes, which the parts' cooked text
      // drops. The parser always sets a template's raw text.
      const template = expression.template;
      return ts.isNoSubstitutionTemplateLiteral(template)
        ? knownText(template.rawText!)
        : templateText(
            template.head.rawText!,
            template.templateSpans.map((span) => [
              span.expression,
              span.literal.rawText!,
            ]),
          );
    }
    if (isPlus(expression)) {
      // `a + b + c` nests to the left: read its operands as one sequence.
      const operands: ts.Expression[] = [expression.right];
      let left = unwrap(expression.left);
      for (; isPlus(left); left = unwrap(left.left)) operands.push(left.right);
      operands.push(left);
      return joined(operands.reverse().map(textOf));
    }
    if (ts.isIdentifier(expression)) {
      const name = expression.text;
      const value = constAt(consts, expression);
      if (!value || reading.has(name)) return UNREAD;
      let text = read.get(name);
      if (!text) {
        reading.add(name);
        const valueText = textOf(value);
        reading.delete(name);
        text = { ...valueText, consts: new Set([name, ...valueText.consts]) };
        read.set(name, text);
      }
      return text;
    }
    return UNREAD;
  };
  /**
   * A template's text: its literal parts, and between them what each
   * `${…}` holds, read as `+` reads its sides, so a `const` it names counts
   * (`` `^${LETTER}+$` ``). A substitution it can't read leaves its parts
   * each read on its own.
   */
  const templateText = (
    head: string,
    spans: readonly (readonly [ts.Expression, string])[],
  ): Text =>
    joined([
      knownText(head),
      ...spans.flatMap(([substitution, literal]) => [
        textOf(substitution),
        knownText(literal),
      ]),
    ]);
  return textOf;
};

/**
 * Whether code at `node` runs only when a function is called: inside a
 * function, method or constructor, or an instance field's initializer,
 * rather than while the module loads. A function called where it's written,
 * `(() => …)()`, one an array method runs (`[a].map(() => …)`), a class
 * created where it's written, and a local function or class the module
 * calls or creates as it loads (`load.called`, from {@link runAtLoad}) run
 * where they are. A generator's body runs only when something steps through
 * it, which the module does as it loads only for those in `load.started`,
 * though its parameters' defaults run when it's called.
 */
const runsOnCall = (
  node: ts.Node,
  consts: ReadonlyMap<string, ts.Expression>,
  load: LoadTime,
): boolean => {
  const isCreated = (owner: ts.Node): boolean =>
    isCreatedWhereWritten(owner) || load.called.has(owner);
  /**
   * Whether creating `owner` sets its fields: a base sets them before its
   * constructor runs, a derived class as its `super()` returns, so not at
   * all when its constructor returns another object without one.
   */
  const setsFields = (owner: ts.ClassLikeDeclaration): boolean =>
    isCreated(owner) &&
    (!hasConstructor(owner) ||
      !owner.heritageClauses?.some(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
      ) ||
      load.initialized.has(owner));
  let from = node;
  for (let at = node.parent; at; from = at, at = at.parent) {
    if (
      ts.isFunctionLike(at) &&
      !isEvaluatedWhereDefined(at, from) &&
      ((isGenerator(at) && from === at.body && !load.started.has(at)) ||
        (!isCalledWhereWritten(at) &&
          !isRunByItsCallee(at, consts) &&
          !load.called.has(at))) &&
      !(ts.isConstructorDeclaration(at) && isCreated(at.parent))
    ) {
      return true;
    }
    if (
      ts.isPropertyDeclaration(at) &&
      at.initializer === from &&
      !at.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
      ) &&
      !setsFields(at.parent)
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Whether `child` of a function runs where the function is defined rather
 * than when it's called: a method's or accessor's computed name
 * (`[new RegExp(…)]() {}`) or a decorator's expression.
 */
const isEvaluatedWhereDefined = (fn: ts.Node, child: ts.Node): boolean =>
  ts.isDecorator(child) ||
  (ts.isComputedPropertyName(child) &&
    (fn as ts.Node & { readonly name?: ts.Node }).name === child);

/**
 * Whether a function is called where it's written: `(() => …)()`, or
 * `new (function () { … })()`.
 */
const isCalledWhereWritten = (fn: ts.Node): boolean => {
  let at = fn;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  return (
    (ts.isCallExpression(at.parent) || ts.isNewExpression(at.parent)) &&
    at.parent.expression === at
  );
};

/**
 * Whether a class is created where it's written,
 * `new (class { r = …; constructor() { … } })()`, so its instance fields
 * and constructor run there too.
 */
const isCreatedWhereWritten = (node: ts.Node): boolean =>
  ts.isClassExpression(node) && isCalledWhereWritten(node);

/**
 * Methods that call the function they're given before they return: an
 * array's (a `Map`'s or `Set`'s `forEach` too) and a string's `replace`,
 * when {@link isArrayLike} sees that's what they're called on.
 */
const CALLS_ITS_CALLBACK = new Set([
  'every',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'flatMap',
  'forEach',
  'map',
  'reduce',
  'reduceRight',
  'replace',
  'replaceAll',
  'some',
  'sort',
  'toSorted',
]);

/** Methods of an array, or a string's `split`, that return an array. */
const RETURNS_AN_ARRAY = new Set([
  'concat',
  'filter',
  'flat',
  'flatMap',
  'map',
  'slice',
  'sort',
  'split',
  'toReversed',
  'toSorted',
]);

/**
 * `Array`'s and `Object`'s functions that return an array. A `Map`, so a
 * name every object inherits, such as `constructor`, isn't one.
 */
const MAKES_AN_ARRAY: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Array', new Set(['from', 'of'])],
  ['Object', new Set(['entries', 'keys', 'values'])],
]);

/**
 * Whether the module writes `node` out as an array, a string, a `Map` or a
 * `Set`, so a method named in {@link CALLS_ITS_CALLBACK} is the built-in one:
 * a literal, `new Array`/`Map`/`Set`, `Array.from`/`of`,
 * `Object.keys`/`values`/`entries`, one of {@link RETURNS_AN_ARRAY} called
 * on one of these, or a `const` holding one. Anything else may have a method
 * of that name that keeps the function for later.
 */
const isArrayLike = (
  node: ts.Expression,
  consts: ReadonlyMap<string, ts.Expression>,
  reading: ReadonlySet<string> = new Set(),
): boolean => {
  const expression = unwrap(node);
  if (
    ts.isArrayLiteralExpression(expression) ||
    ts.isStringLiteralLike(expression) ||
    ts.isTemplateExpression(expression)
  ) {
    return true;
  }
  if (ts.isNewExpression(expression)) {
    return (
      ts.isIdentifier(expression.expression) &&
      ['Array', 'Map', 'Set'].includes(expression.expression.text)
    );
  }
  if (ts.isIdentifier(expression)) {
    const value = constAt(consts, expression);
    return (
      value !== undefined &&
      !reading.has(expression.text) &&
      isArrayLike(value, consts, new Set([...reading, expression.text]))
    );
  }
  if (
    !ts.isCallExpression(expression) ||
    !ts.isPropertyAccessExpression(expression.expression)
  ) {
    return false;
  }
  const { expression: receiver, name } = expression.expression;
  const makes = ts.isIdentifier(receiver)
    ? MAKES_AN_ARRAY.get(receiver.text)
    : undefined;
  if (makes) return makes.has(name.text);
  return (
    RETURNS_AN_ARRAY.has(name.text) && isArrayLike(receiver, consts, reading)
  );
};

/**
 * Whether `fn` is a generator, whose body a call doesn't run.
 */
const isGenerator = (
  fn: ts.SignatureDeclaration,
): fn is
  | ts.FunctionExpression
  | ts.FunctionDeclaration
  | ts.MethodDeclaration =>
  (ts.isFunctionExpression(fn) ||
    ts.isFunctionDeclaration(fn) ||
    ts.isMethodDeclaration(fn)) &&
  fn.asteriskToken !== undefined;

/**
 * Where a method in {@link CALLS_ITS_CALLBACK}, or `Array.from`, takes the
 * function it calls: `replace`'s and `Array.from`'s second argument, every
 * other's first.
 */
const CALLBACK_AT: ReadonlyMap<string, number> = new Map([
  ['from', 1],
  ['replace', 1],
  ['replaceAll', 1],
]);

/**
 * Whether a function is the callback of a call that runs it before it
 * returns, so it runs where that call does: one of
 * {@link CALLS_ITS_CALLBACK} on what {@link isArrayLike} sees
 * (`[a, b].map((x) => …)`), `Array.from`, or `new Promise`'s executor, each
 * at its callback's place ({@link CALLBACK_AT}). A function given to any
 * other call, which may keep it for later (`setTimeout`, `addEventListener`,
 * Zod's `z.lazy`, an object's own `map`), or in another place, such as
 * `map`'s `this` or `reduce`'s initial value, counts as run when that call
 * calls it.
 */
const isRunByItsCallee = (
  fn: ts.Node,
  consts: ReadonlyMap<string, ts.Expression>,
): boolean => {
  const argument = outermost(fn);
  // An array literal spread into the call passes its elements as arguments,
  // `f(...[a])`, also in parentheses or spread into another, `f(...[...[a]])`.
  let at = argument;
  while (
    ts.isArrayLiteralExpression(at.parent) &&
    ts.isSpreadElement(outermost(at.parent).parent)
  ) {
    at = outermost(at.parent).parent;
  }
  const call = at.parent;
  if (!(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  const place = placeOf(argument, call.arguments);
  const callee = unwrap(call.expression);
  if (ts.isNewExpression(call)) {
    return place === 0 && ts.isIdentifier(callee) && callee.text === 'Promise';
  }
  if (
    !ts.isPropertyAccessExpression(callee) ||
    place !== (CALLBACK_AT.get(callee.name.text) ?? 0)
  ) {
    return false;
  }
  return callee.name.text === 'from'
    ? ts.isIdentifier(callee.expression) && callee.expression.text === 'Array'
    : CALLS_ITS_CALLBACK.has(callee.name.text) &&
        !callsNothing(callee.expression, callee.name.text) &&
        isArrayLike(callee.expression, consts);
};

/**
 * `node` in the parentheses, `as` and `!` around it, as {@link unwrap} reads
 * past them.
 */
const outermost = (node: ts.Node): ts.Node => {
  let at = node;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    ts.isAsExpression(at.parent) ||
    ts.isNonNullExpression(at.parent)
  ) {
    at = at.parent;
  }
  return at;
};

/**
 * The array methods that call their callback for a hole too (`[,].find(f)`
 * calls `f` once), where the others skip it.
 */
const VISITS_HOLES: ReadonlySet<string> = new Set([
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
]);

/**
 * Whether `method` of `node` calls no function it's given: `node` is an
 * array literal with no elements, `[]`, or only holes, `[,]`, for a method
 * that skips them.
 */
const callsNothing = (node: ts.Expression, method: string): boolean => {
  const expression = unwrap(node);
  return (
    ts.isArrayLiteralExpression(expression) &&
    expression.elements.every(ts.isOmittedExpression) &&
    (expression.elements.length === 0 || !VISITS_HOLES.has(method))
  );
};

/**
 * What an argument passes: an array literal spread into the call passes its
 * elements, and one spread into those passes its own (`...[a, ...[b]]`).
 */
const passedBy = (argument: ts.Node): readonly ts.Node[] => {
  const spread = ts.isSpreadElement(argument)
    ? unwrap(argument.expression)
    : undefined;
  return spread && ts.isArrayLiteralExpression(spread)
    ? spread.elements.flatMap(passedBy)
    : [argument];
};

/**
 * The place `argument` takes among the arguments a call passes, counting the
 * elements of array literals spread into it ({@link passedBy}), or -1 when
 * it follows a spread whose length the check can't see.
 *
 * @param argument - The argument, in its parentheses ({@link outermost}).
 * @param written - The call's arguments as written.
 * @returns Its place.
 */
const placeOf = (
  argument: ts.Node,
  written?: readonly ts.Expression[],
): number | undefined => {
  const passed = written?.flatMap(passedBy);
  const place = passed?.indexOf(argument);
  return passed?.slice(0, place).some((each) => ts.isSpreadElement(each))
    ? -1
    : place;
};

/**
 * Whether `flags` holds `u` or `v`; `undefined` when the module passes flags
 * the check can't read all of.
 */
const unicodeFlags = (
  flags: ts.Expression | undefined,
  textOf: (node: ts.Expression) => Text,
): boolean | undefined => {
  if (!flags) return false;
  const { text } = textOf(flags);
  return text === undefined ? undefined : /[uv]/.test(text);
};

/**
 * The Unicode property escapes a module passes to `RegExp` in a string:
 * `new RegExp('\\p{L}+', 'u')`, or `RegExp(...)` without `new`.
 *
 * Lynx's engine (PrimJS) rejects every one of these, on both threads, with
 * "SyntaxError: invalid escape sequence in regular expression" (measured on
 * Lynx 4.1 on Android, and on iOS's main thread). It runs them only in a
 * regex literal, `/\p{L}+/u`, which the build spells out as the characters
 * the escape stands for (unicode-property-regex.ts). The build can't see a
 * pattern a module assembles from data at run time, so that one goes
 * unreported.
 *
 * @param code - The module's code, as it's bundled.
 * @param file - The module's file, which says whether it's TypeScript.
 * @returns Each escape once, in the order the module writes them.
 */
export const findPropertyEscapePatterns = (
  code: string,
  file: string,
): PropertyEscapePattern[] => {
  if (!HINT.test(code)) return [];
  const sourceFile = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    /\.[cm]?tsx?$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  );
  const bindings = singleBindings(sourceFile);
  const consts = constValues(bindings);
  const load = runAtLoad(sourceFile, bindings, consts);
  const textOf = textReader(consts);
  const found = new Map<string, PropertyEscapePattern>();
  // For each const a call reads, the escapes that call reports: an export
  // isn't named again for those, but is for one the call makes literal
  // (`'[\\' + P + ']'`).
  const passed = new Map<string, Set<string>>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      isRegExp(node.expression) &&
      node.arguments?.[0]
    ) {
      const unicode = unicodeFlags(node.arguments[1], textOf);
      if (unicode !== false) {
        const pattern = textOf(node.arguments[0]);
        const onCall = runsOnCall(node, consts, load);
        // A const a call built as the module loads reports says all its
        // export would; one only a function's call reads is still reported
        // as exported, at the configured level.
        if (!onCall) {
          for (const name of pattern.consts) {
            const escapes = passed.get(name) ?? new Set();
            for (const escape of pattern.escapes) escapes.add(escape);
            passed.set(name, escapes);
          }
        }
        for (const escape of pattern.escapes) {
          const flagsKnown = unicode === true;
          const key = `${onCall ? 'call' : 'load'}\0${escape}`;
          const known = found.get(key);
          // An escape seen with known flags anywhere is known; one also
          // seen with flags it can't read says so, for scriptChecksAllow.
          const anyKnown = flagsKnown || known?.flagsKnown === true;
          const anyUnknown =
            !flagsKnown ||
            known?.flagsKnown === false ||
            known?.someFlagsUnknown === true;
          found.set(key, {
            escape,
            flagsKnown: anyKnown,
            ...(onCall && { onCall: true as const }),
            ...(anyKnown && anyUnknown && { someFlagsUnknown: true as const }),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  // A pattern kept in a module of its own, `export const NAME = '…'` or
  // `export { NAME }`, which another module gives to RegExp. Following it
  // there would need the module graph's imports and re-exports, so the
  // module that exports it is named instead, as a "may". A string in an
  // object or array isn't counted: that's data, such as a syntax
  // highlighter's grammars, more often than a pattern.
  const exported = new Map<string, PropertyEscapePattern>();
  const addExport = (
    name: string,
    local: string,
    value: ts.Expression | undefined,
  ): void => {
    if (!value) return;
    for (const escape of textOf(value).escapes) {
      if (passed.get(local)?.has(escape)) continue;
      exported.set(`${name}\0${escape}`, {
        escape,
        flagsKnown: false,
        exportedAs: name,
      });
    }
  };
  for (const statement of sourceFile.statements) {
    if (
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ) &&
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          const name = declaration.name.text;
          addExport(name, name, declaration.initializer);
        }
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        const local = (element.propertyName ?? element.name).text;
        addExport(element.name.text, local, consts.get(local));
      }
    }
  }
  // One built as the module loads says all a call would, unless only the
  // call's flags are known: that one an entry can accept.
  const calls = [...found.values()].filter((pattern) => {
    const load = found.get(`load\0${pattern.escape}`);
    return !pattern.onCall || !load || (pattern.flagsKnown && !load.flagsKnown);
  });
  return [...calls, ...exported.values()];
};

/** A module as the bundle has it: its file, and the thread's layer. */
export type BundledFile = { file: string; layer: string };

/** A bundled module's escapes, with the layers whose copy has them. */
export type ScriptProblem = {
  readonly file: string;
  /** In the order `problemsIn` met them. */
  readonly layers: readonly string[];
  readonly patterns: readonly PropertyEscapePattern[];
};

/**
 * Keeps, for each module of the `lynx` environment and each thread's copy of
 * it, the escapes it passes to `RegExp` in a string, as angular.ts's
 * transform reports them.
 */
export type ScriptProblemCollector = {
  /**
   * Records one thread's copy of a module, as it's bundled. The copy
   * transformed again (a watch rebuild) replaces what it said.
   */
  record(file: string, layer: string, code: string): void;
  /** The problems of the modules among `modules`, a file once. */
  problemsIn(modules: Iterable<BundledFile>): ScriptProblem[];
};

export const createScriptProblemCollector = (): ScriptProblemCollector => {
  // By layer, then file.
  const found = new Map<string, Map<string, PropertyEscapePattern[]>>();
  return {
    record(file, layer, code) {
      const key = path.normalize(file);
      const patterns = findPropertyEscapePatterns(code, file);
      let layerPatterns = found.get(layer);
      if (patterns.length > 0) {
        if (!layerPatterns) found.set(layer, (layerPatterns = new Map()));
        layerPatterns.set(key, patterns);
      } else {
        layerPatterns?.delete(key);
      }
    },
    problemsIn(modules) {
      // By file, then layer: each thread's copy apart, as their flags can
      // differ (`flags` read on one, `'u'` written on the other).
      const byFile = new Map<string, Map<string, PropertyEscapePattern[]>>();
      for (const { file, layer } of modules) {
        const key = path.normalize(file);
        const patterns = found.get(layer)?.get(key);
        if (!patterns) continue;
        const layers = byFile.get(key) ?? new Map();
        layers.set(layer, patterns);
        byFile.set(key, layers);
      }
      // One problem per file and set of findings, with the threads that
      // have them: both threads only when both copies say the same.
      return [...byFile].flatMap(([file, layers]) => {
        const groups = new Map<
          string,
          { layers: string[]; patterns: readonly PropertyEscapePattern[] }
        >();
        for (const [layer, patterns] of layers) {
          const signature = JSON.stringify(patterns);
          const group = groups.get(signature);
          if (group) group.layers.push(layer);
          else groups.set(signature, { layers: [layer], patterns });
        }
        return [...groups.values()].map(({ layers, patterns }) => ({
          file,
          layers,
          patterns,
        }));
      });
    },
  };
};

/**
 * The package a file in `node_modules` belongs to: `@scope/name` or `name`.
 */
export const packageOf = (file: string): string | undefined =>
  /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](?!.*[\\/]node_modules[\\/])/
    .exec(file)?.[1]
    ?.split(path.sep)
    .join('/');

/**
 * The `scriptChecksAllow` entry a message suggests for `file`: its path in
 * its package (`zod/v4/core/regexes.js`), or its path in the project
 * (`src/app/slug.ts`), from the first folder inside it when it's outside.
 * None when that entry wouldn't name the file, as for `/app/src/a\b.js`
 * where folders are split by `/`: an entry reads a backslash as a folder.
 */
const allowEntryFor = (
  file: string,
  name: string,
  sep: string,
): string | undefined => {
  const marker = '/node_modules/';
  const filePath = slashed(file);
  const at = filePath.lastIndexOf(marker);
  const entry =
    at === -1
      ? name.replace(/^(?:\.\.\/)+/, '')
      : filePath.slice(at + marker.length);
  return namesFile(entry, file, sep) ? entry : undefined;
};

/**
 * What a message says to quiet what no `scriptChecksAllow` entry can.
 */
const OFF_ADVICE = 'If the code never runs on Lynx, set "scriptChecks": "off".';

/**
 * What a message about call-time `patterns` says to quiet them: the
 * `scriptChecksAllow` entry, for the escapes it can accept
 * ({@link isAcceptable}), and why it can't accept the others, built with
 * flags the check can't read at every call. With none it can accept, only
 * "off" quiets them.
 */
const allowAdvice = (
  entry: string,
  patterns: readonly PropertyEscapePattern[],
): string => {
  const accepted = patterns.filter(isAcceptable).map(({ escape }) => escape);
  const refused = patterns
    .filter((pattern) => !isAcceptable(pattern))
    .map(({ escape }) => escape);
  const them = refused.length > 1 ? 'them' : 'it';
  const why = `the check can't read the flags of every call that builds ${them}`;
  const list = `If the app never calls that function on Lynx, list "${entry}" in "scriptChecksAllow"`;
  if (refused.length === 0) return `${list}.`;
  if (accepted.length === 0) {
    return `"scriptChecksAllow" can't accept ${them}: ${why}. ${OFF_ADVICE}`;
  }
  return `${list}, which accepts ${accepted.join(', ')} but not ${refused.join(', ')}: ${why}.`;
};

/**
 * A message of {@link scriptCheckMessages}, and whether it's about patterns
 * built only when a function is called, which is a warning at every level.
 */
export type ScriptCheckMessage = {
  readonly message: string;
  readonly onCall: boolean;
};

/**
 * The message for each module that passes a property escape to `RegExp` in a
 * string: the file, the escapes, the threads, what happens and the fix.
 *
 * @param problems - The bundle's (ScriptProblemCollector.problemsIn).
 * @param rootPath - The project's folder, which file names are relative to.
 * @returns One message per module, in `problems`' order.
 */
export const scriptCheckMessages = (
  problems: readonly ScriptProblem[],
  rootPath: string,
): ScriptCheckMessage[] =>
  problems.flatMap(({ file, layers, patterns: all }) =>
    [
      all.filter((pattern) => !pattern.onCall),
      all.filter((pattern) => pattern.onCall),
    ]
      .filter((patterns) => patterns.length > 0)
      .map((patterns) => messageFor(file, layers, patterns, rootPath)),
  );

/**
 * One message: a module's escapes built as it loads, or when called.
 */
const messageFor = (
  file: string,
  layers: readonly string[],
  patterns: readonly PropertyEscapePattern[],
  rootPath: string,
): ScriptCheckMessage => {
  const name = path.relative(rootPath, file).split(path.sep).join('/');
  const calls = patterns.filter((pattern) => !pattern.exportedAs);
  const exports = new Map<string, string[]>();
  for (const { exportedAs, escape } of patterns) {
    if (exportedAs)
      exports.set(exportedAs, [...(exports.get(exportedAs) ?? []), escape]);
  }
  const what = [
    ...(calls.length > 0
      ? [
          `passes ${calls.map((pattern) => pattern.escape).join(', ')} to RegExp in a string`,
        ]
      : []),
    ...[...exports].map(
      ([exportName, escapes]) =>
        `exports ${exportName}, a string holding ${escapes.join(', ')}`,
    ),
  ].join(' and ');
  const threads =
    layers.length > 1
      ? 'on both threads'
      : layers[0] === LAYERS.BACKGROUND
        ? 'on the background thread'
        : 'on the main thread';
  const when =
    calls.length === 0
      ? 'if a module gives it to RegExp with the u or v flag, '
      : calls.every((pattern) => !pattern.flagsKnown)
        ? 'if its flags include u or v, '
        : '';
  const pkg = packageOf(file);
  const escapes = [...new Set(patterns.map((pattern) => pattern.escape))];
  const strings = escapes.filter(needsV);
  const escape = escapes.find((candidate) => !needsV(candidate));
  const fix = [
    ...(escape
      ? [
          `Write the pattern as a regex literal (/${escape}/u), which the build spells out as the characters it stands for, or build it from a literal's source: new RegExp(/${escape}/u.source + rest, 'u').`,
        ]
      : []),
    ...(strings.length > 0
      ? [
          `${strings.join(', ')} match${strings.length > 1 ? '' : 'es'} strings of characters, which only the v flag allows, and Lynx's engine has no v flag: no regular expression with ${strings.length > 1 ? 'them' : 'it'} runs there, so match those characters another way.`,
        ]
      : []),
  ].join(' ');
  const who = pkg
    ? ` The code is ${pkg}'s, so its authors can make that change.`
    : '';
  const onCall = patterns[0]!.onCall === true;
  const where = onCall ? ' in a function' : '';
  const effect = onCall
    ? 'on the device when that function runs. The module itself loads, so this is a warning even with "scriptChecks": "error".'
    : 'on the device; if that happens on the main thread as the app starts, the screen stays blank.';
  // A call-time pattern can be accepted one module at a time, which keeps
  // the check on for everything else; "off" is the only way out for one
  // built as the module loads.
  const entry = onCall ? allowEntryFor(file, name, path.sep) : undefined;
  const quiet = entry ? allowAdvice(entry, patterns) : OFF_ADVICE;
  return {
    message: `${name} ${what}${where} ${threads}. Lynx's engine rejects Unicode property escapes in a pattern built from a string, so ${when}the call throws "SyntaxError: invalid escape sequence in regular expression" ${effect} ${fix}${who} ${quiet}`,
    onCall,
  };
};

/**
 * A module as rspack's `finishModules` passes it: its file and its layer.
 */
type BundledModule = {
  nameForCondition(): string | null | undefined;
  readonly layer?: string | null;
};

const PLUGIN_NAME = 'lynx:angular:script-checks';

export type ScriptChecksOptions = {
  readonly collector: ScriptProblemCollector;
  readonly level: Exclude<ScriptChecks, 'off'>;
  readonly rootPath: string;
  /** The `scriptChecksAllow` entries (see {@link allowCallTimePatterns}). */
  readonly allow: readonly AllowEntry[];
};

/**
 * Reports, for the `lynx` environment, the bundle's modules that pass a
 * Unicode property escape to `RegExp` in a string, from rspack's module graph
 * once it's built (`finishModules`), so a file only reached for its types, or
 * left out of this build, doesn't count.
 *
 * A module rspack takes from its persistent cache isn't transformed again,
 * so the collector never hears about it. With that cache on, nothing is
 * reported, as with `intlChecks`: a check that sees only some modules would
 * come and go.
 *
 * The patterns built when called in the modules `allow` names are left out,
 * and the entries that left nothing out are one warning, at every level,
 * but for an optional entry whose module isn't in the build.
 */
export class ScriptChecksPlugin {
  readonly #options: ScriptChecksOptions;

  constructor(options: ScriptChecksOptions) {
    this.#options = options;
  }

  apply(compiler: Rspack.Compiler): void {
    const cache = compiler.options.cache;
    if (
      typeof cache === 'object' &&
      cache !== null &&
      cache.type === 'persistent'
    ) {
      return;
    }
    const { collector, level, rootPath, allow } = this.#options;
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.finishModules.tap(PLUGIN_NAME, (modules) => {
        const files: BundledFile[] = [];
        for (const module of modules as Iterable<BundledModule>) {
          const file = module.nameForCondition();
          if (
            file &&
            (module.layer === LAYERS.MAIN_THREAD ||
              module.layer === LAYERS.BACKGROUND)
          ) {
            files.push({ file, layer: module.layer });
          }
        }
        const { problems, unused } = allowCallTimePatterns(
          collector.problemsIn(files),
          allow.map(({ module }) => module),
        );
        const report = (message: string, fails: boolean): void => {
          const reports = fails ? compilation.errors : compilation.warnings;
          const error = new Error(message) as Error & { hideStack?: boolean };
          error.name = fails ? 'ScriptCheckError' : 'ScriptCheckWarning';
          // The stack would point into this plugin, not at the app's code.
          error.hideStack = true;
          reports.push(error as never);
        };
        for (const { message, onCall } of scriptCheckMessages(
          problems,
          rootPath,
        )) {
          report(message, level === 'error' && !onCall);
        }
        // A stale entry hides nothing, so it never fails the build; it's
        // said so the list doesn't outlive what it was for.
        const stale = staleAllowEntries(
          unused,
          allow,
          files.map(({ file }) => file),
        );
        if (stale.length > 0) report(unusedAllowMessage(stale), false);
      });
    });
  }
}

/**
 * Adds ScriptChecksPlugin to the `lynx` environment, unless `level` is
 * `'off'`, which also leaves `allow`'s entries unchecked. The `web`
 * environment runs in a browser, which runs the escapes.
 */
export const applyScriptChecks = (
  api: Pick<RsbuildPluginAPI, 'modifyBundlerChain' | 'context'>,
  {
    level,
    collector,
    allow,
  }: {
    readonly level: ScriptChecks;
    readonly collector: ScriptProblemCollector;
    readonly allow: readonly AllowEntry[];
  },
): void => {
  if (level === 'off') return;
  const rootPath = api.context.rootPath;
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain
      .plugin(PLUGIN_NAME)
      .use(ScriptChecksPlugin, [{ collector, level, rootPath, allow }]);
  });
};
