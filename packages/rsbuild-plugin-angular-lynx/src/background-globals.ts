import path from 'node:path';
import type { RsbuildPluginAPI, Rspack } from '@lynx-js/rspeedy';
import * as ts from 'typescript';
import type { BackgroundEntries } from './background-entry.js';
import { isAngularLynxPackageModule, LAYERS } from './layers.js';

/**
 * Lynx's element functions (its element PAPI, from Lynx's
 * `type-element-api`), which only the main thread has. The runtime declares
 * them in `types/lynx.ts`, and a test keeps this list a superset of those.
 *
 * The background thread loads each file that calls `backgroundFn()`,
 * `createMainThreadRef()` or `new MainThreadRef()` at module level, and the
 * files it imports (background-entry.ts). One of these named at module level
 * there throws a ReferenceError as the file loads, which the runtime logs as
 * "<file> failed to load on the background thread" (issue #1169), and the
 * file's background functions never register. The build says so first
 * (issue #1172).
 */
export const MAIN_THREAD_GLOBALS: ReadonlySet<string> = new Set([
  '__AddClass',
  '__AddConfig',
  '__AddDataset',
  '__AddEvent',
  '__AddEventListener',
  '__AddInlineStyle',
  '__AddTimingListener',
  '__AppendElement',
  '__AsyncResolveElement',
  '__BindPipelineIDWithTimingFlag',
  '__CloneElement',
  '__ConsumeGesture',
  '__Create',
  '__CreateBlock',
  '__CreateComponent',
  '__CreateElement',
  '__CreateFor',
  '__CreateFrame',
  '__CreateGestureDetector',
  '__CreateIf',
  '__CreateImage',
  '__CreateList',
  '__CreateNonElement',
  '__CreatePage',
  '__CreateRawText',
  '__CreateScrollView',
  '__CreateText',
  '__CreateView',
  '__CreateWrapperElement',
  '__ElementAnimate',
  '__ElementFromBinary',
  '__ElementIsEqual',
  '__FirstElement',
  '__FlushElementTree',
  '__GeneratePipelineOptions',
  '__GetAttributeByName',
  '__GetAttributeNames',
  '__GetAttributes',
  '__GetChildren',
  '__GetClasses',
  '__GetComponentID',
  '__GetComputedStyleByKey',
  '__GetConfig',
  '__GetDataByKey',
  '__GetDataset',
  '__GetElementByUniqueId',
  '__GetElementByUniqueID',
  '__GetElementConfig',
  '__GetElementUniqueID',
  '__GetEvent',
  '__GetEvents',
  '__GetID',
  '__GetInlineStyle',
  '__GetInlineStyles',
  '__GetPageElement',
  '__GetParent',
  '__GetTag',
  '__GetTemplateParts',
  '__InsertElementBefore',
  '__InvokeUIMethod',
  '__IsTemplateElement',
  '__LastElement',
  '__LoadLepusChunk',
  '__MarkPartElement',
  '__MarkTemplateElement',
  '__MarkTiming',
  '__NextElement',
  '__OnLifecycleEvent',
  '__OnPipelineStart',
  '__QueryComponent',
  '__QuerySelector',
  '__QuerySelectorAll',
  '__RemoveElement',
  '__RemoveEventListener',
  '__RemoveGestureDetector',
  '__ReplaceElement',
  '__ReplaceElements',
  '__SetAttribute',
  '__SetClasses',
  '__SetConfig',
  '__SetCSSId',
  '__SetDataset',
  '__SetEvents',
  '__SetGestureDetector',
  '__SetGestureState',
  '__SetID',
  '__SetInlineStyles',
  '__SetLepusInitData',
  '__SetStaticStyle',
  '__SwapElement',
  '__UpdateComponentID',
  '__UpdateComponentInfo',
  '__UpdateForChildCount',
  '__UpdateIfNodeIndex',
  '__UpdateListCallbacks',
  '__UpdateListComponents',
]);

/** The globals code reaches a global through: `globalThis.__CreateView`. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set([
  'globalThis',
  'window',
  'self',
  'global',
]);

/** The flag the build sets on each thread (angular-webpack-plugin.ts). */
const MAIN_THREAD_FLAG = '__MAIN_THREAD__';

