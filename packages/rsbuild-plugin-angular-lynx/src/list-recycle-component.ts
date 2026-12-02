// cspell:words ɵLynxListItemsPipe
import path from 'node:path';
import type * as AngularCompiler from '@angular/compiler';
import * as ts from 'typescript';
import {
  type RecycleRewrite,
  mayRecycle,
  rewriteRecyclingLists,
} from './list-recycle-template.js';
import { applyEdits, type Edit } from './source-map-edits.js';

/** The names the copy imports the rewrite's directive and pipe under. */
const LIST_FOR = 'ɵLynxRecycleListFor';
const ITEMS_PIPE = 'ɵLynxRecycleListItems';

/** Where a refusal points: 1-based, as editors count. */
export type RecycleWarning = {
  file: string;
  line: number;
  column: number;
  message: string;
};

export type ComponentCopy = {
  /** The copy's source. */
  source: string;
  /** The external templates the copy uses rewritten: each original, its copy, and the copy's text. */
  templates: { original: string; copy: string; text: string }[];
  /**
   * The copy's module specifiers that differ from the original's: each
   * absolute path, and the relative specifier it stands for.
   */
  specifiers: Map<string, string>;
};

export type CopyOptions = {
  /** The component file. */
  file: string;
  source: string;
  /** Where its copy goes. */
  copyFile: string;
  /** Where a copy of one of its external templates goes. */
  templateCopyOf: (template: string) => string;
  readFile: (file: string) => string | undefined;
};

