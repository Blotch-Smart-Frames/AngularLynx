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
 * The modules named in `scriptChecksAllow`, whose call-time patterns the app
 * accepts (see {@link allowCallTimePatterns}): the plugin's own option wins,
 * as with `scriptChecks`, then angular.json's `scriptChecksAllow` build
 * option, and none without either.
 *
 * @param option - The plugin's `scriptChecksAllow` option.
 * @param buildOptions - The Angular CLI's build options, under `ng build` or
 *   `ng serve`.
 * @returns A copy of the entries.
 * @throws When the value isn't an array of non-empty strings.
 */
export const resolveScriptChecksAllow = (
  option: readonly string[] | undefined,
  buildOptions: Readonly<Record<string, unknown>> | undefined,
): readonly string[] => {
  // Only an unset option falls through: an explicit null is checked below.
  const fromBuild = buildOptions?.['scriptChecksAllow'];
  const value: unknown =
    option !== undefined ? option : fromBuild !== undefined ? fromBuild : [];
  // Each index, as the matcher reads them: not the array's own iterator,
  // which a JavaScript config could replace, and a hole as undefined, which
  // every() would skip.
  const entries = Array.isArray(value)
    ? Array.from({ length: value.length }, (_, index): unknown => value[index])
    : undefined;
  if (
    !entries?.every((entry) => typeof entry === 'string' && entry.trim() !== '')
  ) {
    // angular.json's schema checks the type, but not that an entry has
    // text, and a plain rspeedy app's lynx.config.ts may be JavaScript.
    throw new Error(
      `pluginAngularLynx(): scriptChecksAllow must be an array of module paths, such as ['zod/v4/core/regexes.js'], not ${JSON.stringify(value)}.`,
    );
  }
  // A plain copy of what was checked.
  return entries as readonly string[];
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
 * The warning about `scriptChecksAllow` entries that accepted nothing in
 * this build: a mistyped path, a folder or a glob, a module the app no
 * longer bundles, or one that no longer builds such a pattern (a package
 * that fixed it), or builds it only as it loads or with flags the check
 * can't read, which an entry never accepts. So it says what an entry
 * accepts, not that the path is wrong.
 *
 * @param unused - The entries (AllowedProblems.unused), at least one.
 * @returns The message.
 */
export const unusedAllowMessage = (unused: readonly string[]): string => {
  const one = unused.length === 1;
  return `"scriptChecksAllow" lists ${unused.map((entry) => JSON.stringify(entry)).join(', ')}, which accepted no pattern in this build of the Lynx bundle. An entry accepts only a pattern with a Unicode property escape that its module builds in a function, with flags the check can read; a pattern built as the module loads is always reported. An entry is a file's path or its end, such as "zod/v4/core/regexes.js" or "src/app/slug.ts", not a folder or a glob. ${one ? 'Remove it, or correct the path if it names' : 'Remove them, or correct the path of any that names'} the wrong file.`;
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
        // A `for (const …)`'s name is bound in the loop, a statement's in
        // the block that holds it.
        const list = node.parent;
        const scope = ts.isVariableStatement(list.parent)
          ? list.parent.parent
          : list.parent;
        found.set(name, { fn: value, scope });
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
};

/**
 * The names of an iterator's methods that run a generator's body.
 */
const ITERATOR_STEPS: ReadonlySet<string> = new Set([
  'next',
  'return',
  'throw',
]);

/**
 * Whether the iterator `call` returns is stepped through where it's made:
 * `g().next()` (or `return`, `throw`), `for (… of g())`, `[...g()]`,
 * `f(...g())`, `yield* g()`, `Array.from(g())` or `const [a] = g()`. One
 * kept and stepped later (`const it = g(); it.next()`) isn't followed.
 */
const isStepped = (call: ts.Expression): boolean => {
  let at: ts.Node = call;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  const { parent } = at;
  if (ts.isPropertyAccessExpression(parent)) {
    return (
      ITERATOR_STEPS.has(parent.name.text) &&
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
    (ts.isVariableDeclaration(parent) && ts.isArrayBindingPattern(parent.name))
  );
};

/**
 * What runs as the module loads ({@link LoadTime}): each local function or
 * class ({@link callables}) a call or `new` that runs as it loads names, and
 * then each one a call in those names, and so on. A class counts only when
 * created with `new`, as calling one throws before its fields or constructor
 * run, and creating one runs its base's constructor and fields too, through
 * `super()`. A generator's body counts once the module steps through what a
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
  const load = { called, started };
  const queue: ts.Node[] = [sourceFile];
  /**
   * The local function or class `name` names where it's written.
   */
  const resolve = (name: ts.Expression): ts.Node | undefined => {
    const expression = unwrap(name);
    const target = ts.isIdentifier(expression)
      ? named.get(expression.text)
      : undefined;
    return target &&
      name.pos >= target.scope.pos &&
      name.end <= target.scope.end
      ? target.fn
      : undefined;
  };
  /**
   * The local class or function a class extends, which its constructor
   * runs: not an arrow function, which a class can't extend.
   */
  const baseOf = (fn: ts.Node): ts.Node | undefined => {
    if (!ts.isClassLike(fn)) return undefined;
    const base = fn.heritageClauses?.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types[0];
    const target = base && resolve(base.expression);
    return target && !ts.isArrowFunction(target) ? target : undefined;
  };
  const add = (to: Set<ts.Node>, fn: ts.Node): void => {
    to.add(fn);
    queue.push(fn);
  };
  const visit = (node: ts.Node): void => {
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
      const base = runs ? baseOf(fn) : undefined;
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
        for (let next = base; next && !called.has(next); next = baseOf(next)) {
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
      const value = consts.get(name);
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
      !isCreated(at.parent)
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
    const value = consts.get(expression.text);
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
  let at = fn;
  while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
  // An array literal spread into the call passes its elements as arguments.
  const spread =
    ts.isArrayLiteralExpression(at.parent) &&
    ts.isSpreadElement(at.parent.parent)
      ? at.parent.parent
      : undefined;
  const call = spread ? spread.parent : at.parent;
  if (!(ts.isCallExpression(call) || ts.isNewExpression(call))) return false;
  const place = placeOf(at, call.arguments);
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
        isArrayLike(callee.expression, consts);
};

/**
 * The place `argument` takes among the arguments a call passes, counting the
 * elements of an array literal spread into it (`f(...[a, b])`), or -1 when it
 * follows a spread whose length the check can't see.
 *
 * @param argument - The argument.
 * @param written - The call's arguments as written.
 * @returns Its place.
 */
const placeOf = (
  argument: ts.Node,
  written?: readonly ts.Expression[],
): number | undefined => {
  const passed = written?.flatMap((each): readonly ts.Node[] =>
    ts.isSpreadElement(each) && ts.isArrayLiteralExpression(each.expression)
      ? each.expression.elements
      : [each],
  );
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
 */
const allowEntryFor = (file: string, name: string): string => {
  const marker = '/node_modules/';
  const filePath = slashed(file);
  const at = filePath.lastIndexOf(marker);
  return at === -1
    ? name.replace(/^(?:\.\.\/)+/, '')
    : filePath.slice(at + marker.length);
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
  const quiet = onCall
    ? allowAdvice(allowEntryFor(file, name), patterns)
    : OFF_ADVICE;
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
  readonly allow: readonly string[];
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
 * and the entries that left nothing out are one warning, at every level.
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
          allow,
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
        if (unused.length > 0) report(unusedAllowMessage(unused), false);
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
    readonly allow: readonly string[];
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