/**
 * Text a module needs before it's worth parsing: a name that could be one of
 * {@link MAIN_THREAD_GLOBALS}.
 */
const HINT = /\b__[A-Z]/;

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/**
 * The property `node` reads from a global object: `globalThis.name` or
 * `globalThis['name']`, and their siblings, unless the module declares that
 * object itself (a `const self = { ... }` isn't the global).
 */
const globalMember = (
  node: ts.Node,
  declared: ReadonlySet<string>,
): string | undefined => {
  if (
    !(
      ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
    ) ||
    !ts.isIdentifier(node.expression) ||
    !GLOBAL_OBJECTS.has(node.expression.text) ||
    declared.has(node.expression.text)
  ) {
    return undefined;
  }
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = unwrap(node.argumentExpression);
  return ts.isStringLiteralLike(key) ? key.text : undefined;
};

/**
 * The name `node` reads as a global, if it's a plain identifier or a
 * {@link globalMember}, and the module doesn't declare that identifier itself:
 * a parameter named `__MAIN_THREAD__` isn't the flag.
 */
const globalName = (
  node: ts.Expression,
  declared: ReadonlySet<string>,
): string | undefined => {
  const expression = unwrap(node);
  if (ts.isIdentifier(expression)) {
    return declared.has(expression.text) ? undefined : expression.text;
  }
  return globalMember(expression, declared);
};

/**
 * What code knows when a condition comes out a given way: that it doesn't
 * run on the background thread, or that some of the globals are there.
 */
type Facts = {
  /**
   * It doesn't run on the background thread: `__MAIN_THREAD__` was true, or
   * the condition can't come out that way (`if (false)`).
   */
  readonly notOnBackground: boolean;
  /** The globals a `typeof` check found there (`typeof __CreateView === 'function'`). */
  readonly present: ReadonlySet<string>;
};

const NO_FACTS: Facts = { notOnBackground: false, present: new Set() };
const NOT_ON_BACKGROUND: Facts = { notOnBackground: true, present: new Set() };

/**
 * What code knows when both conditions came out as it needs them to.
 */
const both = (a: Facts, b: Facts): Facts => ({
  notOnBackground: a.notOnBackground || b.notOnBackground,
  present: new Set([...a.present, ...b.present]),
});

/**
 * What code knows when either condition did, not knowing which. On the
 * background thread, it's the other one if one can't be:
 * `__MAIN_THREAD__ || typeof __CreateView === 'function'` true there means
 * the typeof check passed.
 */
