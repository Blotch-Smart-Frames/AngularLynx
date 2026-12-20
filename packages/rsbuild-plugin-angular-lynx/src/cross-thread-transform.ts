import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import {
  applyEdits,
  decodeMappings,
  type Edit,
  type SourceMapPayload,
} from './source-map-edits.js';

const RUNTIME_MODULE = '@blotch/angular-lynx';

/** Runtime functions whose module-level calls get an ID argument. */
const TAGGED_CALLS = new Set(['backgroundFn', 'createMainThreadRef']);
/** Runtime classes whose module-level `new` expressions get an ID argument. */
const TAGGED_CLASSES = new Set(['MainThreadRef']);

export type CrossThreadTransformOptions = {
  /** The directory the file keys are relative to, the same for both bundles. */
  root: string;
  /**
   * Set for the background thread's modules in a development build with hot
   * updates. Each call then also gets the module's `import.meta.webpackHot`,
   * after its ID: the run of the module that defines the value, which the
   * runtime tells an updated module's values from its replaced run's by
   * (`ɵModuleRun` in the runtime's background-modules.ts, issue #1591).
   */
  moduleRuns?: boolean;
};

/**
 * The argument {@link CrossThreadTransformOptions.moduleRuns} adds, which is
 * also how hot-updates.ts passes a run of the app's entry.
 */
export const MODULE_RUN = 'import.meta.webpackHot';

/**
 * Gives each module-level `backgroundFn(fn)`, `createMainThreadRef(value)` and
 * `new MainThreadRef(value)` one more argument: an ID from the file and the
 * call's position, such as `'3f9a1c2b7d:0'`.
 *
 * Angular runs on the main thread only, but the background thread runs the
 * modules that make these calls too (see background-entry.ts), for the
 * functions that main-thread code calls there. The main thread sends a handle
 * or ref across by this ID, and the other thread finds its own copy by it.
 * The runtime's fallback is a counter, which only matches if both threads run
 * the same calls in the same order. They don't: the background thread runs
 * only some of the app's modules, and in a different order, and Angular code
 * (which also creates refs) runs on the main thread only.
 *
 * Calls inside a function or class are left alone, since one call site can run
 * any number of times there.
 *
 * @param code - The module's JavaScript.
 * @param filename - The module's path.
 * @param options - See {@link CrossThreadTransformOptions}.
 * @returns The transformed code, or `code` itself when nothing applies.
 */
export const transformCrossThread = (
  code: string,
  filename: string,
  options: CrossThreadTransformOptions,
): string => {
  const calls = findModuleLevelCalls(code, filename);
  if (calls.length === 0) {
    return code;
  }

  const fileKey = keyForFile(filename, options.root);
  const edits: Edit[] = [];
  // Numbered in source order, so both bundles give a call the same ID.
  // The run goes after the ID, which keeps its place in every build.
  const run = options.moduleRuns ? `, ${MODULE_RUN}` : '';
  calls.forEach((node, index) => {
    const edit = tagEdit(
      node,
      JSON.stringify(`${fileKey}:${index}`) + run,
      code,
    );
    if (edit) edits.push(edit);
  });

  // Edits never overlap: each goes after one call's arguments.
  return applyEdits(code, edits);
};

/**
 * Whether the module calls `backgroundFn()`, `createMainThreadRef()` or
 * `new MainThreadRef()` at module level, so the background thread has to run
 * it too. These are the calls {@link transformCrossThread} tags.
 *
 * @param code - The module's JavaScript.
 * @param filename - The module's path.
 * @returns `true` when the module defines a value the main thread can send
 *   across by ID.
 */
export const definesCrossThreadValues = (
  code: string,
  filename: string,
): boolean => findModuleLevelCalls(code, filename).length > 0;

/**
 * The module-level calls of the runtime's tagged functions and classes, in
 * source order, under whatever names the module imports them as.
 */
export const findModuleLevelCalls = (
  code: string,
  filename: string,
): Array<ts.CallExpression | ts.NewExpression> => {
  if (!mayCallRuntime(code)) {
    return [];
  }

  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const runtime = runtimeBindings(sourceFile);
  const calls: Array<ts.CallExpression | ts.NewExpression> = [];

  const visit = (node: ts.Node, topLevel: boolean): void => {
    if (topLevel && isTaggedCall(node, runtime)) {
      calls.push(node);
    }
    const childTopLevel =
      topLevel && !ts.isFunctionLike(node) && !ts.isClassLike(node);
    ts.forEachChild(node, (child) => visit(child, childTopLevel));
  };
  visit(sourceFile, true);
  return calls;
};

