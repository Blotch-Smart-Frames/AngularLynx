import * as ts from 'typescript';
import { applyEdits, type Edit } from './source-map-edits.js';

/**
 * A module of one of Angular's packages (`@angular/core`, `@angular/common`
 * and the rest): the last `node_modules` in its path is followed by
 * `@angular/`. The last, because pnpm keeps packages in
 * `node_modules/.pnpm/<name>@<version>/node_modules/<name>`.
 */
const ANGULAR_PACKAGE =
  /[\\/]node_modules[\\/]@angular[\\/](?:(?![\\/]node_modules[\\/]).)*$/;

/**
 * Whether `file` is a module of one of Angular's packages, whose public
 * class fields the build assigns rather than defines (see layers.ts).
 *
 * @param file - The module's path.
 */
export const isAngularPackageModule = (file: string): boolean =>
  ANGULAR_PACKAGE.test(file);

/**
 * Gives each public class field declared without a value (`headers;`,
 * `static x;`) the value it has anyway, `void 0`, so the field is still the
 * object's own property once SWC assigns the class's fields (see layers.ts).
 *
 * The build sets the public fields of Angular's classes with an assignment
 * (`this.headers = v`), where SWC's ES2019 lowering defines each one through
 * its `_define_property` helper, a call PrimJS can't take away. But SWC's
 * assignment mode (`setPublicClassFields`) drops a field that has no value,
 * where a native class field, and the helper, give the object the property
 * with `undefined` in it. Angular's packages declare hundreds of such fields
 * and set most of them in their constructors, so without this an instance
 * would gain the property later, in another order, or not at all: one that
 * `in`, `Object.keys()` or `JSON.stringify()` tell apart from the same
 * object in a browser. With `= void 0`, SWC assigns it in the field's place,
 * as it does a field with a value.
 *
 * Private fields (`#x;`) are left alone: their lowering keeps them either
 * way.
 *
 * Edits never add or remove a line, so an inline source map moves with them
 * (see source-map-edits.ts).
 *
 * @param code - The module's code, before SWC.
 * @param filename - The module's path, for the parser.
 * @returns The rewritten code, or `code` itself when nothing applies.
 */
export const initializeDeclaredFields = (
  code: string,
  filename: string,
): string => {
  if (!code.includes('class')) {
    return code;
  }
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const edits: Edit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyDeclaration(node) &&
      node.initializer === undefined &&
      !ts.isPrivateIdentifier(node.name) &&
      // `accessor x;` makes a getter and a setter, not a field.
      !node.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.AccessorKeyword,
      )
    ) {
      const end = node.name.end;
      edits.push({ start: end, end, text: ' = void 0' });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return applyEdits(code, edits);
};
