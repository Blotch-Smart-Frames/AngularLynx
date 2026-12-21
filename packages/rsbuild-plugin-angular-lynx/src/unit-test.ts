/**
 * `ng test`'s background realm (issue #1276): what the unit-test builder in
 * @blotch/angular-lynx-build adds to Angular's test build. Not part of the
 * plugin's API.
 *
 * Angular's unit-test build compiles the specs, and the app's files they
 * import, into bundles that run on one realm, the testing library's emulated
 * main thread. So a module the background thread loads ran there too: one
 * whose top-level code needs a main-thread-only global loaded in a spec, and
 * its background functions ran, while on a device the background thread
 * can't load it. The testing library's background realm runs those modules
 * with only the background thread's globals instead, from a script built here:
 *
 * - {@link createBackgroundRealmBuild}'s script loads the modules the app's
 *   background thread loads (see background-entry.ts), and the runtime, as
 *   the app's build does, with each module-level call tagged with its ID
 *   (cross-thread-transform.ts);
 * - its esbuild plugin, which runs in Angular's test build, gives the same
 *   calls in the specs' bundles the same IDs, so a spec's handle reaches the
 *   realm's copy of the function, and rebuilds the script after each build.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import {
  findLibraryBackgroundModules,
  renderBackgroundEntry,
} from './background-entry.js';
import {
  definesCrossThreadValues,
  keyForFile,
  transformCrossThread,
  transformCrossThreadBundle,
} from './cross-thread-transform.js';
import { type SourceMapPayload, trackSourceMap } from './source-map-edits.js';

/**
 * The check the plugin's setup makes, which `ng test` makes too: Angular's
 * test build doesn't run the plugin, but compiles the specs with its
 * transforms (see release-check.ts).
 */
export { assertSameRelease, RUNTIME_PACKAGE } from './release-check.js';

/**
 * The plugin's polyfills.js, next to this module in src and in dist. Not a
 * `new URL()`, which rslib would copy to an asset: the source, whose import
 * of vacated-slots.js has nothing beside it there. dist's is bundled.
 */
const POLYFILLS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'polyfills.js',
);

/**
 * The environment variable that names the realm's manifest for the testing
 * library (its background-realm.ts reads the same name).
 */
export const BACKGROUND_REALM_VARIABLE = 'ANGULAR_LYNX_BACKGROUND_REALM';

/** What the testing library reads: see its background-realm.ts. */
export type BackgroundRealmManifest = {
  readonly script?: string;
  readonly keys: readonly string[];
  readonly hooks?: string;
};

/** An esbuild message, as much of one as this reads or writes. */
type Message = {
  text: string;
  location?: { file: string; line: number; column: number } | null;
};

/**
 * An esbuild output file of a build that doesn't write them. Its `text`
 * follows its `contents`.
 */
type OutputFile = {
  readonly path: string;
  contents: Uint8Array;
  readonly text: string;
};

/**
 * The part of esbuild this uses. It's the project's, the one Angular's build
 * runs, rather than one of this package's own.
 */
export type Esbuild = {
  build(options: {
    entryPoints: string[];
    outfile: string;
    bundle: true;
    write: true;
    format: 'esm';
    banner: { js: string };
    footer: { js: string };
    supported: Record<string, boolean>;
    platform: 'browser';
    target: string;
    sourcemap: boolean;
    absWorkingDir: string;
    loader: Record<string, 'empty'>;
    logLevel: 'silent';
    define: Record<string, string>;
    plugins: EsbuildPlugin[];
  }): Promise<{ errors: Message[]; warnings: Message[] }>;
};

/** How a module is imported, as esbuild's plugins are told. */
type EsbuildImportKind =
  | 'entry-point'
  | 'import-statement'
  | 'require-call'
  | 'dynamic-import'
  | 'require-resolve'
  | 'import-rule'
  | 'composes-from'
  | 'url-token';

