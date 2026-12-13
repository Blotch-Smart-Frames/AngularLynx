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
 * A Unicode property escape (`\p{L}`, `\P{Script=Greek}`) in a pattern's
 * text, after an even number of backslashes: `\\p{L}` is a backslash and then
 * `p{L}`.
 */
const PROPERTY_ESCAPE = /(?<!\\)(?:\\\\)*(\\[pP]\{[^}]*\}?)/g;

/**
 * Text a module needs before it's worth parsing: a `\\p` or `\\P`, which an
 * escape needs unless its pattern is split right after the backslash
 * (`'\\\\' + 'p{L}'`, which isn't seen: looking for a lone backslash would
 * parse nearly every module). `'\\\\p' + '{L}'` is seen. Not `RegExp` too: a
 * module can export a pattern another module gives it.
 */
const HINT = /\\[pP]/;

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
 * The `const`s a module declares with a value, by name, for a pattern kept in
 * one (`const WORD = '\\p{L}+'`). A name bound more than once, in any scope
 * and in any way (another `const`, a `let`, a parameter, an import), is left
 * out: which binding a use reads would need scopes, and reading the wrong
 * one would report a pattern the code never builds.
 */
const constValues = (
  sourceFile: ts.SourceFile,
): ReadonlyMap<string, ts.Expression> => {
  const values = new Map<string, ts.Expression | undefined>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const isConst =
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0;
      values.set(
        name,
        values.has(name) || !isConst ? undefined : node.initializer,
      );
    } else if (OTHER_BINDINGS.has(node.kind)) {
      const name = (node as ts.Node & { readonly name?: ts.Node }).name;
      if (name && ts.isIdentifier(name)) values.set(name.text, undefined);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return new Map(
    [...values].filter(
      (entry): entry is [string, ts.Expression] => entry[1] !== undefined,
    ),
  );
};

/**
 * How many characters of each end of a text are kept, for the escapes a join
 * makes across them. An escape is far shorter (`\\p{Script_Extensions=Greek}`).
 */
const EDGE = 256;

/**
 * What the check keeps of the text an expression holds that the module
 * writes out: the escapes in it, and its ends. Not the whole text, which
 * `const b = a + a; const c = b + b; …` doubles at each step, past what a
 * string can hold.
 */
type Text = {
  readonly escapes: ReadonlySet<string>;
  /** Its first {@link EDGE} characters, or all of it if it's shorter. */
  readonly head: string;
  /** Its last {@link EDGE} characters, or all of it if it's shorter. */
  readonly tail: string;
  readonly length: number;
  /** Whether that's all of it: no part comes from code the check can't read. */
  readonly complete: boolean;
};

/**
 * The escapes in `text`, in the order it writes them.
 */
const escapesIn = (text: string): Set<string> =>
  new Set(Array.from(text.matchAll(PROPERTY_ESCAPE), (match) => match[1]!));

const textOfString = (text: string, complete: boolean): Text => ({
  escapes: escapesIn(text),
  head: text.slice(0, EDGE),
  tail: text.slice(-EDGE),
  length: text.length,
  complete,
});

const UNREAD: Text = textOfString('', false);

/**
 * The text of `left` and then `right`: the escapes of each, and those that
 * start in `left` and end in `right` (`'\\p' + '{L}'`).
 */
const joined = (left: Text, right: Text): Text => {
  const edge = left.tail + right.head;
  const across = Array.from(edge.matchAll(PROPERTY_ESCAPE)).flatMap((match) => {
    const escape = match[1]!;
    const start = match.index + match[0].length - escape.length;
    return start < left.tail.length && start + escape.length > left.tail.length
      ? [escape]
      : [];
  });
  return {
    escapes: new Set([...left.escapes, ...right.escapes, ...across]),
    head:
      left.length < EDGE ? (left.head + right.head).slice(0, EDGE) : left.head,
    tail:
      right.length < EDGE ? (left.tail + right.tail).slice(-EDGE) : right.tail,
    length: left.length + right.length,
    complete: left.complete && right.complete,
  };
};

/**
 * Reads the text an expression holds that the module writes out: a string, a
 * template's literal parts, `String.raw`'s raw text, strings joined with
 * `+`, and a `const` holding one of these. What it can't read counts as no
 * text, so `/\p{L}/u.source + '+'` holds none (the build spells the literal
 * out, which is the fix).
 *
 * Each `const` is read once, as `const b = a + a; const c = b + b; …` would
 * otherwise double the work at each step. One that names itself reads as
 * nothing there.
 */