/**
 * The calls of the runtime's functions named `names`, anywhere in the module,
 * in source order, under whatever names the module imports them as.
 *
 * @param code - The module's JavaScript.
 * @param filename - The module's path.
 * @param names - The functions' exported names.
 * @returns The calls.
 */
export const findRuntimeCalls = (
  code: string,
  filename: string,
  names: ReadonlySet<string>,
): ts.CallExpression[] => {
  if (!code.includes(RUNTIME_MODULE)) return [];
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const runtime = runtimeBindings(sourceFile);
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      isRuntimeReference(node.expression, runtime, names)
    ) {
      calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
};

/**
 * Gives the calls in a bundle of Angular's unit-test build (an esbuild bundle
 * of a spec and the app's files it imports) the IDs
 * {@link transformCrossThread} gives them in their files.
 *
 * `ng test` also loads the modules the background thread loads in a realm of
 * their own, compiled from the files with {@link transformCrossThread} (the
 * unit-test builder in @blotch/angular-lynx-build, and the testing library's
 * background realm). A spec's handle reaches that realm's copy of a function
 * by its ID, so a call in the spec's bundle needs the ID its file gives it:
 * the file's key and the call's place among the file's module-level calls.
 *
 * The bundle's source map says where each call came from. Its place is
 * counted in that file as it is on disk, not in the bundle: esbuild drops
 * code it can tell never runs, such as `false && backgroundFn(…)`, which the
 * file still counts. A call the map doesn't place at the start of one of its
 * file's module-level calls, such as one in a function, gets no ID, and runs
 * where the spec's do.
 *
 * @param code - The bundle's JavaScript.
 * @param filename - The bundle's path, which the map's sources are relative to.
 * @param options.root - The directory the file keys are relative to, as for
 *   {@link transformCrossThread}.
 * @param options.map - The bundle's source map. Without one, nothing is
 *   tagged.
 * @returns The tagged bundle, or `code` itself when nothing applies.
 */