/** An esbuild plugin, as much of the API as this uses. */
export type EsbuildPlugin = {
  name: string;
  setup(build: {
    onResolve(
      options: { filter: RegExp },
      callback: (args: {
        path: string;
        importer: string;
        resolveDir: string;
        kind: EsbuildImportKind;
        pluginData: unknown;
      }) => Promise<
        | { path: string; sideEffects: boolean }
        | { errors: Message[] }
        | undefined
      >,
    ): void;
    resolve(
      request: string,
      options: {
        importer: string;
        resolveDir: string;
        kind: EsbuildImportKind;
        pluginData: unknown;
      },
    ): Promise<{ path: string; errors: Message[] }>;
    onLoad(
      options: { filter: RegExp },
      callback: (args: {
        path: string;
      }) => { contents: string; loader: 'ts' | 'js' } | undefined,
    ): void;
    onEnd(
      callback: (result: {
        outputFiles?: OutputFile[];
        warnings: Message[];
      }) => Promise<void>,
    ): void;
  }): void;
};

export type BackgroundRealmBuild = {
  /** The manifest's path, for {@link BACKGROUND_REALM_VARIABLE}. */
  readonly manifest: string;
  /** For Angular's unit-test build (its `codePlugins`). */
  readonly plugin: EsbuildPlugin;
};

/**
 * Files Angular's build loads from TypeScript that the realm has nothing to do
 * with: stylesheets, and the assets an app imports (see ASSET_LOADERS in the
 * builders). An import of one gets an empty module.
 */
const EMPTY_FILES = [
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.bmp',
  '.ico',
  '.svg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp4',
  '.webm',
  '.mov',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.aac',
];

/**
 * Node module hooks (`module.register()`) that load each module in `copies`,
 * by its URL, from its copy, in the format Node finds for the module. Node
 * runs them in a thread of their own, so the copies are in the module.
 */
const renderPackageHooks = (copies: Record<string, string>): string =>
  `import { readFile } from 'node:fs/promises';

const copies = new Map(Object.entries(${JSON.stringify(copies)}));

export const load = async (url, context, nextLoad) => {
  const loaded = await nextLoad(url, context);
  const copy = copies.get(url);
  return copy === undefined
    ? loaded
    : { ...loaded, source: await readFile(copy, 'utf8') };
};
`;

/**
 * Marks the realm build's own resolution of a polyfill, which its plugin
 * passes on to esbuild's.
 */
const RESOLVING_POLYFILL = Symbol('resolving a polyfill');

/**
 * The realm's script and manifest, and the esbuild plugin that tags the
 * specs' bundles and builds them after each build.
 *
 * @param options.esbuild - The project's esbuild.
 * @param options.projectRoot - The app's directory, the root the cross-thread
 *   IDs are relative to.
 * @param options.sourceRoot - Where the app's files are.
 * @param options.outputPath - Where to write the script and the manifest.
 * @param options.fileReplacements - The build target's `fileReplacements`,
 *   by absolute path, which Angular's test build applies to the specs.
 * @param options.polyfills - The app's polyfills, as the background script
 *   loads them after the plugin's own: package names, or files by absolute
 *   path.
 * @param options.appEntries - The app's own entry files by absolute path,
 *   such as the `src/main.ts` angular.json's `browser` names. The script
 *   marks one that defines a background function as the app's entry, as the
 *   app's build marks it (see background-entry.ts), so the runtime waits for
 *   it only until it bootstraps (issue #1521). Unmarked, a `main.ts` that
 *   awaits `bootstrapApplication()`, whose promise never settles on the
 *   background thread, never finished loading, and every call in the realm
 *   waited for it for good; and a call to a function it defines below its
 *   bootstrap waited with no time limit, where the app's fails after 10
 *   seconds and says why.
 * @param options.define - The constants the app's build defines
 *   (lynx.config.ts's `source.define`), as esbuild takes them: the specs'
 *   build defines them too, so a background function reads what the specs
 *   and the app read.
 */
