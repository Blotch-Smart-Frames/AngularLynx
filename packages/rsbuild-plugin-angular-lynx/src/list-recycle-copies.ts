import fs from 'node:fs';
import path from 'node:path';
import type * as AngularCompiler from '@angular/compiler';
import * as ts from 'typescript';
import type {
  AngularDiagnosticLocation,
  AngularDiagnosticMessage,
  AngularDiagnostics,
} from './angular-diagnostics.js';
import {
  copyRecyclingComponents,
  mayRecycleIn,
} from './list-recycle-component.js';
import type { LynxDiagnostic } from './lynx-diagnostics.js';
import {
  applyEdits,
  type Edit,
  type SourceMapPayload,
} from './source-map-edits.js';

/** What the build keeps of one file's copy. */
type Copy = {
  file: string;
  /** Its rewritten external templates' copies, by original. */
  templates: Map<string, string>;
  /** Its absolute module specifiers, and the relative ones they stand for. */
  specifiers: Map<string, string>;
};

const readFile = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
};

/**
 * Writes a file unless it already holds the text, and says whether it wrote.
 */
const writeFile = (file: string, text: string): boolean => {
  if (readFile(file) === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
};

/**
 * Whether a file could be a component with a `<list recycle>`: the
 * project's own TypeScript. A library's components come compiled.
 */
const isComponentSource = (file: string): boolean =>
  /\.[cm]?tsx?$/.test(file) &&
  !/\.d\.[cm]?tsx?$/.test(file) &&
  !/[/\\]node_modules[/\\]/.test(file);

/**
 * Whether `file` is `folder` or in it.
 */
const isIn = (folder: string, file: string): boolean => {
  const relative = path.relative(folder, file);
  return relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
};

/**
 * A tsconfig's `rootDir`, as an absolute path, or undefined without one.
 */
const rootDirOf = (tsconfig: string): string | undefined =>
  ts.parseJsonConfigFileContent(
    ts.readConfigFile(tsconfig, ts.sys.readFile).config,
    ts.sys,
    path.dirname(tsconfig),
  ).options.rootDir;

/**
 * Where a file's copy goes in `cacheDir`: where the file is under `basePath`,
 * with each name escaped as a URL escapes it, so that no two files share a
 * copy: `%` as `%25`, each `..` of a file outside it as `%2E%2E`, the colon
 * of another drive's letter as `%3A`, and each of the two `\` that start a
 * UNC path (`\\server\share`), which split as empty names, as `%5C`. With
 * `paths`, the path functions of a platform, for a test of Windows paths.
 */
export const copyPathIn = (
  cacheDir: string,
  basePath: string,
  file: string,
  paths: typeof path = path,
): string =>
  paths.join(
    cacheDir,
    ...paths
      .relative(basePath, file)
      .split(paths.sep)
      .map((part) =>
        part
          .replaceAll('%', '%25')
          .replace(/^\.\.$/, '%2E%2E')
          .replaceAll(':', '%3A')
          .replace(/^$/, '%5C'),
      ),
  );

/**
 * A path as a source map names it: with forward slashes.
 */
const posix = (file: string): string => file.split(path.sep).join('/');

/**
 * A string literal in emitted code, in either quote.
 */
const quoted = (text: string): RegExp =>
  new RegExp(`(['"])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1`, 'g');

/**
 * The copies the build compiles in place of the components that have a
 * `<list recycle>`, with each one's `@for`s rewritten for LynxListFor
 * (copyRecyclingComponents), and what maps them back to their originals.
 *
 * Angular's compiler runs in a worker that reads the files from disk, and
 * its one way to compile other text for a file is `fileReplacements`, which
 * resolves each import of the file to another file. So a copy is a file of
 * its own, under `cacheDir`, and the build passes `fileReplacements()` to
 * the compile. Everything Angular says of a copy is then put back on its
 * original: its compiled code (restoreEmitted, under the original's name,
 * with its imports as they were written), its diagnostics
 * (restoreDiagnostics, which every edit's kept lines leave pointing at the
 * original's), and the files it read (originalOf).
 *
 * A tsconfig that includes the original (as `ng new`'s does) still compiles
 * it, beside the copy that the imports reach. Its code isn't used (hasCopy),
 * and its diagnostics are the ones an editor shows for the file, which the
 * copy's would repeat.
 */
export const createRecyclingListCopies = ({
  basePath,
  cacheDir,
  loadCompiler,
}: {
  /** The workspace's root: a copy sits where its original does under it. */
  basePath: string;
  /**
   * Where copies go. Not under node_modules: TypeScript takes a file there
   * as a library's, and doesn't emit it.
   */
  cacheDir: string;
  loadCompiler: () => Promise<typeof AngularCompiler>;
}) => {
  const copies = new Map<string, Copy>();
  /** Each copy's original: a component's, or an external template's. */
  const originals = new Map<string, string>();
  const warnings = new Map<string, LynxDiagnostic[]>();
  const seen = new Set<string>();
  /** Whether the last update threw. */
  let failed = false;

  const copyPathOf = (file: string): string =>
    copyPathIn(cacheDir, basePath, file);

  /**
   * Drops an external template's copy once no copy reads it: components in
   * different files can share a template, and so its copy.
   */
  const release = (templateCopy: string): void => {
    for (const copy of copies.values()) {
      if ([...copy.templates.values()].includes(templateCopy)) return;
    }
    originals.delete(templateCopy);
    fs.rmSync(templateCopy, { force: true });
  };

  /**
   * Drops a file's copy, from disk too, so none is left to go stale.
   */
  const forget = (file: string): boolean => {
    const copy = copies.get(file);
    if (!copy) return false;
    copies.delete(file);
    originals.delete(copy.file);
    fs.rmSync(copy.file, { force: true });
    for (const templateCopy of copy.templates.values()) release(templateCopy);
    return true;
  };

  return {
    /**
     * Makes, updates or drops the copies of `files`, as their text is now.
     * `changed` lists the copies whose text changed, which a compile that
     * has read them must be told of; `replacementsChanged` says whether
     * fileReplacements() did, which a compile only takes when it starts
     * afresh.
     */
    async update(
      files: Iterable<string>,
    ): Promise<{ replacementsChanged: boolean; changed: string[] }> {
      // After an update that threw, the compile may have missed copies it
      // changed, its earlier files' as well as the one that failed: the next
      // starts the compile afresh, which reads every copy again.
      let replacementsChanged = failed;
      failed = false;
      const changed: string[] = [];
      try {
        for (const raw of files) {
          const file = path.normalize(raw);
          if (!isComponentSource(file) || originals.has(file)) continue;
          seen.add(file);
          const source = readFile(file);
          if (source === undefined || !mayRecycleIn(file, source, readFile)) {
            warnings.delete(file);
            replacementsChanged = forget(file) || replacementsChanged;
            continue;
          }
          const copyFile = copyPathOf(file);
          const { copy, warnings: found } = copyRecyclingComponents(
            await loadCompiler(),
            {
              file,
              source,
              copyFile,
              templateCopyOf: copyPathOf,
              readFile,
            },
          );
          warnings.set(
            file,
            found.map((warning) => ({
              // The component, even for a templateUrl: the report keeps the
              // diagnostics of the files the bundle contains.
              file,
              message: `${path.relative(process.cwd(), warning.file)}:${warning.line}:${warning.column}: ${warning.message}`,
              category: 'list',
            })),
          );
          if (!copy) {
            replacementsChanged = forget(file) || replacementsChanged;
            continue;
          }
          // Written before they're recorded, so a failed write leaves the
          // record as the compile last had it.
          for (const template of copy.templates) {
            if (writeFile(template.copy, template.text)) {
              changed.push(template.copy);
            }
          }
          if (writeFile(copyFile, copy.source)) changed.push(copyFile);
          const previous = copies.get(file);
          if (!previous) replacementsChanged = true;
          const templates = new Map(
            copy.templates.map((template) => [
              template.original,
              template.copy,
            ]),
          );
          copies.set(file, {
            file: copyFile,
            templates,
            specifiers: copy.specifiers,
          });
          originals.set(copyFile, file);
          for (const template of copy.templates) {
            originals.set(template.copy, template.original);
          }
          // A template the copy no longer rewrites, which it reads as it is.
          for (const [original, templateCopy] of previous?.templates ?? []) {
            if (!templates.has(original)) release(templateCopy);
          }
        }
      } catch (error) {
        failed = true;
        // The files the compile found are read once (hasSeen): every one is
        // read again, the one that failed among them.
        seen.clear();
        throw error;
      }
      return { replacementsChanged, changed };
    },

    /**
     * The tsconfig the compile takes: the app's, or with copies outside its
     * `rootDir`, one that extends it with a `rootDir` that holds them too.
     * TypeScript wants every file it compiles in `rootDir`, and stops on a
     * copy outside it. The folder only says where TypeScript would write
     * what it emits, and the build takes that in memory.
     */
    tsconfig(tsconfig: string): string {
      const rootDir = copies.size ? rootDirOf(tsconfig) : undefined;
      if (!rootDir || isIn(rootDir, cacheDir)) return tsconfig;
      let root = rootDir;
      while (!isIn(root, cacheDir) && path.dirname(root) !== root) {
        root = path.dirname(root);
      }
      // Where the app's would be in the cache: a build configuration can name
      // a tsconfig of its own, and its build can run beside this one.
      const extending = copyPathOf(tsconfig);
      writeFile(
        extending,
        `${JSON.stringify({ extends: tsconfig, compilerOptions: { rootDir: root } }, null, 2)}\n`,
      );
      return extending;
    },

    /** Whether update() has read the file. */
    hasSeen: (file: string): boolean => seen.has(path.normalize(file)),

    /**
     * The `fileReplacements` the compile takes: each copy in its original's
     * place, and angular.json's own. Those win over a copy of the file they
     * replace, and take the copy of the file they put in its place: rspack
     * resolves the file to theirs, and its copy's code is served as that
     * file's.
     */
    fileReplacements: (
      configured: Readonly<Record<string, string>> = {},
    ): Record<string, string> => {
      const own = Object.fromEntries(
        [...copies].map(([file, copy]) => [file, copy.file]),
      );
      return {
        ...own,
        ...Object.fromEntries(
          Object.entries(configured).map(([replace, by]) => [
            replace,
            own[path.normalize(by)] ?? by,
          ]),
        ),
      };
    },

    /** Whether the file has a copy, which the build compiles in its place. */
    hasCopy: (file: string): boolean => copies.has(path.normalize(file)),

    /** A copy's original, or undefined for a file that isn't a copy. */
    originalOf: (file: string): string | undefined =>
      originals.get(path.normalize(file)),

    /** Why each `<list recycle>` the copies left alone stays as it is. */
    warnings: (): LynxDiagnostic[] => [...warnings.values()].flat(),

    /**
     * A copy's compiled code, as its original's: its imports as the original
     * wrote them, which rspack resolves from the original's place.
     */
    restoreEmitted(code: string, copyFile: string): string {
      const copy = copies.get(originals.get(path.normalize(copyFile)) ?? '');
      if (!copy) return code;
      const edits: Edit[] = [];
      for (const [absolute, relative] of copy.specifiers) {
        for (const match of code.matchAll(quoted(absolute))) {
          edits.push({
            start: match.index + 1,
            end: match.index + match[0].length - 1,
            text: relative,
          });
        }
      }
      return applyEdits(code, edits);
    },

    /**
     * A copy's source map, as its original's. Angular names the copy relative
     * to the module it emitted, which the build passes on as the original's,
     * so each source is named again relative to the original's folder: the
     * copy as the original, with the original's text.
     */
    restoreSourceMap(
      map: SourceMapPayload | undefined,
      copyFile: string,
    ): SourceMapPayload | undefined {
      const copy = path.normalize(copyFile);
      const original = originals.get(copy);
      if (!map || !original) return map;
      const { sourceRoot, ...rest } = map;
      const sources = map.sources?.map((source) =>
        path.resolve(path.dirname(copy), sourceRoot ?? '', source),
      );
      return {
        ...rest,
        sources: sources?.map((source) =>
          posix(
            path.relative(
              path.dirname(original),
              source === copy ? original : source,
            ),
          ),
        ),
        sourcesContent: map.sourcesContent?.map((content, index) =>
          sources?.[index] === copy ? (readFile(original) ?? content) : content,
        ),
      };
    },

    /**
     * Angular's diagnostics with each copy's put on its original: the file,
     * and the line's text, as the original has it. A copy's diagnostic the
     * original also gives, on the same line, is left out.
     */
    restoreDiagnostics(diagnostics: {
      errors?: readonly AngularDiagnosticMessage[];
      warnings?: readonly AngularDiagnosticMessage[];
    }): AngularDiagnostics {
      const restoreLocation = (
        location: AngularDiagnosticLocation | null | undefined,
      ): AngularDiagnosticLocation | null | undefined => {
        const original =
          location?.file && originals.get(path.normalize(location.file));
        if (!location || !original) return location;
        const lineText =
          location.line === undefined
            ? location.lineText
            : (readFile(original)?.split('\n')[location.line - 1]?.trimEnd() ??
              location.lineText);
        return { ...location, file: original, lineText };
      };
      const restore = (
        messages: readonly AngularDiagnosticMessage[],
      ): AngularDiagnosticMessage[] => {
        const key = (message: AngularDiagnosticMessage): string =>
          `${message.location?.file && path.normalize(message.location.file)}:${message.location?.line}:${message.text}`;
        const fromOriginals = new Set(
          messages
            .filter(
              ({ location }) =>
                !location?.file ||
                !originals.has(path.normalize(location.file)),
            )
            .map(key),
        );
        return messages.flatMap((message) => {
          const location = restoreLocation(message.location);
          if (location === message.location) return [message];
          const restored = {
            ...message,
            location,
            notes: message.notes?.map((note) => ({
              ...note,
              location: restoreLocation(note.location),
            })),
          };
          return fromOriginals.has(key(restored)) ? [] : [restored];
        });
      };
      return {
        errors: restore(diagnostics.errors ?? []),
        warnings: restore(diagnostics.warnings ?? []),
      };
    },
  };
};

export type RecyclingListCopies = ReturnType<typeof createRecyclingListCopies>;