export const transformCrossThreadBundle = (
  code: string,
  filename: string,
  options: { root: string; map: SourceMapPayload | undefined },
): string => {
  const { map } = options;
  if (!map || !mayCallRuntime(code)) {
    return code;
  }
  let lines: ReturnType<typeof decodeMappings>;
  try {
    lines = decodeMappings(map.mappings);
  } catch {
    return code;
  }
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const runtime = runtimeBindings(sourceFile);
  const files = new Map<number, SourceCalls | undefined>();
  const sourceCalls = (index: number): SourceCalls | undefined => {
    if (!files.has(index)) {
      files.set(index, readSourceCalls(map, index, filename));
    }
    return files.get(index);
  };
  const edits: Edit[] = [];

  const visit = (node: ts.Node): void => {
    if (isTaggedCall(node, runtime)) {
      const id = sourceId(node, sourceFile, lines, sourceCalls, options.root);
      const edit = id === undefined ? undefined : tagEdit(node, id, code);
      if (edit) edits.push(edit);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return applyEdits(code, edits);
};

/**
 * A source file's module-level calls, as {@link findModuleLevelCalls} finds
 * them, with where each starts and where its callee ends.
 */
type SourceCalls = {
  file: string;
  calls: { start: number; calleeEnd: number }[];
  lineStarts: readonly number[];
};

/**
 * The module-level calls of the map's source `index`, read from the file on
 * disk, as the realm's build reads it; undefined for a source that isn't a
 * file, such as Angular's generated modules, or one that can't be read.
 */
const readSourceCalls = (
  map: SourceMapPayload,
  index: number,
  bundle: string,
): SourceCalls | undefined => {
  const source = map.sources?.[index];
  if (source === undefined || /^[\w-]{2,}:/.test(source)) return undefined;
  let file = path.resolve(path.dirname(bundle), map.sourceRoot ?? '', source);
  let text: string;
  try {
    // The real path, as the realm's build resolves it to.
    file = fs.realpathSync(file);
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const calls = findModuleLevelCalls(text, file);
  return {
    file,
    calls: calls.map((call) => ({
      start: call.getStart(),
      calleeEnd: call.expression.getEnd(),
    })),
    lineStarts: calls[0]?.getSourceFile().getLineStarts() ?? [],
  };
};

/**
 * The ID of the module-level call the map places `node` at, if it places it
 * at one: from the start of the call to the end of its callee, so a
 * `new MainThreadRef()` mapped at `new` or at the class matches.
 */
const sourceId = (
  node: ts.CallExpression | ts.NewExpression,
  sourceFile: ts.SourceFile,
  lines: ReturnType<typeof decodeMappings>,
  sourceCalls: (index: number) => SourceCalls | undefined,
  root: string,
): string | undefined => {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.expression.getStart(),
  );
  const segment = lines[line]?.find((each) => each[0] === character);
  if (segment === undefined || segment.length === 1) return undefined;
  const source = sourceCalls(segment[1]);
  const lineStart = source?.lineStarts[segment[2]];
  if (source === undefined || lineStart === undefined) return undefined;
  const position = lineStart + segment[3];
  const index = source.calls.findIndex(
    (call) => call.start <= position && position < call.calleeEnd,
  );
  if (index === -1) return undefined;
  return JSON.stringify(`${keyForFile(source.file, root)}:${index}`);
};

/**
 * Whether `code` can call the runtime's tagged functions at all: a quick
 * check before parsing it.
 */
const mayCallRuntime = (code: string): boolean =>
  code.includes(RUNTIME_MODULE) &&
  // MainThreadRef also finds createMainThreadRef.
  (code.includes('backgroundFn') || code.includes('MainThreadRef'));

/**
 * Whether `node` calls one of the runtime's tagged functions or classes.
 */
const isTaggedCall = (
  node: ts.Node,
  runtime: RuntimeBindings,
): node is ts.CallExpression | ts.NewExpression =>
  (ts.isCallExpression(node) &&
    isRuntimeReference(node.expression, runtime, TAGGED_CALLS)) ||
  (ts.isNewExpression(node) &&
    isRuntimeReference(node.expression, runtime, TAGGED_CLASSES));

/**
 * The edit that inserts `id` after the call's arguments, or after an
 * `undefined` first argument when there are none (`new MainThreadRef()`).
 * `undefined` when the call can't take one. `id` may carry more arguments
 * after the ID, such as the module's run.
 */
const tagEdit = (
  node: ts.CallExpression | ts.NewExpression,
  id: string,
  code: string,
): Edit | undefined => {
  const args = node.arguments ?? ts.factory.createNodeArray();
  // A second argument is already an ID, and a spread could fill the ID's
  // parameter itself.
  if (args.length > 1 || args.some(ts.isSpreadElement)) return undefined;
  if (args.length === 1) {
    return { start: args[0].end, end: args[0].end, text: `, ${id}` };
  }
  // `new MainThreadRef` without parentheses has nowhere to insert into.
  const close = node.getEnd() - 1;
  if (code[close] !== ')') return undefined;
  return { start: close, end: close, text: `undefined, ${id}` };
};

/**
 * The names the module imports the runtime's exports under: named imports by
 * local name, and namespace imports (`import * as lynx from …`).
 */
type RuntimeBindings = {
  named: Map<string, string>;
  namespaces: Set<string>;
};

const runtimeBindings = (sourceFile: ts.SourceFile): RuntimeBindings => {
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== RUNTIME_MODULE
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      continue;
    }
    for (const element of bindings.elements) {
      named.set(element.name.text, (element.propertyName ?? element.name).text);
    }
  }
  return { named, namespaces };
};

/**
 * Whether `expression` is one of `exports`, imported from the runtime under any
 * local name or reached through a namespace import.
 */
const isRuntimeReference = (
  expression: ts.Expression,
  runtime: RuntimeBindings,
  exports: ReadonlySet<string>,
): boolean => {
  if (ts.isIdentifier(expression)) {
    const imported = runtime.named.get(expression.text);
    return (
      imported !== undefined && exports.has(imported) && !isShadowed(expression)
    );
  }
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    runtime.namespaces.has(expression.expression.text) &&
    exports.has(expression.name.text) &&
    !isShadowed(expression.expression)
  );
};