export const createBackgroundRealmBuild = ({
  esbuild,
  projectRoot,
  sourceRoot,
  outputPath,
  fileReplacements = [],
  polyfills = [],
  appEntries = [],
  define = {},
}: {
  esbuild: Esbuild;
  projectRoot: string;
  sourceRoot: string;
  fileReplacements?: readonly { replace: string; with: string }[];
  polyfills?: readonly string[];
  appEntries?: readonly string[];
  define?: Readonly<Record<string, string>>;
  outputPath: string;
}): BackgroundRealmBuild => {
  const root = fs.realpathSync(projectRoot);
  const manifest = path.join(outputPath, 'manifest.json');
  const entry = path.join(outputPath, 'entry.js');
  const script = path.join(outputPath, 'background.js');
  // Packages don't change while a test run watches.
  let libraryModules: string[] | undefined;
  // The realm loads a replaced file's replacement in its place, as the specs'
  // build does (an `environment.ts` replaced for development), so a
  // background function reads the values the specs read.
  const replacements = new Map(
    fileReplacements.map((each) => [realPath(each.replace), each.with]),
  );
  const read = (file: string) =>
    fs.readFileSync(replacements.get(file) ?? file, 'utf8');
  // A replacement is compiled only in the replaced file's place, so it isn't
  // a module of its own: loading it as one too would run its code twice.
  const replacing = new Set(
    fileReplacements.map((each) => realPath(each.with)),
  );

  /**
   * Writes each package module, tagged as the script's copy is, and the Node
   * module hooks that load it in the module's place, which the testing
   * library registers before the specs import any (issue #1296). Angular's
   * test build leaves packages for Vitest to import from node_modules,
   * unbundled, so the specs' bundles never hold their calls to tag, and those
   * would otherwise take fallback IDs the realm doesn't answer.
   *
   * @returns The hooks' path.
   */
  const writePackageHooks = (files: readonly string[]): string => {
    const copies = path.join(outputPath, 'packages');
    fs.mkdirSync(copies, { recursive: true });
    const byUrl = Object.fromEntries(
      files.map((file) => {
        const copy = path.join(
          copies,
          `${keyForFile(file, root)}${path.extname(file)}`,
        );
        fs.writeFileSync(
          copy,
          transformCrossThread(read(file), file, { root }),
        );
        // As Node imports the module: by its real path.
        return [pathToFileURL(realPath(file)).href, copy];
      }),
    );
    const hooks = path.join(outputPath, 'package-hooks.mjs');
    fs.writeFileSync(hooks, renderPackageHooks(byUrl));
    return hooks;
  };

  /**
   * Builds the script from the files as they are, and writes the manifest.
   */
  const buildRealm = async (): Promise<Message[]> => {
    // An earlier build's manifest names that build's script: without one,
    // the specs run background functions alongside them, as when this fails.
    fs.rmSync(manifest, { force: true });
    libraryModules ??= findLibraryBackgroundModules(root);
    const modules = [
      ...libraryModules,
      ...findAppBackgroundModules(sourceRoot, read).filter(
        (file) => !replacing.has(file),
      ),
    ];
    const tagged = new Set(modules);
    // By real path: a link in the path, to a folder above the entry or to the
    // file itself, can make the path angular.json names other than the one
    // the modules are listed by. Resolved on each build, as a watched test run
    // may see a link point elsewhere. The entry marks modules by the path it
    // lists them by.
    const entries = new Set(appEntries.map(realPath));
    const marked = new Set(
      modules.filter((file) => entries.has(realPath(file))),
    );
    fs.mkdirSync(outputPath, { recursive: true });
    fs.writeFileSync(
      entry,
      // The plugin's polyfills first, as every script of the app's build
      // starts with them (its `source.preEntry`): the background thread's
      // AbortController, queueMicrotask, and `window` and `document`
      // stand-ins are theirs.
      `import ${JSON.stringify(POLYFILLS)};\n` +
        // Then the app's, which the app's build puts in every script after
        // the plugin's: a background function can rely on what they install
        // (`$localize`, say), and one that throws stops the script on a
        // device, as it does here.
        polyfills
          .map((polyfill) => `import ${JSON.stringify(polyfill)};\n`)
          .join('') +
        // Packages' components are compiled partially, and finish compiling
        // as they load, which takes the JIT compiler. The app's build links
        // them ahead of time; here the compiler does it.
        (resolvable('@angular/compiler', root)
          ? "import '@angular/compiler';\n"
          : '') +
        renderBackgroundEntry({ modules, root, appEntries: marked }),
    );
    const result = await esbuild
      .build({
        entryPoints: [entry],
        outfile: script,
        bundle: true,
        write: true,
        // One script, which the testing library runs in a `vm` context. It's
        // wrapped in a function, as esbuild's `iife` format wraps one, so its
        // top-level declarations don't land on the realm's globals. That
        // format refuses top-level await, though, which a `main.ts` that
        // defines a background function and awaits its bootstrap has: the
        // realm didn't build for it at all. As `esm`, a module that awaits at
        // top level gets an async initializer the entry's `import()` waits
        // for, as rspack's async modules do in the app's build. The script
        // imports and exports nothing, but a module it imports up front can
        // still await at top level, which the wrapper can't hold: see
        // scriptSyntaxErrors (issue #1521).
        format: 'esm',
        banner: { js: '(() => {' },
        footer: { js: '})();' },
        // A classic script has no `import.meta`: each module gets an empty
        // object of its own in its place, as `iife` gives it.
        supported: { 'import-meta': false },
        platform: 'browser',
        target: 'es2022',
        sourcemap: true,
        absWorkingDir: root,
        loader: Object.fromEntries(
          EMPTY_FILES.map((extension) => [extension, 'empty' as const]),
        ),
        logLevel: 'silent',
        define: { ...define },
        plugins: [
          {
            name: 'angular-lynx-cross-thread',
            setup: (build) => {
              // The app's build loads each entry import whatever its package
              // says, but esbuild drops a bare import of a module marked
              // without side effects: a polyfill so marked would never run.
              build.onResolve(
                { filter: /.*/ },
                async ({
                  path: request,
                  importer,
                  resolveDir,
                  kind,
                  pluginData,
                }) => {
                  if (
                    !polyfills.includes(request) ||
                    pluginData === RESOLVING_POLYFILL ||
                    // esbuild names the entry by its real path, which a
                    // symlink in the project's path makes another.
                    realPath(importer) !== realPath(entry)
                  ) {
                    return undefined;
                  }
                  const resolved = await build.resolve(request, {
                    importer,
                    resolveDir,
                    kind,
                    pluginData: RESOLVING_POLYFILL,
                  });
                  return resolved.errors.length > 0
                    ? { errors: resolved.errors }
                    : { path: resolved.path, sideEffects: true };
                },
              );
              build.onLoad({ filter: /\.[cm]?[jt]s$/ }, ({ path: file }) => {
                if (!tagged.has(file) && !replacements.has(file)) {
                  return undefined;
                }
                const contents = read(file);
                return {
                  contents: tagged.has(file)
                    ? transformCrossThread(contents, file, { root })
                    : contents,
                  loader: /\.[cm]?ts$/.test(file) ? 'ts' : 'js',
                };
              });
            },
          },
        ],
      })
      .catch((error: { errors?: Message[] }) => ({
        errors: error.errors ?? [{ text: String(error) }],
        warnings: [],
      }));
    const errors =
      result.errors.length > 0 ? result.errors : scriptSyntaxErrors(script);
    const written: BackgroundRealmManifest =
      errors.length > 0
        ? { keys: [] }
        : {
            script,
            keys: modules.map((file) => keyForFile(file, root)),
            ...(libraryModules.length > 0 && {
              hooks: writePackageHooks(libraryModules),
            }),
          };
    fs.writeFileSync(manifest, JSON.stringify(written));
    return errors;
  };

  return {
    manifest,
    plugin: {
      name: 'angular-lynx-background-realm',
      setup: (build) => {
        build.onEnd(async (result) => {
          if (result.outputFiles) {
            tagSpecBundles(result.outputFiles, root);
          }
          // Anything else that fails, such as writing the entry, is a warning
          // too: a rejection here would fail Angular's build, and every spec
          // with it, rather than leave them without the realm.
          const errors = await buildRealm().catch((error: unknown) => [
            { text: String(error) } as Message,
          ]);
          // Vitest's workers start after the build, and read the manifest's
          // path from here (the builder sets it before the first build). A
          // build that failed names none, so they never load an earlier
          // build's script, even one whose manifest couldn't be deleted.
          if (errors.length > 0) {
            delete process.env[BACKGROUND_REALM_VARIABLE];
          } else {
            process.env[BACKGROUND_REALM_VARIABLE] = manifest;
          }
          for (const error of errors) {
            result.warnings.push({
              text:
                "The background thread's modules didn't build for ng test, " +
                'so their background functions run alongside the specs: ' +
                error.text,
              location: error.location ?? null,
            });
          }
        });
      },
    },
  };
};