const either = (a: Facts, b: Facts): Facts => {
  if (a.notOnBackground) return b;
  if (b.notOnBackground) return a;
  return {
    notOnBackground: false,
    present: new Set([...a.present].filter((name) => b.present.has(name))),
  };
};

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
]);
const INEQUALITY = new Set([
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * The global a `typeof` comparison finds there when it comes out as
 * `outcome`: `typeof __CreateView === 'function'` when true,
 * `typeof __CreateView === 'undefined'` when false, and the same with `!==`
 * the other way round.
 */
const checkedByTypeof = (
  expression: ts.BinaryExpression,
  outcome: boolean,
  declared: ReadonlySet<string>,
): string | undefined => {
  const operator = expression.operatorToken.kind;
  if (!EQUALITY.has(operator) && !INEQUALITY.has(operator)) return undefined;
  const [operand, literal] = ts.isTypeOfExpression(unwrap(expression.left))
    ? [unwrap(expression.left), unwrap(expression.right)]
    : [unwrap(expression.right), unwrap(expression.left)];
  if (!ts.isTypeOfExpression(operand) || !ts.isStringLiteralLike(literal)) {
    return undefined;
  }
  // True for an equality, false for an inequality, says the type is that one.
  const sameType = outcome === EQUALITY.has(operator);
  return sameType === (literal.text !== 'undefined')
    ? globalName(operand.expression, declared)
    : undefined;
};

/**
 * What code knows when `condition` comes out as `outcome`: `__MAIN_THREAD__`
 * true puts it on the main thread, and a `typeof` check that passes finds its
 * global there. Through `!`, `&&` and `||`: `__MAIN_THREAD__ && ready` true
 * is on the main thread, while `__MAIN_THREAD__ || ready` true may not be.
 * Names the module declares (`declared`) aren't the flag or the globals.
 */
const factsWhen = (
  condition: ts.Expression,
  outcome: boolean,
  declared: ReadonlySet<string>,
): Facts => {
  const expression = unwrap(condition);
  if (
    ts.isPrefixUnaryExpression(expression) &&
    expression.operator === ts.SyntaxKind.ExclamationToken
  ) {
    return factsWhen(expression.operand, !outcome, declared);
  }
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind;
    const left = factsWhen(expression.left, outcome, declared);
    const right = factsWhen(expression.right, outcome, declared);
    // `a && b` is true when both are, and false when either is.
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
      return outcome ? both(left, right) : either(left, right);
    }
    // `a || b` is true when either is, and false when both are.
    if (operator === ts.SyntaxKind.BarBarToken) {
      return outcome ? either(left, right) : both(left, right);
    }
    const checked = checkedByTypeof(expression, outcome, declared);
    return checked === undefined
      ? NO_FACTS
      : { notOnBackground: false, present: new Set([checked]) };
  }
  // `true` never comes out false, nor `false` true.
  if (
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return (expression.kind === ts.SyntaxKind.TrueKeyword) === outcome
      ? NO_FACTS
      : NOT_ON_BACKGROUND;
  }
  return outcome && globalName(expression, declared) === MAIN_THREAD_FLAG
    ? NOT_ON_BACKGROUND
    : NO_FACTS;
};

/**
 * The names `root` declares where its reads are counted: at its top level, in
 * its blocks and static blocks. These aren't the globals. A name declared in
 * a function that only runs later can't hide a read here, so those are left
 * out, other than a function declaration's own name, which belongs to the
 * scope around it. A function called where it's defined has a scope of its
 * own ({@link inlineScope}), so only its arguments count here.
 *
 * Blocks aren't told apart, so a `let` in one block hides the global in
 * another. That only misses a warning, rather than giving a wrong one.
 */
const declaredNames = (root: ts.Node): Set<string> => {
  const names = new Set<string>();
  const add = (name: ts.Node | undefined): void => {
    if (name !== undefined && ts.isIdentifier(name)) names.add(name.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) {
      add(node.name);
      return;
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) {
        for (const argument of node.arguments) visit(argument);
        return;
      }
    }
    if (isDeferred(node)) return;
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node) ||
      ts.isImportClause(node) ||
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isBindingElement(node)
    ) {
      add(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return names;
};

/**
 * The names declared where a function called where it's defined runs: those
 * around it, its own name, and what its parameters and body declare. A
 * parameter named `__MAIN_THREAD__` hides the flag in that function, not in
 * the rest of the module.
 */
const inlineScope = (
  callee: ts.FunctionExpression | ts.ArrowFunction,
  outer: ReadonlySet<string>,
): Set<string> => {
  const names = new Set(outer);
  if (callee.name) names.add(callee.name.text);
  for (const node of [...callee.parameters, callee.body]) {
    for (const name of declaredNames(node)) names.add(name);
  }
  return names;
};

/**
 * Whether `node` is a function whose body runs only when it's called.
 */
const isDeferred = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) ||
  ts.isConstructorDeclaration(node);

/**
 * Whether a class member's code runs when the class is defined: a static
 * field's initializer and a static block do, an instance field's runs as each
 * instance is made.
 */
