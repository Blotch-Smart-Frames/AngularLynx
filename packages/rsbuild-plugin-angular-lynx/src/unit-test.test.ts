import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keyForFile } from './cross-thread-transform.js';
import {
  type BackgroundRealmManifest,
  type Esbuild,
  type EsbuildPlugin,
  BACKGROUND_REALM_VARIABLE,
  createBackgroundRealmBuild,
  findAppBackgroundModules,
} from './unit-test.js';

/**
 * Stands in for @blotch/angular-lynx, which is built after this package's
 * tests run, keeping the runtime's contract with the generated entry, as
 * background-entry-build.test.ts does.
 */
const RUNTIME = `export const ɵstartBackgroundThread = () => {
  globalThis.events.push('started');
};
export const backgroundFn = (fn, id) => {
  globalThis.events.push('registered ' + id);
  return { _wkltId: id };
};
export const ɵloadBackgroundModules = (modules) => {
  for (const [key, file, load, appEntry] of modules) {
    if (appEntry) globalThis.events.push('app entry ' + file);
    load().catch((error) => {
      globalThis.events.push('failed ' + file + ': ' + error.name);
    });
  }
};
`;

const FILES: Record<string, string> = {
  'package.json': '{"name":"app","private":true}',
  'node_modules/@blotch/angular-lynx/package.json': JSON.stringify({
    name: '@blotch/angular-lynx',
    type: 'module',
    exports: { '.': { default: './index.js' } },
  }),
  'node_modules/@blotch/angular-lynx/index.js': RUNTIME,
  'src/app/counter.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import './counter.css';

export const increment = backgroundFn((n: number) => n + 1);
export const decrement = backgroundFn((n: number) => n - 1);
`,
  'src/app/counter.css': '.counter { color: red; }',
  'src/app/broken.ts': `import { backgroundFn } from '@blotch/angular-lynx';
import './element';

export const broken = backgroundFn(() => 'broken');
`,
  'src/app/element.ts': `declare const __CreateView: (id: number) => unknown;
__CreateView(0);
`,
  'src/app/plain.ts': 'export const plain = 1;\n',
  'src/app/counter.spec.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const own = backgroundFn(() => 'spec');
`,
  'src/app/types.d.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export declare const typed: ReturnType<typeof backgroundFn>;
`,
  'src/vendor/node_modules/copied.ts': `import { backgroundFn } from '@blotch/angular-lynx';
export const copied = backgroundFn(() => 'copied');
`,
  // A spec, as Angular's test build bundles it with the app's files.
  'src/app/counter.test.ts': `import { increment, decrement } from './counter';
import { backgroundFn } from '@blotch/angular-lynx';

export const own = backgroundFn(() => 'spec');
export const handles = [increment, decrement];
`,
};

describe('createBackgroundRealmBuild', () => {
  let root: string;
  let outputPath: string;
  const file = (name: string) => path.join(root, name);
  const id = (name: string, index: number) =>
    `${keyForFile(file(name), root)}:${index}`;

  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-realm-')),
    );
    outputPath = file('node_modules/.cache/realm');
    for (const [name, contents] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(file(name), contents);
    }
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    delete process.env[BACKGROUND_REALM_VARIABLE];
  });

  /**
   * Builds the spec as Angular's test build does, with the realm's plugin.
   */
  const buildSpec = async (plugin: EsbuildPlugin) =>
    esbuild.build({
      entryPoints: [file('src/app/counter.test.ts')],
      bundle: true,
      write: false,
      format: 'esm',
      sourcemap: 'linked',
      outdir: file('dist'),
      absWorkingDir: root,
      external: ['@blotch/angular-lynx'],
      logLevel: 'silent',
      plugins: [plugin as esbuild.Plugin],
    });

  const readManifest = (manifest: string): BackgroundRealmManifest =>
    JSON.parse(fs.readFileSync(manifest, 'utf8'));

  /**
   * Runs the realm's script with only `events`, as a thread with no DOM.
   */
  const runRealm = async (script: string): Promise<string[]> => {
    const events: string[] = [];
    vm.runInContext(
      fs.readFileSync(script, 'utf8'),
      vm.createContext({ events }),
    );
    // The modules load in microtasks.
    await new Promise((resolve) => setTimeout(resolve));
    return events;
  };

  it("gives the spec's calls the IDs the realm's modules register under", async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    const result = await buildSpec(realm.plugin);

    const spec = result.outputFiles.find((output) =>
      output.path.endsWith('.js'),
    )!;
    expect(spec.text).toContain(
      `backgroundFn((n) => n + 1, ${JSON.stringify(id('src/app/counter.ts', 0))})`,
    );
    expect(spec.text).toContain(
      `backgroundFn((n) => n - 1, ${JSON.stringify(id('src/app/counter.ts', 1))})`,
    );
    // The spec's own: the realm doesn't load it, so its key isn't the realm's.
    expect(spec.text).toContain(
      JSON.stringify(id('src/app/counter.test.ts', 0)),
    );
    // The map moved with the code.
    const map = result.outputFiles.find((output) =>
      output.path.endsWith('.js.map'),
    )!;
    expect(JSON.parse(map.text).mappings).toBeTypeOf('string');

    const manifest = readManifest(realm.manifest);
    expect(manifest.keys).toEqual([
      keyForFile(file('src/app/broken.ts'), root),
      keyForFile(file('src/app/counter.ts'), root),
    ]);
    expect(manifest.keys).not.toContain(
      keyForFile(file('src/app/counter.test.ts'), root),
    );
    const events = await runRealm(manifest.script!);
    expect(events).toEqual([
      'started',
      `registered ${id('src/app/counter.ts', 0)}`,
      `registered ${id('src/app/counter.ts', 1)}`,
      'failed src/app/broken.ts: ReferenceError',
    ]);
  });

  it("defines the app's constants in the script, as the app's build does (issue #1601)", async () => {
    fs.writeFileSync(
      file('src/app/menu.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
declare const __DEV_MENU__: boolean;
globalThis.events.push('menu ' + __DEV_MENU__);
export const open = backgroundFn(() => __DEV_MENU__);
`,
    );
    const build = (define?: Record<string, string>) =>
      createBackgroundRealmBuild({
        esbuild: esbuild as unknown as Esbuild,
        projectRoot: root,
        sourceRoot: file('src'),
        outputPath,
        ...(define && { define }),
      });

    const realm = build({ __DEV_MENU__: 'true' });
    await buildSpec(realm.plugin);
    expect(await runRealm(readManifest(realm.manifest).script!)).toContain(
      'menu true',
    );

    // Without it, the module fails to load, as the specs' code fails.
    const without = build();
    await buildSpec(without.plugin);
    expect(await runRealm(readManifest(without.manifest).script!)).toContain(
      'failed src/app/menu.ts: ReferenceError',
    );
  });

  it("tags a linked file's calls by its real path, as the spec's are, so they register under the IDs the spec calls", async () => {
    // A file of the source root that's a link to one outside it: esbuild,
    // like the app's build, loads it by the real path.
    fs.mkdirSync(file('shared'));
    fs.renameSync(file('src/app/counter.ts'), file('shared/counter.ts'));
    fs.renameSync(file('src/app/counter.css'), file('shared/counter.css'));
    fs.symlinkSync('../../shared/counter.ts', file('src/app/counter.ts'));
    // A second link to the same file is still one module.
    fs.symlinkSync('../../shared/counter.ts', file('src/app/again.ts'));
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    const result = await buildSpec(realm.plugin);

    const spec = result.outputFiles.find((output) =>
      output.path.endsWith('.js'),
    )!;
    expect(spec.text).toContain(
      `backgroundFn((n) => n + 1, ${JSON.stringify(id('shared/counter.ts', 0))})`,
    );
    const manifest = readManifest(realm.manifest);
    expect(manifest.keys).toEqual([
      keyForFile(file('shared/counter.ts'), root),
      keyForFile(file('src/app/broken.ts'), root),
    ]);
    const events = await runRealm(manifest.script!);
    expect(events).toEqual([
      'started',
      `registered ${id('shared/counter.ts', 0)}`,
      `registered ${id('shared/counter.ts', 1)}`,
      'failed src/app/broken.ts: ReferenceError',
    ]);
  });

  it('loads the background modules of the packages the app installs, as the app’s build does', async () => {
    fs.writeFileSync(
      file('package.json'),
      JSON.stringify({ name: 'app', dependencies: { 'ui-lib': '1.0.0' } }),
    );
    const library = {
      'node_modules/ui-lib/package.json': JSON.stringify({
        name: 'ui-lib',
        type: 'module',
        peerDependencies: { '@blotch/angular-lynx': '*' },
      }),
      'node_modules/ui-lib/index.js': `import { backgroundFn } from '@blotch/angular-lynx';
export const ping = backgroundFn(() => 'pong');
`,
    };
    for (const [name, contents] of Object.entries(library)) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(file(name), contents);
    }
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await buildSpec(realm.plugin);

    const manifest = readManifest(realm.manifest);
    expect(manifest.keys).toContain(
      keyForFile(file('node_modules/ui-lib/index.js'), root),
    );
    expect(await runRealm(manifest.script!)).toContain(
      `registered ${id('node_modules/ui-lib/index.js', 0)}`,
    );
    // The specs import the package from node_modules, unbundled: the testing
    // library registers these hooks, which load a copy tagged the same way.
    const hooks = await import(pathToFileURL(manifest.hooks!).href);
    const nextLoad = async (url: string) => ({
      format: 'module',
      source: `untagged ${url}`,
    });
    const moduleUrl = pathToFileURL(file('node_modules/ui-lib/index.js')).href;
    const loaded = await hooks.load(moduleUrl, {}, nextLoad);
    expect(loaded.format).toBe('module');
    expect(loaded.source).toContain(id('node_modules/ui-lib/index.js', 0));
    // Any other module loads as Node loads it.
    expect(await hooks.load('file:///other.js', {}, nextLoad)).toEqual({
      format: 'module',
      source: 'untagged file:///other.js',
    });
  });

  it("marks the app's entry as the app's build does, so a main.ts that awaits its bootstrap doesn't hold every call", async () => {
    fs.writeFileSync(
      file('src/main.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';

export const ready = backgroundFn(() => 'ready');
await Promise.resolve();
`,
    );
    // The builder names it as angular.json does, which a link in the
    // workspace's path, such as macOS's /var to /private/var, can make other
    // than the real path the modules are listed by.
    const link = `${root}-link`;
    fs.symlinkSync(root, link);
    try {
      const realm = createBackgroundRealmBuild({
        esbuild: esbuild as unknown as Esbuild,
        projectRoot: root,
        sourceRoot: file('src'),
        outputPath,
        appEntries: [path.join(link, 'src/main.ts')],
      });
      await buildSpec(realm.plugin);

      const events = await runRealm(readManifest(realm.manifest).script!);
      // esbuild starts a module that awaits at top level as its import() is
      // called, rather than in a microtask, so it registers first.
      expect([...events].sort()).toEqual(
        [
          'started',
          'app entry src/main.ts',
          `registered ${id('src/app/counter.ts', 0)}`,
          `registered ${id('src/app/counter.ts', 1)}`,
          `registered ${id('src/main.ts', 0)}`,
          'failed src/app/broken.ts: ReferenceError',
        ].sort(),
      );
    } finally {
      fs.rmSync(link);
    }
  });

  it("marks the app's entry when the file itself is a link, by the path it points to, as the modules are listed", async () => {
    fs.mkdirSync(file('shared'));
    fs.writeFileSync(
      file('shared/main.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';

export const ready = backgroundFn(() => 'ready');
`,
    );
    fs.symlinkSync('../shared/main.ts', file('src/main.ts'));
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      appEntries: [file('src/main.ts')],
    });
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events).toContain('app entry shared/main.ts');
    // Tagged, so a spec's call reaches it (issue #1585).
    expect(events).toContain(`registered ${id('shared/main.ts', 0)}`);
    expect(events).not.toContain('registered undefined');
  });

  it("follows a linked entry to where it points on each build, as a watched test run's are", async () => {
    fs.mkdirSync(file('shared'));
    for (const name of ['a', 'b']) {
      fs.writeFileSync(
        file(`shared/${name}.ts`),
        `import { backgroundFn } from '@blotch/angular-lynx';

export const ready = backgroundFn(() => '${name}');
`,
      );
    }
    fs.symlinkSync('../shared/a.ts', file('src/main.ts'));
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      appEntries: [file('src/main.ts')],
    });
    await buildSpec(realm.plugin);
    fs.rmSync(file('src/main.ts'));
    fs.symlinkSync('../shared/b.ts', file('src/main.ts'));
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events).toContain('app entry shared/b.ts');
    expect(events).not.toContain('app entry shared/a.ts');
  });

  it('marks no module when the app names no entry, or one that defines no background function', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      appEntries: [file('src/app/plain.ts')],
    });
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events.filter((event) => event.startsWith('app entry'))).toEqual([]);
  });

  it('builds the script again after each build, from the files as they are', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await buildSpec(realm.plugin);
    fs.rmSync(file('src/app/broken.ts'));
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events).toEqual([
      'started',
      `registered ${id('src/app/counter.ts', 0)}`,
      `registered ${id('src/app/counter.ts', 1)}`,
    ]);
  });

  it('loads a file the build target replaces as its replacement, as the specs’ build does', async () => {
    fs.writeFileSync(
      file('src/app/environment.ts'),
      "export const environment = { name: 'production' };\n",
    );
    fs.writeFileSync(
      file('src/app/environment.development.ts'),
      "export const environment = { name: 'development' };\n",
    );
    fs.writeFileSync(
      file('src/app/task.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
import { environment } from './environment';

export const task = backgroundFn(() => environment.name);
globalThis.events.push('environment ' + environment.name);
`,
    );
    // A replaced file that defines a background function only in its
    // replacement is one the background thread loads.
    fs.writeFileSync(file('src/app/flags.ts'), 'export const flags = {};\n');
    fs.writeFileSync(
      file('src/app/flags.development.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
export const flags = backgroundFn(() => 'development');
`,
    );
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      fileReplacements: [
        {
          replace: file('src/app/environment.ts'),
          with: file('src/app/environment.development.ts'),
        },
        {
          replace: file('src/app/flags.ts'),
          with: file('src/app/flags.development.ts'),
        },
        // One whose file isn't there replaces nothing the realm loads.
        {
          replace: file('src/app/missing.ts'),
          with: file('src/app/flags.development.ts'),
        },
      ],
    });
    await buildSpec(realm.plugin);

    const manifest = readManifest(realm.manifest);
    expect(manifest.keys).toContain(keyForFile(file('src/app/flags.ts'), root));
    // The replacement's code runs once, as the replaced file.
    expect(manifest.keys).not.toContain(
      keyForFile(file('src/app/flags.development.ts'), root),
    );
    const events = await runRealm(manifest.script!);
    expect(events).toContain('environment development');
    expect(events).toContain(`registered ${id('src/app/flags.ts', 0)}`);
    expect(events).not.toContain(
      `registered ${id('src/app/flags.development.ts', 0)}`,
    );
  });

  it('loads the build target’s polyfills before the modules, as the background script does', async () => {
    fs.mkdirSync(file('node_modules/probe-polyfill'), { recursive: true });
    fs.writeFileSync(
      file('node_modules/probe-polyfill/package.json'),
      JSON.stringify({
        name: 'probe-polyfill',
        exports: { './init': { default: './init.js' } },
        // The app's build loads an entry import whatever its package says,
        // where esbuild drops a bare import of a module without side effects.
        sideEffects: false,
      }),
    );
    fs.writeFileSync(
      file('node_modules/probe-polyfill/init.js'),
      "globalThis.events.push('package polyfill');\nglobalThis.greet = () => 'hello';\n",
    );
    fs.writeFileSync(
      file('src/polyfills.ts'),
      "globalThis.events.push('file polyfill');\n",
    );
    fs.writeFileSync(
      file('src/app/greet.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
declare const greet: () => string;
globalThis.events.push('greet ' + greet());
export const fn = backgroundFn(() => greet());
`,
    );
    // Through a symlink, as a project's path can be (macOS's `/var` is
    // `/private/var`): esbuild names the entry by its real path.
    fs.symlinkSync(root, file('linked'));
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath: file('linked/node_modules/.cache/realm'),
      polyfills: ['probe-polyfill/init', file('src/polyfills.ts')],
    });
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events.slice(0, 3)).toEqual([
      'package polyfill',
      'file polyfill',
      'started',
    ]);
    expect(events).toContain('greet hello');
  });

  it('loads the JIT compiler first when the app has it, for partially compiled packages', async () => {
    fs.mkdirSync(file('node_modules/@angular/compiler'), { recursive: true });
    fs.writeFileSync(
      file('node_modules/@angular/compiler/package.json'),
      JSON.stringify({
        name: '@angular/compiler',
        exports: { '.': { default: './index.js' } },
      }),
    );
    fs.writeFileSync(
      file('node_modules/@angular/compiler/index.js'),
      "globalThis.events.push('compiler');\n",
    );
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await buildSpec(realm.plugin);

    const events = await runRealm(readManifest(realm.manifest).script!);
    expect(events.slice(0, 2)).toEqual(['compiler', 'started']);
  });

  it('writes a manifest without a script, and warns, when the modules don’t build', async () => {
    fs.writeFileSync(
      file('src/app/missing.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
import './not-there';
export const fn = backgroundFn(() => 1);
`,
    );
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    const result = await buildSpec(realm.plugin);

    expect(readManifest(realm.manifest)).toEqual({ keys: [] });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        text: expect.stringContaining(
          "The background thread's modules didn't build for ng test",
        ),
        location: expect.objectContaining({ file: 'src/app/missing.ts' }),
      }),
    ]);
  });

  it('writes a manifest without a script, and warns, when a polyfill isn’t installed', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      polyfills: ['not-installed'],
    });
    const result = await buildSpec(realm.plugin);

    expect(readManifest(realm.manifest)).toEqual({ keys: [] });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('not-installed'),
      }),
    ]);
  });

  it('writes a manifest without a script, and warns, when a polyfill awaits at top level', async () => {
    // esbuild builds it, but the `await` lands in the script's wrapper.
    fs.writeFileSync(file('src/polyfills.ts'), 'await Promise.resolve();\n');
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
      polyfills: [file('src/polyfills.ts')],
    });
    const result = await buildSpec(realm.plugin);

    expect(readManifest(realm.manifest)).toEqual({ keys: [] });
    expect(result.warnings).toEqual([
      {
        text: expect.stringMatching(
          /didn't build for ng test.*doesn't parse \(SyntaxError: .*await/,
        ),
        location: null,
      },
    ]);
  });

  it('gives each module an import.meta of its own, as a script has none', async () => {
    fs.writeFileSync(
      file('src/app/meta-a.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
(import.meta as { x?: number }).x = 1;
export const a = backgroundFn(() => 'a');
`,
    );
    fs.writeFileSync(
      file('src/app/meta-b.ts'),
      `import { backgroundFn } from '@blotch/angular-lynx';
globalThis.events.push('b sees ' + (import.meta as { x?: number }).x);
export const b = backgroundFn(() => 'b');
`,
    );
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await buildSpec(realm.plugin);

    expect(await runRealm(readManifest(realm.manifest).script!)).toContain(
      'b sees undefined',
    );
  });

  /**
   * An output file as esbuild gives one: its text follows its contents.
   */
  const outputFile = (filePath: string, text: string) => ({
    path: filePath,
    contents: Buffer.from(text) as Uint8Array,
    get text() {
      return Buffer.from(this.contents).toString();
    },
  });

  /**
   * Runs the plugin's end callback the way esbuild would.
   */
  const endBuild = async (
    plugin: EsbuildPlugin,
    outputFiles?: { path: string; contents: Uint8Array; text: string }[],
  ) => {
    let end: ((result: any) => Promise<void>) | undefined;
    plugin.setup({
      onResolve: () => {},
      resolve: async () => ({ path: '', errors: [] }),
      onLoad: () => {},
      onEnd: (callback) => {
        end = callback;
      },
    });
    const result = { outputFiles, warnings: [] as unknown[] };
    await end!(result);
    return result;
  };

  it('reports an esbuild that fails without messages, and builds without output files', async () => {
    const failing: Esbuild = {
      build: () => Promise.reject(new Error('esbuild crashed')),
    };
    const realm = createBackgroundRealmBuild({
      esbuild: failing,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });

    const result = await endBuild(realm.plugin);

    expect(result.warnings).toEqual([
      {
        text: expect.stringContaining('Error: esbuild crashed'),
        location: null,
      },
    ]);
  });

  it('leaves a bundle without a source map alone, and the other files', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    const code = `import { backgroundFn } from "@blotch/angular-lynx";\nvar fn = backgroundFn(() => 1);\n`;
    const bundle = outputFile(file('dist/spec.js'), code);
    const styles = outputFile(file('dist/styles.css'), '.a {}');
    // One with a map and nothing to tag.
    const plain = outputFile(file('dist/plain.js'), 'var a = 1;\n');
    const plainMap = outputFile(
      file('dist/plain.js.map'),
      '{"version":3,"mappings":"","sources":[]}',
    );

    await endBuild(realm.plugin, [bundle, styles, plain, plainMap]);

    // Its calls can't be traced to their files, so they run where the
    // spec's do.
    expect(bundle.text).toBe(code);
    expect(styles.text).toBe('.a {}');
    expect(plain.text).toBe('var a = 1;\n');
  });

  it('warns, rather than failing the specs, when the realm can’t be written, and leaves no earlier manifest', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await endBuild(realm.plugin);
    expect(fs.existsSync(realm.manifest)).toBe(true);
    expect(process.env[BACKGROUND_REALM_VARIABLE]).toBe(realm.manifest);
    // The entry can't be written where a directory is.
    fs.rmSync(path.join(outputPath, 'entry.js'));
    fs.mkdirSync(path.join(outputPath, 'entry.js'));

    const result = await endBuild(realm.plugin);

    expect(result.warnings).toEqual([
      {
        text: expect.stringContaining('EISDIR'),
        location: null,
      },
    ]);
    expect(fs.existsSync(realm.manifest)).toBe(false);
    expect(process.env[BACKGROUND_REALM_VARIABLE]).toBeUndefined();
  });

  it('names no manifest to the specs when an earlier one can’t be deleted', async () => {
    const realm = createBackgroundRealmBuild({
      esbuild: esbuild as unknown as Esbuild,
      projectRoot: root,
      sourceRoot: file('src'),
      outputPath,
    });
    await endBuild(realm.plugin);
    fs.chmodSync(outputPath, 0o555);
    try {
      const result = await endBuild(realm.plugin);

      expect(result.warnings).toEqual([
        { text: expect.stringContaining('EACCES'), location: null },
      ]);
      expect(fs.existsSync(realm.manifest)).toBe(true);
      expect(process.env[BACKGROUND_REALM_VARIABLE]).toBeUndefined();
    } finally {
      fs.chmodSync(outputPath, 0o755);
    }
  });
});

describe('findAppBackgroundModules', () => {
  it('finds nothing in a source root that isn’t there', () => {
    expect(
      findAppBackgroundModules('/no/such/directory', (file) =>
        fs.readFileSync(file, 'utf8'),
      ),
    ).toEqual([]);
  });
});