/**
 * Why the script doesn't parse as the classic script the testing library runs,
 * if it doesn't. esbuild builds a module the script imports up front, such as
 * a polyfill, that awaits at top level without an error, as its `esm` format
 * allows, but the `await` lands in the script's wrapper function, where it's
 * a syntax error. Reported as a build error, the specs run without the realm,
 * as when `iife` refused it, rather than with a script that can't start, which
 * would fail every call to the realm's functions.
 */
const scriptSyntaxErrors = (script: string): Message[] => {
  try {
    new vm.Script(fs.readFileSync(script, 'utf8'), { filename: script });
    return [];
  } catch (error) {
    return [
      {
        text:
          'its script, which runs as a classic script, ' +
          `doesn't parse (${String(error)}). A module it imports as it ` +
          'starts, such as a polyfill, may await at top level, which only ' +
          'the modules that define background functions can',
      },
    ];
  }
};

/**
 * Tags the module-level cross-thread calls in the bundles, and moves their
 * source maps to match. esbuild's output files take new contents in place,
 * before Angular's build reads them. Each keeps the hash esbuild gave it,
 * which a watch build compares to find the files that changed: the tags
 * change exactly when the file does.
 */
const tagSpecBundles = (files: readonly OutputFile[], root: string): void => {
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const file of files) {
    if (!/\.[cm]?js$/.test(file.path)) continue;
    // Without its map, a bundle's calls can't be traced to their files.
    const mapFile = byPath.get(`${file.path}.map`);
    if (!mapFile) continue;
    const map = JSON.parse(mapFile.text) as SourceMapPayload;
    const tagged = trackSourceMap(file.text, map, (code) =>
      transformCrossThreadBundle(code, file.path, { root, map }),
    );
    if (tagged.code === file.text) continue;
    file.contents = Buffer.from(tagged.code);
    // trackSourceMap gives back a map whenever it's given one.
    mapFile.contents = Buffer.from(
      JSON.stringify(tagged.map as SourceMapPayload),
    );
  }
};