const runsWithClass = (member: ts.ClassElement): boolean =>
  ts.isClassStaticBlockDeclaration(member) ||
  (ts.isPropertyDeclaration(member) &&
    (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0);

/**
 * The main-thread-only globals (see {@link MAIN_THREAD_GLOBALS}) a module
 * reads as it loads: at module level, in a static field or block, or in a
 * function it calls right there (`(() => { ... })()`).
 *
 * Code that may not run on the background thread isn't counted, to keep the
 * warning to what fails for certain:
 *
 * - a function's body, which runs only if something calls it there;
 * - a branch that runs only on the main thread: `if (__MAIN_THREAD__)`,
 *   `__MAIN_THREAD__ && ready && ...`, the `else` of `if (!__MAIN_THREAD__)`;
 * - a branch that runs only where a `typeof` check found the global
 *   (`typeof __CreateView === 'function' && __CreateView(0)`, the `else` of
 *   `typeof __CreateView === 'undefined'`), and `typeof __CreateView` itself,
 *   which doesn't throw;
 * - a branch its condition rules out: `if (false)`, `true || ...`;
 * - a name the module declares itself.
 *
 * @param code - The module's code, as the background thread gets it.
 * @param file - Its path, for the parser.
 * @returns Each global once, in the order the module first reads it.
 */
export const findModuleLevelMainThreadGlobals = (
  code: string,
  file: string,
): string[] => {
  if (!HINT.test(code)) return [];
  const sourceFile = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const found = new Set<string>();

  const visit = (
    node: ts.Node,
    checked: ReadonlySet<string>,
    declared: ReadonlySet<string>,
  ): void => {
    // An object literal's method runs when it's called, but its computed key
    // is worked out as the object is made. (A class's members are visited
    // with the class, below.)
    if (
      (ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
      ts.isComputedPropertyName(node.name)
    ) {
      visit(node.name, checked, declared);
      return;
    }
    if (isDeferred(node)) return;
    // A function called where it's defined runs at module level: its
    // arguments, then the defaults of the parameters they leave out, then its
    // body. A generator's body waits for the first next(), so it isn't counted.
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) {
        for (const argument of node.arguments)
          visit(argument, checked, declared);
        // Its parameters and body see what they declare.
        const inner = inlineScope(callee, declared);
        // A default runs for an argument left out or passed as `undefined`.
        // From a spread on, any argument may be there, so no default may run.
        const spread = node.arguments.findIndex(ts.isSpreadElement);
        callee.parameters.forEach((parameter, index) => {
          const argument = node.arguments[index];
          if (
            parameter.initializer &&
            (spread === -1 || index < spread) &&
            (argument === undefined || isUndefined(argument, declared))
          ) {
            visit(parameter.initializer, checked, inner);
          }
        });
        if (!(ts.isFunctionExpression(callee) && callee.asteriskToken)) {
          visit(callee.body, checked, inner);
        }
        return;
      }
    }
    // `typeof __CreateView` doesn't throw where it's missing, but
    // `typeof __CreateView(0)` calls it first.
    if (
      ts.isTypeOfExpression(node) &&
      globalName(node.expression, declared) !== undefined
    ) {
      return;
    }
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      for (const clause of node.heritageClauses ?? [])
        visit(clause, checked, declared);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) {
          visit(member.name, checked, declared);
        }
        if (runsWithClass(member)) {
          if (ts.isClassStaticBlockDeclaration(member)) {
            visit(member.body, checked, declared);
          } else if (ts.isPropertyDeclaration(member) && member.initializer) {
            visit(member.initializer, checked, declared);
          }
        }
      }
      return;
    }
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const condition = ts.isIfStatement(node)
        ? node.expression
        : node.condition;
      const whenTrue = ts.isIfStatement(node)
        ? node.thenStatement
        : node.whenTrue;
      const whenFalse = ts.isIfStatement(node)
        ? node.elseStatement
        : node.whenFalse;
      visit(condition, checked, declared);
      visitWhen(
        whenTrue,
        checked,
        declared,
        factsWhen(condition, true, declared),
      );
      if (whenFalse) {
        visitWhen(
          whenFalse,
          checked,
          declared,
          factsWhen(condition, false, declared),
        );
      }
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      // The right side runs only when the left comes out true for `&&`, and
      // false for `||`.
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.BarBarToken
      ) {
        visit(node.left, checked, declared);
        visitWhen(
          node.right,
          checked,
          declared,
          factsWhen(
            node.left,
            operator === ts.SyntaxKind.AmpersandAmpersandToken,
            declared,
          ),
        );
        return;
      }
    }
    if (
      ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const name = readsGlobal(node, declared);
      if (
        name !== undefined &&
        MAIN_THREAD_GLOBALS.has(name) &&
        !checked.has(name)
      ) {
        found.add(name);
      }
      ts.forEachChild(node, (child) => visit(child, checked, declared));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, checked, declared));
  };

  /**
   * Whether an argument is `undefined` for certain: `void 0`, or the global
   * `undefined` where the module doesn't declare its own.
   */
  const isUndefined = (
    argument: ts.Expression,
    declared: ReadonlySet<string>,
  ): boolean => {
    const expression = unwrap(argument);
    return (
      ts.isVoidExpression(expression) ||
      (ts.isIdentifier(expression) &&
        expression.text === 'undefined' &&
        !declared.has('undefined'))
    );
  };

  /**
   * Visits code that runs only when a condition came out a certain way:
   * not at all if that can't happen on the background thread, and otherwise
   * knowing the globals the condition found there.
   */
  const visitWhen = (
    node: ts.Node,
    checked: ReadonlySet<string>,
    declared: ReadonlySet<string>,
    facts: Facts,
  ): void => {
    if (facts.notOnBackground) return;
    visit(node, new Set([...checked, ...facts.present]), declared);
  };

  visit(sourceFile, new Set(), declaredNames(sourceFile));
  return [...found];
};