/**
 * Whether a declaration between `identifier` and the top of the module gives
 * its name another value: a parameter, a variable, a function or a class
 * declared in a function, a block, a loop or a `catch` around it. Such a
 * name isn't the runtime's import, though it's spelled the same, so a call
 * through it is the module's own: `async function prepare(boot) { await
 * boot(); }` beside `import { bootstrapApplication as boot }`. Only the module
 * itself declares the import, so the search stops below it.
 */
const isShadowed = (identifier: ts.Identifier): boolean => {
  const name = identifier.text;
  let child: ts.Node = identifier;
  for (
    let scope: ts.Node = identifier.parent;
    !ts.isSourceFile(scope);
    child = scope, scope = scope.parent
  ) {
    if (declaresName(scope, child, name)) return true;
  }
  return false;
};

/**
 * Whether `scope` itself declares `name`, as {@link isShadowed} looks for,
 * for a reference inside its `child`.
 */
const declaresName = (
  scope: ts.Node,
  child: ts.Node,
  name: string,
): boolean => {
  if (ts.isFunctionLike(scope)) {
    // A function expression's own name is bound inside it, parameters
    // included. A `var` anywhere in its body, outside nested functions, is
    // bound only in the body: a parameter's default value doesn't see it.
    return (
      scope.parameters.some((parameter) => bindsName(parameter.name, name)) ||
      (ts.isFunctionExpression(scope) && scope.name?.text === name) ||
      ('body' in scope && scope.body === child && declaresVar(scope.body, name))
    );
  }
  // A static block keeps its `var`s to itself, as a function does.
  if (ts.isClassStaticBlockDeclaration(scope)) {
    return declaresVar(scope.body, name);
  }
  if (ts.isClassExpression(scope)) return scope.name?.text === name;
  if (ts.isCatchClause(scope)) {
    const declaration = scope.variableDeclaration;
    return declaration !== undefined && bindsName(declaration.name, name);
  }
  if (
    ts.isForStatement(scope) ||
    ts.isForInStatement(scope) ||
    ts.isForOfStatement(scope)
  ) {
    const initializer = scope.initializer;
    return (
      initializer !== undefined &&
      ts.isVariableDeclarationList(initializer) &&
      initializer.declarations.some((declaration) =>
        bindsName(declaration.name, name),
      )
    );
  }
  if (ts.isBlock(scope) || ts.isCaseBlock(scope)) {
    const statements = ts.isBlock(scope)
      ? scope.statements
      : scope.clauses.flatMap((clause) => [...clause.statements]);
    return statements.some((statement) => declaresLexically(statement, name));
  }
  return false;
};

/**
 * Whether `statement` declares `name` with `let`, `const`, `function` or `class`.
 */
const declaresLexically = (statement: ts.Statement, name: string): boolean => {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name?.text === name;
  }
  return (
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0 &&
    statement.declarationList.declarations.some((declaration) =>
      bindsName(declaration.name, name),
    )
  );
};

/**
 * Whether a function's body declares `name` with `var`, outside nested functions.
 */
const declaresVar = (body: ts.Node, name: string): boolean => {
  let found = false;
  const visit = (node: ts.Node): void => {
    // A nested function's `var`s, and a class static block's, are its own.
    if (
      found ||
      ts.isFunctionLike(node) ||
      ts.isClassStaticBlockDeclaration(node)
    ) {
      return;
    }
    if (
      ts.isVariableDeclarationList(node) &&
      (node.flags & ts.NodeFlags.BlockScoped) === 0 &&
      node.declarations.some((declaration) => bindsName(declaration.name, name))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
};

/**
 * Whether a binding, such as a parameter or a destructuring pattern, names `name`.
 */
const bindsName = (binding: ts.BindingName, name: string): boolean =>
  ts.isIdentifier(binding)
    ? binding.text === name
    : binding.elements.some(
        (element) =>
          !ts.isOmittedExpression(element) && bindsName(element.name, name),
      );

/**
 * The file's path from `root`, in POSIX form so a Windows build gives the
 * same keys and messages.
 */
export const projectPath = (filename: string, root: string): string =>
  path.relative(root, filename).split(path.sep).join('/');

/**
 * A short hash of the file's {@link projectPath}: the part of each ID before
 * the colon. The background entry passes it to the runtime with the file's
 * path, so an error about an ID can name the file (see background-entry.ts).
 */
export const keyForFile = (filename: string, root: string): string =>
  createHash('sha1')
    .update(projectPath(filename, root))
    .digest('hex')
    .slice(0, 10);
