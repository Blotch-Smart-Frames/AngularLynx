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
 * The name `node` reads as a global, if it's a plain identifier or
 * `globalThis.name` and its siblings.
 */
const globalName = (node: ts.Expression): string | undefined => {
  const expression = unwrap(node);
  if (ts.isIdentifier(expression)) return expression.text;
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    GLOBAL_OBJECTS.has(expression.expression.text)
  ) {
    return expression.name.text;
  }
  return undefined;
};

/**
 * What a condition says about the thread that runs the code it guards:
 * `'main'` for `__MAIN_THREAD__`, which is true only on the main thread,
 * `'background'` for `!__MAIN_THREAD__`, and `undefined` for anything else.
 */
const threadOf = (
  condition: ts.Expression,
): 'main' | 'background' | undefined => {
  const expression = unwrap(condition);
  if (
    ts.isPrefixUnaryExpression(expression) &&
    expression.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const inner = threadOf(expression.operand);
    return inner === 'main'
      ? 'background'
      : inner === 'background'
        ? 'main'
        : undefined;
  }
  return globalName(expression) === MAIN_THREAD_FLAG ? 'main' : undefined;
};

/**
 * The globals a condition checks with `typeof`, such as `__CreateView` in
 * `typeof __CreateView === 'function'`: the code it guards runs only where
 * the check passes, so it reads them only where they're there.
 */
const checkedWithTypeof = (condition: ts.Node): Set<string> => {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isTypeOfExpression(node)) {
      const name = globalName(node.expression);
      if (name !== undefined) names.add(name);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(condition);
  return names;
};

/**
 * The names the module declares, which aren't the globals.
 */
const declaredNames = (sourceFile: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const name = (node as { name?: ts.Node }).name;
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isBindingElement(node)) &&
      name !== undefined &&
      ts.isIdentifier(name)
    ) {
      names.add(name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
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
 *   `__MAIN_THREAD__ && ...`, the `else` of `if (!__MAIN_THREAD__)`;
 * - a branch behind `typeof` of the same global
 *   (`typeof __CreateView === 'function' && __CreateView(0)`), and `typeof`
 *   itself, which doesn't throw;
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
  const declared = declaredNames(sourceFile);
  const found = new Set<string>();

  const visit = (node: ts.Node, checked: ReadonlySet<string>): void => {
    if (isDeferred(node)) return;
    // A function called where it's defined runs at module level.
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) {
        visit(callee.body, checked);
        for (const argument of node.arguments) visit(argument, checked);
        return;
      }
    }
    if (ts.isTypeOfExpression(node)) return;
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      for (const clause of node.heritageClauses ?? []) visit(clause, checked);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) {
          visit(member.name, checked);
        }
        if (runsWithClass(member)) {
          if (ts.isClassStaticBlockDeclaration(member)) {
            visit(member.body, checked);
          } else if (ts.isPropertyDeclaration(member) && member.initializer) {
            visit(member.initializer, checked);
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
      const thread = threadOf(condition);
      visit(condition, checked);
      if (thread !== 'main') {
        visit(whenTrue, new Set([...checked, ...checkedWithTypeof(condition)]));
      }
      if (whenFalse && thread !== 'background') visit(whenFalse, checked);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
        visit(node.left, checked);
        if (threadOf(node.left) !== 'main') {
          visit(
            node.right,
            new Set([...checked, ...checkedWithTypeof(node.left)]),
          );
        }
        return;
      }
      if (operator === ts.SyntaxKind.BarBarToken) {
        visit(node.left, checked);
        if (threadOf(node.left) !== 'background') visit(node.right, checked);
        return;
      }
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const name = readsGlobal(node);
      if (
        name !== undefined &&
        MAIN_THREAD_GLOBALS.has(name) &&
        !checked.has(name) &&
        !(ts.isIdentifier(node) && declared.has(name))
      ) {
        found.add(name);
      }
      if (ts.isPropertyAccessExpression(node)) visit(node.expression, checked);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, checked));
  };

  visit(sourceFile, new Set());
  return [...found];
};

/**
 * The global `node` reads, if it reads one: an identifier used as a value, or
 * `globalThis.name` and its siblings.
 */
const readsGlobal = (
  node: ts.Identifier | ts.PropertyAccessExpression,
): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) {
    return ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text)
      ? node.name.text
      : undefined;
  }
  const parent = node.parent;
  // A property's own name, or an import's or export's, isn't a read.
  if (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportSpecifier(parent)
  ) {
    return undefined;
  }
  return node.text;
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
  return `${what}, but ${why}. There it throws as the file loads, so the background functions and main-thread refs that depend on it aren't there. Call it from a function the main thread runs, or behind if (__MAIN_THREAD__).`;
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