const textReader = (
  consts: ReadonlyMap<string, ts.Expression>,
): ((node: ts.Expression) => Text) => {
  const read = new Map<string, Text>();
  const reading = new Set<string>();
  const textOf = (node: ts.Expression): Text => {
    const expression = unwrap(node);
    if (ts.isStringLiteralLike(expression)) {
      return textOfString(expression.text, true);
    }
    if (ts.isTemplateExpression(expression)) {
      return textOfString(
        [
          expression.head.text,
          ...expression.templateSpans.map((span) => span.literal.text),
        ].join(''),
        false,
      );
    }
    if (
      ts.isTaggedTemplateExpression(expression) &&
      ts.isPropertyAccessExpression(expression.tag) &&
      ts.isIdentifier(expression.tag.expression) &&
      expression.tag.expression.text === 'String' &&
      expression.tag.name.text === 'raw'
    ) {
      // `String.raw` keeps the backslashes, which its parts' cooked text
      // drops: the template as written, between its backticks. Any `${…}` in
      // it is code, which holds no escape the pattern would.
      return textOfString(
        expression.template.getText().slice(1, -1),
        ts.isNoSubstitutionTemplateLiteral(expression.template),
      );
    }
    if (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      return joined(textOf(expression.left), textOf(expression.right));
    }
    if (ts.isIdentifier(expression)) {
      const name = expression.text;
      const value = consts.get(name);
      if (!value || reading.has(name)) return UNREAD;
      let text = read.get(name);
      if (!text) {
        reading.add(name);
        text = textOf(value);
        reading.delete(name);
        read.set(name, text);
      }
      return text;
    }
    return UNREAD;
  };
  return textOf;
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
  // Flags are a few letters, all in the ends a text keeps.
  const { head, tail, complete } = textOf(flags);
  if (/[uv]/.test(head + tail)) return true;
  return complete ? false : undefined;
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
  const consts = constValues(sourceFile);
  const textOf = textReader(consts);
  const found = new Map<string, PropertyEscapePattern>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      isRegExp(node.expression) &&
      node.arguments?.[0]
    ) {
      const unicode = unicodeFlags(node.arguments[1], textOf);
      if (unicode !== false) {
        for (const escape of textOf(node.arguments[0]).escapes) {
          const flagsKnown = unicode === true;
          const known = found.get(escape);
          // An escape seen with known flags anywhere is known.
          if (!known || (!known.flagsKnown && flagsKnown)) {
            found.set(escape, { escape, flagsKnown });
          }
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
  const addExport = (name: string, value: ts.Expression | undefined): void => {
    if (!value) return;
    for (const escape of textOf(value).escapes) {
      if (found.has(escape)) continue;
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
          addExport(declaration.name.text, declaration.initializer);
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
        addExport(element.name.text, consts.get(local));
      }
    }
  }
  return [...found.values(), ...exported.values()];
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
      type Entry = {
        layers: string[];
        patterns: Map<string, PropertyEscapePattern>;
      };
      const byFile = new Map<string, Entry>();
      for (const { file, layer } of modules) {
        const key = path.normalize(file);
        const patterns = found.get(layer)?.get(key);
        if (!patterns) continue;
        const entry: Entry = byFile.get(key) ?? {
          layers: [],
          patterns: new Map(),
        };
        if (!entry.layers.includes(layer)) entry.layers.push(layer);
        for (const pattern of patterns) {
          const key = `${pattern.exportedAs ?? ''}\0${pattern.escape}`;
          const known = entry.patterns.get(key);
          if (!known || (!known.flagsKnown && pattern.flagsKnown)) {
            entry.patterns.set(key, pattern);
          }
        }
        byFile.set(key, entry);
      }
      return [...byFile].map(([file, { layers, patterns }]) => ({
        file,
        layers,
        patterns: [...patterns.values()],
      }));
    },
  };
};

/**
 * The package a file in `node_modules` belongs to: `@scope/name` or `name`.
 */
const packageOf = (file: string): string | undefined =>
  /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/](?!.*[\\/]node_modules[\\/])/
    .exec(file)?.[1]
    ?.split(path.sep)
    .join('/');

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
): string[] =>
  problems.map(({ file, layers, patterns }) => {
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
        ? 'if a module gives it to RegExp with the u flag, '
        : calls.every((pattern) => !pattern.flagsKnown)
          ? 'if its flags include u, '
          : '';
    const pkg = packageOf(file);
    const escape = patterns[0]!.escape;
    const fix = `Write the pattern as a regex literal (/${escape}/u), which the build spells out as the characters it stands for, or build it from a literal's source: new RegExp(/${escape}/u.source + rest, 'u').`;
    const who = pkg
      ? ` The code is ${pkg}'s, so its authors can make that change.`
      : '';
    return `${name} ${what} ${threads}. Lynx's engine rejects Unicode property escapes in a pattern built from a string, so ${when}the call throws "SyntaxError: invalid escape sequence in regular expression" on the device; if that happens on the main thread as the app starts, the screen stays blank. ${fix}${who} If the code never runs on Lynx, set "scriptChecks": "off".`;
  });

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
    const { collector, level, rootPath } = this.#options;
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
        const reports =
          level === 'error' ? compilation.errors : compilation.warnings;
        for (const message of scriptCheckMessages(
          collector.problemsIn(files),
          rootPath,
        )) {
          const error = new Error(message) as Error & { hideStack?: boolean };
          error.name =
            level === 'error' ? 'ScriptCheckError' : 'ScriptCheckWarning';
          // The stack would point into this plugin, not at the app's code.
          error.hideStack = true;
          reports.push(error as never);
        }
      });
    });
  }
}

/**
 * Adds ScriptChecksPlugin to the `lynx` environment, unless `level` is
 * `'off'`. The `web` environment runs in a browser, which runs the escapes.
 */
export const applyScriptChecks = (
  api: Pick<RsbuildPluginAPI, 'modifyBundlerChain' | 'context'>,
  {
    level,
    collector,
  }: {
    readonly level: ScriptChecks;
    readonly collector: ScriptProblemCollector;
  },
): void => {
  if (level === 'off') return;
  const rootPath = api.context.rootPath;
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain
      .plugin(PLUGIN_NAME)
      .use(ScriptChecksPlugin, [{ collector, level, rootPath }]);
  });
};