/**
 * The app's files that define a cross-thread value at module level, as the
 * app's build finds them in its compiled output: every TypeScript file under
 * `sourceRoot` but the specs and declarations, by real path.
 *
 * A file that is itself a link, such as `src/main.ts -> ../shared/main.ts`,
 * is listed by the path it points to (issue #1585). esbuild hands the realm's
 * `onLoad` that path, the specs' source maps name it, and rspack resolves it
 * in the app's build, so the IDs the app's calls carry are keyed by it: listed
 * by the link's path, the realm loaded the file untagged and the manifest
 * named a key no call has, so the specs ran its functions alongside them.
 * Two links to one file are one module, as they are to esbuild.
 *
 * @param read - Reads a file as the build sees it, replaced or not.
 */
export const findAppBackgroundModules = (
  sourceRoot: string,
  read: (file: string) => string,
): string[] => {
  if (!fs.existsSync(sourceRoot)) return [];
  const root = fs.realpathSync(sourceRoot);
  const files = fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(
      (file) =>
        /\.[cm]?ts$/.test(file) &&
        !/\.d\.[cm]?ts$|\.(spec|test)\.[cm]?ts$/.test(file) &&
        !file.split(path.sep).includes('node_modules'),
    )
    .map((file) => realPath(path.join(root, file)));
  return [...new Set(files)]
    .filter((file) => definesCrossThreadValues(read(file), file))
    .sort();
};

/**
 * The real path of `file`, or `file` itself when it isn't there.
 */
const realPath = (file: string): string => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * Whether `name` resolves from `root`.
 */
const resolvable = (name: string, root: string): boolean => {
  try {
    createRequire(path.join(root, 'package.json')).resolve(name);
    return true;
  } catch {
    return false;
  }
};