/**
 * The global `node` reads, if it reads one: an identifier used as a value, or
 * a {@link globalMember}. Not the module's own `__CreateView`, or a property
 * of its own `self` or `window`.
 */
const readsGlobal = (
  node:
    | ts.Identifier
    | ts.PropertyAccessExpression
    | ts.ElementAccessExpression,
  declared: ReadonlySet<string>,
): string | undefined => {
  if (!ts.isIdentifier(node)) return globalMember(node, declared);
  const parent = node.parent;
  // A property's own name, or an import's or export's, isn't a read, and
  // neither is the key a destructuring takes (`const { __CreateView: x } = api`).
  if (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportSpecifier(parent)
  ) {
    return undefined;
  }
  return declared.has(node.text) ? undefined : node.text;
};

/**
 * Keeps, for each module of the `lynx` environment's background layer, the
 * main-thread-only globals it reads as it loads, as angular.ts's transform
 * reports them.
 */
export type BackgroundGlobalsCollector = {
  /**
   * Records the background thread's copy of a module. The copy transformed
   * again (a watch rebuild) replaces what it said.
   */
  record(file: string, code: string): void;
  /** What `file` reads, if anything. */
  globalsIn(file: string): readonly string[];
};

export const createBackgroundGlobalsCollector =
  (): BackgroundGlobalsCollector => {
    const used = new Map<string, readonly string[]>();
    return {
      record(file, code) {
        const key = path.normalize(file);
        // AngularLynx's own packages run on both threads, and check which one
        // they're on before naming these.
        if (isAngularLynxPackageModule(key)) return;
        const globals = findModuleLevelMainThreadGlobals(code, file);
        if (globals.length > 0) {
          used.set(key, globals);
        } else {
          used.delete(key);
        }
      },
      globalsIn(file) {
        return used.get(path.normalize(file)) ?? [];
      },
    };
  };

/**
 * A file's path from the project, as a message names it.
 */
const projectFile = (file: string, rootPath: string): string =>
  path.relative(rootPath, file).split(path.sep).join('/');

/**
 * The warning for a module that reads main-thread-only globals as it loads.
 *
 * @param file - The module.
 * @param globals - What it reads.
 * @param loadedBy - The background module whose imports reach it, or the
 *   module itself when it's one; `undefined` when it isn't known.
 * @param rootPath - The project's folder, which file names are relative to.
 */
