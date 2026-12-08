import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import { applyEdits, type Edit } from './source-map-edits.js';

const RUNTIME_MODULE = '@blotch/angular-lynx';

/** Runtime functions whose module-level calls get an ID argument. */
const TAGGED_CALLS = new Set(['backgroundFn', 'createMainThreadRef']);
/** Runtime classes whose module-level `new` expressions get an ID argument. */
const TAGGED_CLASSES = new Set(['MainThreadRef']);

export type CrossThreadTransformOptions = {
  /** The directory the file keys are relative to, the same for both bundles. */
  root: string;
};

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
  calls.forEach((node, index) => {
    const edit = tagEdit(node, JSON.stringify(`${fileKey}:${index}`), code);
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
 * Gives the module-level calls in a bundle of Angular's unit-test build (an
 * esbuild bundle of a spec and the app's files it imports) the IDs
 * {@link transformCrossThread} gives them in each file.
 *
 * `ng test` also loads the modules the background thread loads in a realm of
 * their own, compiled from the files with {@link transformCrossThread} (the
 * unit-test builder in @blotch/angular-lynx-build, and the testing library's
 * background realm). A spec's handle reaches that realm's copy of a function
 * by its ID, so a call in the spec's bundle needs the ID its file gives it:
 * the file's key and the call's place among the file's module-level calls.
 *
 * esbuild writes each file's code after a `// path` comment, relative to its
 * working directory, which is how a call's file is found. It splits a file's
 * imports from the rest, so a file can have several sections. A file loaded
 * with `import()` is wrapped in `__esm({ "path"() { … } })`, and its
 * module-level code runs in that function.
 *
 * @param code - The bundle's JavaScript.
 * @param filename - The bundle's path.
 * @param options.root - The directory the file keys are relative to, as for
 *   {@link transformCrossThread}.
 * @param options.workingDirectory - esbuild's working directory, which the
 *   paths in its comments are relative to.
 * @returns The tagged bundle, or `code` itself when nothing applies.
 */
export const transformCrossThreadBundle = (
  code: string,
  filename: string,
  options: { root: string; workingDirectory: string },
): string => {
  if (!mayCallRuntime(code)) {
    return code;
  }
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
  );
  const runtime = runtimeBindings(sourceFile);
  const sections = bundleSections(code, options.workingDirectory);
  const counts = new Map<string, number>();
  const edits: Edit[] = [];

  const tag = (node: ts.CallExpression | ts.NewExpression, file: string) => {
    // Counted even when it gets no ID, as transformCrossThread counts it.
    const index = counts.get(file) ?? 0;
    counts.set(file, index + 1);
    const id = JSON.stringify(`${keyForFile(file, options.root)}:${index}`);
    const edit = tagEdit(node, id, code);
    if (edit) edits.push(edit);
  };
  /**
   * `file` is set while `node` is in that file's module-level code.
   */
  const visit = (node: ts.Node, file: string | undefined): void => {
    if (file !== undefined && isTaggedCall(node, runtime)) {
      tag(node, file);
    }
    const lazyFile = lazyModuleFile(node, options.workingDirectory);
    if (lazyFile !== undefined) {
      ts.forEachChild(node, (child) => visit(child, lazyFile));
      return;
    }
    const childFile =
      file !== undefined && !ts.isFunctionLike(node) && !ts.isClassLike(node)
        ? file
        : undefined;
    ts.forEachChild(node, (child) => visit(child, childFile));
  };
  for (const statement of sourceFile.statements) {
    visit(statement, sectionAt(sections, statement.getStart()));
  }
  return applyEdits(code, edits);
};

/** Where a file's code starts in a bundle, and the file; none for a module
 * that isn't a file, such as Angular's generated ones. */
type BundleSection = { start: number; file: string | undefined };

/**
 * The sections of an esbuild bundle: each `// path` comment esbuild writes
 * before a file's code. esbuild drops the files' own comments, except
 * license comments, which have spaces in them.
 */
const bundleSections = (
  code: string,
  workingDirectory: string,
): BundleSection[] =>
  [...code.matchAll(/^\/\/ (\S+)$/gm)].map((match) => ({
    start: match.index,
    file: bundlePath(match[1], workingDirectory),
  }));

/**
 * The file whose section `position` is in, if any.
 */
const sectionAt = (
  sections: readonly BundleSection[],
  position: number,
): string | undefined => {
  let file: string | undefined;
  for (const section of sections) {
    if (section.start > position) break;
    file = section.file;
  }
  return file;
};

/**
 * The file an esbuild path names, as the real path the other realm's build
 * resolves it to; undefined for a module that isn't a file, such as
 * `angular:test-bed-init`.
 */
const bundlePath = (
  name: string,
  workingDirectory: string,
): string | undefined => {
  if (/^[\w-]{2,}:/.test(name)) return undefined;
  const file = path.resolve(workingDirectory, name);
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * The file whose module-level code `node` runs, when it's the function of an
 * `__esm({ "path"() { … } })` wrapper, esbuild's for a module loaded lazily.
 */
const lazyModuleFile = (
  node: ts.Node,
  workingDirectory: string,
): string | undefined => {
  if (
    !ts.isMethodDeclaration(node) ||
    !ts.isStringLiteral(node.name) ||
    !ts.isObjectLiteralExpression(node.parent) ||
    !ts.isCallExpression(node.parent.parent) ||
    !ts.isIdentifier(node.parent.parent.expression) ||
    node.parent.parent.expression.text !== '__esm'
  ) {
    return undefined;
  }
  return bundlePath(node.name.text, workingDirectory);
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
 * `undefined` when the call can't take one.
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
  exports: Set<string>,
): boolean => {
  if (ts.isIdentifier(expression)) {
    const imported = runtime.named.get(expression.text);
    return imported !== undefined && exports.has(imported);
  }
  return (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    runtime.namespaces.has(expression.expression.text) &&
    exports.has(expression.name.text)
  );
};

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