// The key in quotes too, as the metadata may write it.
const TEMPLATE_URL = /['"]?templateUrl['"]?\s*:\s*['"`]([^'"`]+)['"`]/g;

/**
 * Whether a component file might hold a `<list recycle>`, in its own
 * templates or in a `templateUrl`, checked on the text alone.
 */
export const mayRecycleIn = (
  file: string,
  source: string,
  readFile: (file: string) => string | undefined,
): boolean =>
  mayRecycle(source) ||
  [...source.matchAll(TEMPLATE_URL)].some(([, url]) =>
    mayRecycle(readFile(path.resolve(path.dirname(file), url!)) ?? ''),
  );

/**
 * A path as a module specifier or URL takes it: with forward slashes.
 */
const posix = (file: string): string => file.split(path.sep).join('/');

const isComponentDecorator = (decorator: ts.Decorator): boolean => {
  const call = decorator.expression;
  if (!ts.isCallExpression(call)) return false;
  const callee = call.expression;
  const name = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isIdentifier(callee)
      ? callee.text
      : undefined;
  return name === 'Component';
};

const isStringLike = (
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

const isRelative = (specifier: string): boolean =>
  /^\.\.?(?:[/\\]|$)/.test(specifier);

/**
 * Text for inside a literal: what would end it or start an escape, escaped.
 */
const escapeFor = (
  literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral,
  source: string,
  text: string,
): string => {
  const escaped = text.replace(/\\/g, '\\\\');
  if (ts.isNoSubstitutionTemplateLiteral(literal)) {
    return escaped.replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  }
  const quote = source[literal.getStart()]!;
  return escaped.split(quote).join(`\\${quote}`);
};

/**
 * Makes a copy of a component file whose templates have a `<list recycle>`,
 * with each one's `@for`s rewritten for LynxListFor (rewriteRecyclingLists).
 * The build compiles the copy in the file's place (list-recycle-copies.ts).
 *
 * The copy sits elsewhere, so what the original names relative to itself
 * points where it did: its relative imports become absolute paths, which
 * TypeScript and rspack both resolve, and its `templateUrl` and `styleUrl`s
 * become paths relative to the copy, which is how Angular reads them. A
 * component whose template is rewritten imports LynxListFor, and for an
 * `@empty` the `lynxListItems` pipe, under names of the build's own.
 *
 * Every edit keeps the lines it replaces, so the copy's diagnostics are the
 * original's lines. Returns no copy when no template has a `<list recycle>`.
 */
export const copyRecyclingComponents = (
  compiler: typeof AngularCompiler,
  { file, source, copyFile, templateCopyOf, readFile }: CopyOptions,
): { copy: ComponentCopy | null; warnings: RecycleWarning[] } => {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const directory = path.dirname(file);
  const fromCopy = (target: string): string => {
    const relative = posix(path.relative(path.dirname(copyFile), target));
    return relative.startsWith('.') ? relative : `./${relative}`;
  };
  const edits: Edit[] = [];
  const warnings: RecycleWarning[] = [];
  const templates: ComponentCopy['templates'] = [];
  let rewritten = false;
  const imported = new Set<string>();
  // Resource URLs that aren't strings, such as a shared constant: Angular
  // reads them relative to the copy, and the copy can't say where they were.
  const unmovable: ts.Node[] = [];

  const warnAt = (
    warningFile: string,
    text: string,
    offset: number,
    message: string,
  ): void => {
    const before = text.slice(0, offset);
    const line = before.split('\n').length;
    const column = offset - before.lastIndexOf('\n');
    warnings.push({ file: warningFile, line, column, message });
  };
  const replaceLiteral = (
    literal: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral,
    text: string,
  ): void => {
    edits.push({
      start: literal.getStart() + 1,
      end: literal.end - 1,
      text: escapeFor(literal, source, text),
    });
  };
  const refuse = (
    rewrite: RecycleRewrite,
    warningFile: string,
    text: string,
    base: number,
  ): void => {
    for (const { offset, message } of rewrite.refusals) {
      warnAt(warningFile, text, base + offset, message);
    }
  };

  const rewriteComponent = (metadata: ts.ObjectLiteralExpression): void => {
    const properties = new Map<string, ts.PropertyAssignment>();
    for (const property of metadata.properties) {
      if (
        ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      ) {
        properties.set(property.name.text, property);
      }
    }
    // Kept apart until the component is known to take them: a component
    // that isn't standalone keeps its template as it is.
    const templateEdits: Edit[] = [];
    let templateCopy: ComponentCopy['templates'][number] | undefined;
    let usesListFor = false;
    let usesItemsPipe = false;
    const use = (rewrite: RecycleRewrite): void => {
      usesListFor ||= rewrite.usesListFor;
      usesItemsPipe ||= rewrite.usesItemsPipe;
    };

    const inline = properties.get('template')?.initializer;
    if (inline && isStringLike(inline) && mayRecycle(inline.text)) {
      const start = inline.getStart() + 1;
      const raw = source.slice(start, inline.end - 1);
      if (raw === inline.text) {
        const rewrite = rewriteRecyclingLists(compiler, raw, file);
        refuse(rewrite, file, source, start);
        use(rewrite);
        for (const edit of rewrite.edits) {
          templateEdits.push({
            start: start + edit.start,
            end: start + edit.end,
            text: escapeFor(inline, source, edit.text),
          });
        }
      } else {
        warnAt(
          file,
          source,
          start,
          "The build can't rewrite this template's <list recycle>, as it has escape sequences (such as \\n or \\`), so its @for builds every item's view. Write the characters themselves, or, for a backtick, move the template to a templateUrl file.",
        );
      }
    }

    const templateUrl = properties.get('templateUrl')?.initializer;
    const templateFile =
      templateUrl && isStringLike(templateUrl)
        ? path.resolve(directory, templateUrl.text)
        : undefined;
    const templateText = templateFile && readFile(templateFile);
    if (templateFile && templateText && mayRecycle(templateText)) {
      const rewrite = rewriteRecyclingLists(
        compiler,
        templateText,
        templateFile,
      );
      refuse(rewrite, templateFile, templateText, 0);
      use(rewrite);
      if (rewrite.edits.length) {
        templateCopy = {
          original: templateFile,
          copy: templateCopyOf(templateFile),
          text: applyEdits(templateText, rewrite.edits),
        };
      }
    }

    const standalone = properties.get('standalone')?.initializer;
    const refused =
      usesListFor && standalone?.kind === ts.SyntaxKind.FalseKeyword;
    if (refused) {
      warnAt(
        file,
        source,
        metadata.getStart(),
        "This component isn't standalone, so the build can't import LynxListFor into it, and its <list recycle>'s @for builds every item's view. Make it standalone.",
      );
      templateCopy = undefined;
    } else {
      edits.push(...templateEdits);
      if (templateCopy) templates.push(templateCopy);
      rewritten ||= templateEdits.length > 0 || templateCopy !== undefined;
    }

    // Whatever each component of the file reads relative to itself, read
    // from the copy, rewritten or not: the copy holds them all.
    if (templateUrl) {
      if (isStringLike(templateUrl)) {
        replaceLiteral(
          templateUrl,
          fromCopy(templateCopy?.copy ?? templateFile!),
        );
      } else {
        unmovable.push(templateUrl);
      }
    }
    for (const name of ['styleUrl', 'styleUrls']) {
      const value = properties.get(name)?.initializer;
      const urls = !value
        ? []
        : ts.isArrayLiteralExpression(value)
          ? value.elements
          : [value];
      for (const url of urls) {
        if (isStringLike(url)) {
          replaceLiteral(url, fromCopy(path.resolve(directory, url.text)));
        } else {
          unmovable.push(url);
        }
      }
    }

    if (!usesListFor || refused) return;
    const names = [LIST_FOR, ...(usesItemsPipe ? [ITEMS_PIPE] : [])];
    for (const name of names) imported.add(name);
    const imports = properties.get('imports')?.initializer;
    if (!imports) {
      edits.push({
        start: metadata.getStart() + 1,
        end: metadata.getStart() + 1,
        text: ` imports: [${names.join(', ')}],`,
      });
    } else if (ts.isArrayLiteralExpression(imports)) {
      // After the last element, before a trailing comma, which the list's
      // end includes.
      const end =
        imports.elements[imports.elements.length - 1]?.end ??
        imports.elements.end;
      edits.push({
        start: end,
        end,
        text: `${imports.elements.length ? ', ' : ''}${names.join(', ')}`,
      });
    } else {
      // An array the component names, such as a shared constant.
      edits.push(
        { start: imports.getStart(), end: imports.getStart(), text: '[...' },
        {
          start: imports.end,
          end: imports.end,
          text: `, ${names.join(', ')}]`,
        },
      );
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isDecorator(node) && isComponentDecorator(node)) {
      const metadata = (node.expression as ts.CallExpression).arguments[0];
      if (metadata && ts.isObjectLiteralExpression(metadata)) {
        rewriteComponent(metadata);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!rewritten) return { copy: null, warnings };
  if (unmovable.length) {
    for (const url of unmovable) {
      warnAt(
        file,
        source,
        url.getStart(),
        "The build compiles this file from a copy, and can't point this URL at its file from there, as it isn't a string, so the file's <list recycle>s build every item's view, as @for does. Write the URL as a string.",
      );
    }
    return { copy: null, warnings };
  }

  // What the file imports relative to itself, wherever the copy is.
  const specifiers = new Map<string, string>();
  const absolute = (literal: ts.Node | undefined): void => {
    if (!literal || !ts.isStringLiteral(literal) || !isRelative(literal.text)) {
      return;
    }
    const target = posix(path.resolve(directory, literal.text));
    specifiers.set(target, literal.text);
    replaceLiteral(literal, target);
  };
  const visitSpecifiers = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      absolute(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      absolute(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      absolute(node.arguments[0]);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      absolute(node.argument.literal);
    }
    ts.forEachChild(node, visitSpecifiers);
  };
  visitSpecifiers(sourceFile);
  for (const reference of sourceFile.referencedFiles) {
    if (isRelative(reference.fileName)) {
      edits.push({
        start: reference.pos,
        end: reference.end,
        text: posix(path.resolve(directory, reference.fileName)),
      });
    }
  }

  // After the last line, where it moves no line or column of the original's
  // (an import binds the whole module wherever it is), and leaves any
  // `/// <reference>` at the top, the only place one counts.
  if (imported.size) {
    edits.push({
      start: source.length,
      end: source.length,
      text: `${source.endsWith('\n') ? '' : '\n'}import { ${[...imported]
        .map((name) =>
          name === LIST_FOR
            ? `LynxListFor as ${LIST_FOR}`
            : `ɵLynxListItemsPipe as ${ITEMS_PIPE}`,
        )
        .join(', ')} } from '@blotch/angular-lynx';\n`,
    });
  }
  return {
    copy: { source: applyEdits(source, edits), templates, specifiers },
    warnings,
  };
};