export const backgroundGlobalsMessage = (
  file: string,
  globals: readonly string[],
  loadedBy: string | undefined,
  rootPath: string,
): string => {
  const name = projectFile(file, rootPath);
  const what = `${name} uses ${globals.join(', ')} at module level, which only exists on the main thread`;
  const why =
    loadedBy === undefined
      ? 'the background thread loads it, as a file that calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level imports it'
      : path.normalize(loadedBy) === path.normalize(file)
        ? 'the background thread loads it, as it calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level'
        : `the background thread loads it, as ${projectFile(loadedBy, rootPath)} imports it and calls backgroundFn(), createMainThreadRef() or new MainThreadRef() at module level`;
  return `${what}, but ${why}. It's missing there, so the file can throw as it loads, and then the background functions and main-thread refs that depend on it aren't there. Call it from a function the main thread runs, or behind if (__MAIN_THREAD__).`;
};

/**
 * A module as rspack's `finishModules` passes it.
 */
type BundledModule = {
  nameForCondition(): string | null | undefined;
  readonly layer?: string | null;
};

/** The part of rspack's module graph this reads. */
type ModuleGraph = {
  getIssuer(module: BundledModule): BundledModule | null;
};

const PLUGIN_NAME = 'lynx:angular:background-globals';

export type BackgroundGlobalsOptions = {
  readonly collector: BackgroundGlobalsCollector;
  readonly backgroundEntries: Pick<BackgroundEntries, 'isBackgroundModule'>;
  readonly rootPath: string;
};

/**
 * Warns, for the `lynx` environment, about each module of the background
 * layer that reads a main-thread-only global as it loads, from rspack's module
 * graph once it's built (`finishModules`). Every module there is one the
 * background entry loads, or a module one of them imports.
 *
 * A module rspack takes from its persistent cache isn't transformed again,
 * so the collector never hears about it. With that cache on, nothing is
 * reported, as with intlChecks: a check that sees only some modules would
 * come and go.
 */
export class BackgroundGlobalsPlugin {
  readonly #options: BackgroundGlobalsOptions;

  constructor(options: BackgroundGlobalsOptions) {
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
    const { collector, backgroundEntries, rootPath } = this.#options;
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.finishModules.tap(PLUGIN_NAME, (modules) => {
        const moduleGraph = (
          compilation as unknown as { moduleGraph: ModuleGraph }
        ).moduleGraph;
        for (const module of modules as Iterable<BundledModule>) {
          const file = module.nameForCondition();
          if (!file || module.layer !== LAYERS.BACKGROUND) continue;
          const globals = collector.globalsIn(file);
          if (globals.length === 0) continue;
          const warning = new Error(
            backgroundGlobalsMessage(
              file,
              globals,
              loadingModule(module, moduleGraph, backgroundEntries),
              rootPath,
            ),
          ) as Error & { hideStack?: boolean };
          warning.name = 'BackgroundGlobalsWarning';
          // The stack would point into this plugin, not at the app's code.
          warning.hideStack = true;
          compilation.warnings.push(warning as never);
        }
      });
    });
  }
}

/**
 * The background module that `module` is loaded for: itself if it's one, or
 * the first one up the chain of modules that imported it.
 */
const loadingModule = (
  module: BundledModule,
  moduleGraph: ModuleGraph,
  backgroundEntries: Pick<BackgroundEntries, 'isBackgroundModule'>,
): string | undefined => {
  const seen = new Set<BundledModule>();
  for (
    let current: BundledModule | null = module;
    current && !seen.has(current);
    current = moduleGraph.getIssuer(current)
  ) {
    seen.add(current);
    const file = current.nameForCondition();
    if (file && backgroundEntries.isBackgroundModule(file)) return file;
  }
  return undefined;
};

/**
 * Adds BackgroundGlobalsPlugin to the `lynx` environment. The `web`
 * environment builds the same modules, so it would only repeat the warnings.
 */
export const applyBackgroundGlobalsCheck = (
  api: Pick<RsbuildPluginAPI, 'modifyBundlerChain' | 'context'>,
  options: Omit<BackgroundGlobalsOptions, 'rootPath'>,
): void => {
  const rootPath = api.context.rootPath;
  api.modifyBundlerChain((chain, { environment }) => {
    if (environment.name !== 'lynx') return;
    chain
      .plugin(PLUGIN_NAME)
      .use(BackgroundGlobalsPlugin, [{ ...options, rootPath }]);
  });
};
