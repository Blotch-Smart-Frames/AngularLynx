import {
  type Rule,
  type Tree,
  chain,
  SchematicsException,
} from '@angular-devkit/schematics';
import {
  addDependency,
  DependencyType,
  ExistingBehavior,
  InstallBehavior,
} from '@schematics/angular/utility/dependency';
import type { JsonObject, JsonValue } from '@angular-devkit/core';
import { JSONFile } from '@schematics/angular/utility/json-file';
import {
  getWorkspace,
  updateWorkspace,
} from '@schematics/angular/utility/workspace';

import { ignoreDevLogs } from '../utility/dev-logs-gitignore';
import { denyAngularBuildScripts } from '../utility/pnpm-builds';
import { setUpTailwind, tailwindVersionFor } from '../utility/tailwind';
import { addTsconfigTypes } from '../utility/tsconfig-types';
import { useLynxExtractI18n } from '../utility/extract-i18n-target';
import type { Schema } from './schema';
import { VERSIONS, ownVersion } from './versions';

/**
 * Transforms a standard `ng new` Angular project into a Lynx-native application.
 * The schematic replaces browser-specific bootstrap (main.ts, app.config.ts,
 * app.component.ts) with Lynx equivalents, points `ng build`, `ng serve`,
 * `ng test` and `ng extract-i18n` at the AngularLynx builders and
 * `ng generate` at its schematics, git-ignores the `.dev-logs` file that
 * `ng serve` writes `LynxLogger`'s output to, denies the install scripts of
 * Angular's build tools in a pnpm app (which current pnpm fails installs
 * over), and optionally sets up Tailwind CSS (4, or 3 with the Lynx preset).
 * Everything else stays as `ng new` left it: the app needs no build config
 * besides angular.json.
 * This is a one-shot destructive transform — the old browser-Angular files
 * are deleted because they reference DOM APIs and HTML elements that don't
 * exist on the Lynx runtime.
 */
export default (options: Schema): Rule =>
  async (tree: Tree) => {
    const workspace = await getWorkspace(tree);
    const projectName =
      options.project ??
      (workspace.extensions['defaultProject'] as string | undefined) ??
      [...workspace.projects.keys()][0];

    if (!projectName) {
      throw new SchematicsException(
        'No project found. Run this schematic inside an Angular workspace.',
      );
    }

    const project = workspace.projects.get(projectName);
    if (!project) {
      throw new SchematicsException(
        `Project "${projectName}" not found in angular.json.`,
      );
    }

    const sourceRoot = (project.sourceRoot ?? `${project.root}/src`) as string;
    const projectRoot = project.root as string;
    // The devkit reads `prefix` into the project itself, not its extensions:
    // `ng new --prefix cs` names `<cs-root>` in index.html.
    const prefix = project.prefix ?? 'app';
    // The tsconfig the app is built with. `ng new` points the build target's
    // `tsConfig` at tsconfig.app.json.
    const buildTsConfig = project.targets.get('build')?.options?.['tsConfig'];
    const appTsconfig =
      typeof buildTsConfig === 'string'
        ? buildTsConfig
        : `${projectRoot ? projectRoot + '/' : ''}tsconfig.app.json`;
    const specTsconfig = `${projectRoot ? projectRoot + '/' : ''}tsconfig.spec.json`;

    const rules: Rule[] = [
      // The types of what the bundler handles in app code: asset and CSS
      // module imports, `import.meta.env`. Named in the tsconfigs rather than
      // in a `src/rspeedy-env.d.ts`, so no app source names the build
      // package, a dev dependency (see utility/tsconfig-types.ts).
      addTsconfigTypes(appTsconfig, CLIENT_TYPES),
      addTsconfigTypes(specTsconfig, CLIENT_TYPES),
      replaceMainTs(sourceRoot),
      replaceAppConfig(sourceRoot),
      replaceApp(sourceRoot, prefix, projectName),
      replaceAppSpec(sourceRoot, projectName),
      deleteOldAppFiles(sourceRoot),
      excludeTestFilesFromAppBuild(appTsconfig),
      includeTestFilesInSpecTsconfig(specTsconfig),
      useLynxBuilders(projectName),
      useLynxSchematics(),
      updatePackageScripts(),
      ignoreDevLogs(),
      denyAngularBuildScripts(),
      addCoreDependencies(),
    ];

    // `"false"` is how `ng add ... --tailwind=false` arrives (see schema.ts).
    if (options.tailwind !== false && options.tailwind !== 'false') {
      rules.push(
        setUpTailwind(
          { projectName, projectRoot, sourceRoot },
          tailwindVersionFor(tree, options.tailwindVersion),
        ),
      );
    }

    return chain(rules);
  };

/** The build package's types for what the bundler handles in app code. */
const CLIENT_TYPES = '@blotch/angular-lynx-build/client';

const replaceMainTs = (sourceRoot: string): Rule => {
  return (tree: Tree) => {
    // `ng new` generates a main.ts that calls bootstrapApplication from
    // @angular/platform-browser. That platform implementation reaches into
    // browser globals (document, history, navigator) which don't exist on
    // Lynx, so we replace the bootstrap entrypoint with the AngularLynx
    // equivalent that wires the Lynx renderer instead. The rejection is
    // handled, as ng new's is: most failures reach the app's ErrorHandler,
    // which provideRenderer()'s reports to Lynx, before it rejects, but one
    // from an environment initializer, or a provider factory it runs, only
    // rejects, and a floating promise fails a strict lint.
    const mainPath = `${sourceRoot}/main.ts`;
    const content = `import { bootstrapApplication } from '@blotch/angular-lynx';
import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
`;
    tree.overwrite(mainPath, content);
  };
};

const replaceAppConfig = (sourceRoot: string): Rule => {
  return (tree: Tree) => {
    // provideRenderer() is the one provider every AngularLynx app needs: it
    // registers the Lynx RendererFactory2 over Angular's default DOM renderer
    // so element creation calls go to __CreateElement/__SetAttribute instead
    // of document.createElement. There's no provideZonelessChangeDetection():
    // zoneless is Angular's default without Zone.js, on Lynx as on the web,
    // and Angular 22's `ng new` doesn't write it either.
    // provideRouter is included by default so the generated App has a working
    // <router-outlet> for the user to hang their routes off.
    // provideBrowserGlobalErrorListeners() stays, as ng new writes it: it
    // hands errors nothing caught, such as one an RxJS subscriber throws, to
    // the app's ErrorHandler, on Lynx as in a browser (the runtime's
    // uncaught-errors.ts).
    const configPath = `${sourceRoot}/app/app.config.ts`;
    const content = `import {
  type ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRenderer, provideRouter } from '@blotch/angular-lynx';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRenderer(),
    provideRouter(routes),
  ],
};
`;
    tree.overwrite(configPath, content);
  };
};

const replaceApp = (
  sourceRoot: string,
  prefix: string,
  projectName: string,
): Rule => {
  return (tree: Tree) => {
    // `ng new` before Angular 20 generated app.component.ts — delete it and
    // create app.ts. The Angular 2025 style guide drops the `.component`
    // suffix, and AngularLynx's component schematic follows the same
    // convention so the bootstrap component should too.
    const oldPath = `${sourceRoot}/app/app.component.ts`;
    if (tree.exists(oldPath)) {
      tree.delete(oldPath);
    }

    // LYNX_ELEMENTS is the directive bundle that registers <view>, <text>,
    // <scroll-view>, etc. as Angular elements. Without it, the template would
    // fail compilation in the editor and in `ng test`, because those tags
    // aren't known HTML elements (`ng build` leaves those errors out).
    //
    // The apps `ng build --platform` makes draw the page under the status bar
    // and the home indicator, so the content pads itself by the safe-area
    // insets, and scrolls under them.
    const newPath = `${sourceRoot}/app/app.ts`;
    const content = `import { Component, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

@Component({
  selector: '${prefix}-root',
  imports: [RouterOutlet, LYNX_ELEMENTS],
  template: \`
    <scroll-view scroll-orientation="vertical">
      <view
        style="padding-top: calc(24px + env(safe-area-inset-top)); padding-right: 24px; padding-bottom: calc(24px + env(safe-area-inset-bottom)); padding-left: 24px; align-items: center;"
      >
        <text style="font-size: 24px; font-weight: bold;">{{ title() }}</text>
        <text style="font-size: 14px; margin-top: 8px; color: #666;">
          Edit src/app/app.ts to get started
        </text>
        <router-outlet />
      </view>
    </scroll-view>
  \`,
})
export class App {
  protected readonly title = signal('${projectName}');
}
`;
    if (tree.exists(newPath)) {
      tree.overwrite(newPath, content);
    } else {
      tree.create(newPath, content);
    }
  };
};

const replaceAppSpec = (sourceRoot: string, projectName: string): Rule => {
  return (tree: Tree) => {
    // `ng new`'s spec for the root component tests the browser template that
    // replaceApp swaps out (it looks for an <h1>), so it would fail if kept.
    // Deleting it without a replacement left a fresh app with no tests at
    // all, and Angular's unit-test builder fails `ng test` with "No tests
    // found" (#351). So the same spec is written again for the Lynx template:
    // TestBed renders it through Angular's DOM renderer, where <text> is an
    // element like any other. Angular 20+ names it app.spec.ts; earlier
    // versions used app.component.spec.ts. A project made with
    // `--skip-tests` has neither and gets none. It narrows `nativeElement`
    // (typed `any`) with an `instanceof` check that throws rather than
    // asserting it `as HTMLElement`, as ng new's does: a strict lint rejects
    // a type assertion, and one from `any` more so. Not with Vitest's global
    // `assert`, which Karma's Jasmine (a test target `ng add` keeps may use
    // it) doesn't have.
    const specs = [
      `${sourceRoot}/app/app.spec.ts`,
      `${sourceRoot}/app/app.component.spec.ts`,
    ].filter((file) => tree.exists(file));
    if (specs.length === 0) {
      return;
    }
    for (const file of specs) {
      tree.delete(file);
    }
    tree.create(
      `${sourceRoot}/app/app.spec.ts`,
      `import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled: unknown = fixture.nativeElement;
    if (!(compiled instanceof HTMLElement)) {
      throw new Error('The root element is not an HTMLElement');
    }
    expect(compiled.querySelector('text')?.textContent).toContain('${projectName}');
  });
});
`,
    );
  };
};

const deleteOldAppFiles = (sourceRoot: string): Rule => {
  return (tree: Tree) => {
    // Remove files generated by `ng new` that we don't need.
    // The root component's template and styles are dead once we inline the
    // template above. Angular 20+ names them app.html and app.css; earlier
    // versions used an `app.component.` prefix. (Its spec is replaced, not
    // just removed: see replaceAppSpec.) We don't try to migrate the user's
    // existing template/styles because this schematic is intended for fresh
    // `ng new` projects — running it on an established app is unsupported.
    for (const file of [
      `${sourceRoot}/app/app.html`,
      `${sourceRoot}/app/app.css`,
      `${sourceRoot}/app/app.scss`,
      `${sourceRoot}/app/app.component.html`,
      `${sourceRoot}/app/app.component.css`,
      `${sourceRoot}/app/app.component.scss`,
    ]) {
      if (tree.exists(file)) {
        tree.delete(file);
      }
    }
  };
};

const excludeTestFilesFromAppBuild = (tsconfigPath: string): Rule => {
  return (tree: Tree) => {
    // `ng new` excludes `*.spec.ts` from the app build, but AngularLynx's
    // component and add-testing schematics name tests `*.test.ts`. Left
    // in, the Rsbuild plugin compiles every test file into the app, and a
    // test importing the testing library (a devDependency the app bundle
    // can't resolve) produces build errors.
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const exclude = tsconfig.get(['exclude']);
    const patterns = Array.isArray(exclude) ? (exclude as string[]) : [];
    if (!patterns.includes('src/**/*.test.ts')) {
      tsconfig.modify(['exclude'], [...patterns, 'src/**/*.test.ts']);
    }
  };
};

const includeTestFilesInSpecTsconfig = (tsconfigPath: string): Rule => {
  return (tree: Tree) => {
    // `ng test` compiles `*.test.ts` files alongside `ng new`'s `*.spec.ts`
    // ones, and AngularLynx's schematics name tests `*.test.ts`. Listed in
    // tsconfig.spec.json, editors type-check them with the test types
    // (vitest/globals) instead of treating them as files of no project.
    if (!tree.exists(tsconfigPath)) {
      return;
    }
    const tsconfig = new JSONFile(tree, tsconfigPath);
    const include = tsconfig.get(['include']);
    if (Array.isArray(include) && !include.includes('src/**/*.test.ts')) {
      tsconfig.modify(
        ['include'],
        [...(include as string[]), 'src/**/*.test.ts'],
      );
    }
  };
};

/**
 * Angular compiler options from `ng new`'s build target that the Lynx builder
 * accepts (see @blotch/angular-lynx-build's builders/application/schema.json).
 * @blotch/rsbuild-plugin-angular-lynx and `ng test` read them from
 * angular.json; anything else, such as options only the browser builder
 * knows, would fail the builder's option validation. `optimization` also picks
 * the bundle's production or development mode.
 */
const ANGULAR_BUILD_OPTIONS = new Set([
  'browser',
  'tsConfig',
  'polyfills',
  'styles',
  'assets',
  'scripts',
  'inlineStyleLanguage',
  'fileReplacements',
  'aot',
  'optimization',
  'sourceMap',
  'outputHashing',
  'i18nMissingTranslation',
  'budgets',
  'extractLicenses',
  'outputPath',
  'index',
]);

const keepAngularOptions = (
  options: Record<string, JsonValue | undefined> | undefined,
): Record<string, JsonValue | undefined> =>
  Object.fromEntries(
    Object.entries(options ?? {}).filter(([key]) =>
      ANGULAR_BUILD_OPTIONS.has(key),
    ),
  );

/**
 * Options of Angular's dev server that the Lynx dev server accepts too (see
 * @blotch/angular-lynx-build's builders/dev-server/schema.json).
 */
const DEV_SERVER_OPTIONS = new Set(['buildTarget', 'port', 'host']);

const keepDevServerOptions = (
  options: Record<string, JsonValue | undefined> | undefined,
): Record<string, JsonValue | undefined> =>
  Object.fromEntries(
    Object.entries(options ?? {}).filter(([key]) =>
      DEV_SERVER_OPTIONS.has(key),
    ),
  );

/**
 * `ng new`'s initial-bundle budget, sized for a web app's first download.
 */
const NG_NEW_INITIAL_BUDGET = { maximumWarning: '500kB', maximumError: '1MB' };

/**
 * The initial-bundle budget for a Lynx bundle. It carries more than a web
 * app's first download: the renderer and the runtime the background thread
 * loads, besides Angular itself, so a new app's bundle is already about
 * 720 kB (300 kB gzipped), measured from `npm create angular-lynx`.
 */
const LYNX_INITIAL_BUDGET = { maximumWarning: '2MB', maximumError: '5MB' };

/**
 * A configuration's options with `ng new`'s initial-bundle budget resized for
 * a Lynx bundle. Budgets the user set differently stay as they are.
 */
const withLynxBudgets = (
  options: Record<string, JsonValue | undefined>,
): Record<string, JsonValue | undefined> => {
  if (!Array.isArray(options['budgets'])) {
    return options;
  }
  return {
    ...options,
    budgets: (options['budgets'] as JsonObject[]).map((budget) =>
      budget['type'] === 'initial' &&
      budget['maximumWarning'] === NG_NEW_INITIAL_BUDGET.maximumWarning &&
      budget['maximumError'] === NG_NEW_INITIAL_BUDGET.maximumError
        ? { ...budget, ...LYNX_INITIAL_BUDGET }
        : budget,
    ),
  };
};

/**
 * Points `ng build`, `ng serve`, `ng test` and `ng extract-i18n` at the
 * AngularLynx builders. The first two run rspeedy with
 * @blotch/rsbuild-plugin-angular-lynx added, and
 * `ng build --platform ios|android` also produces the native app; the other
 * two run Angular's unit-test and extract-i18n builders set up for Lynx. The
 * build target keeps `ng new`'s Angular compiler options, which the build
 * plugin, `ng test` and `ng extract-i18n` read, and gains the app's identity
 * for native builds.
 */
const useLynxBuilders = (projectName: string): Rule =>
  updateWorkspace((workspace) => {
    const project = workspace.projects.get(projectName)!;
    const build = project.targets.get('build');
    const configurations = Object.fromEntries(
      Object.entries(build?.configurations ?? {}).map(([name, options]) => [
        name,
        withLynxBudgets(keepAngularOptions(options)),
      ]),
    );
    const buildDefinition = {
      builder: '@blotch/angular-lynx-build:application',
      options: {
        ...keepAngularOptions(build?.options),
        appName: projectName,
        // A placeholder the user replaces before publishing: the stores
        // identify the app by it, and it can't change after the first upload.
        appId: `com.example.${projectName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'app'}`,
      },
      configurations,
      defaultConfiguration: build?.defaultConfiguration ?? 'production',
    };
    if (build) {
      project.targets.delete('build');
    }
    project.targets.add({ name: 'build', ...buildDefinition });

    // The Lynx dev server takes `buildTarget` like Angular's, so `ng new`'s
    // configurations (production and development, each naming its build
    // configuration) carry over, and `ng serve -c production` keeps working.
    // Options only the browser dev server knows (ssl, proxyConfig, ...) are
    // dropped: they would fail the builder's option validation.
    // Without a serve target to keep, write the one `ng new` would have, for
    // the build configurations that exist. Without a development one, serve
    // the build target's default configuration rather than the dev server's
    // default (`::development`), which would point at nothing.
    const serve = project.targets.get('serve');
    const serveConfigurations = Object.fromEntries(
      Object.entries(
        serve?.configurations ??
          Object.fromEntries(
            ['production', 'development']
              .filter((name) => name in configurations)
              .map((name) => [
                name,
                { buildTarget: `${projectName}:build:${name}` },
              ]),
          ),
      ).map(([name, options]) => [name, keepDevServerOptions(options)]),
    );
    const serveDefinition = serve
      ? {
          builder: '@blotch/angular-lynx-build:dev-server',
          options: keepDevServerOptions(serve.options),
          configurations: serveConfigurations,
          defaultConfiguration: serve.defaultConfiguration,
        }
      : {
          builder: '@blotch/angular-lynx-build:dev-server',
          options:
            'development' in serveConfigurations
              ? {}
              : { buildTarget: `${projectName}:build` },
          configurations: serveConfigurations,
          defaultConfiguration:
            'development' in serveConfigurations ? 'development' : undefined,
        };
    if (serve) {
      project.targets.delete('serve');
    }
    project.targets.add({ name: 'serve', ...serveDefinition });

    // The Lynx unit-test builder is Angular's, set up for Lynx, so it takes
    // the same options and `ng new`'s carry over (as do its own, when `ng add`
    // runs again). Any other test builder (Karma, from older `ng new`
    // versions) can't run Lynx code; its options don't apply.
    const test = project.targets.get('test');
    const keepTest =
      test?.builder === '@angular/build:unit-test' ||
      test?.builder === '@blotch/angular-lynx-build:unit-test';
    if (test) {
      project.targets.delete('test');
    }
    project.targets.add({
      name: 'test',
      builder: '@blotch/angular-lynx-build:unit-test',
      ...(keepTest && {
        options: test.options,
        configurations: test.configurations,
        defaultConfiguration: test.defaultConfiguration,
      }),
    });

    useLynxExtractI18n(project);
  });

/**
 * Makes `ng generate` reach AngularLynx's schematics first, so
 * `ng generate component` makes a component with Lynx elements. Angular's own
 * collection stays after it: AngularLynx only has the schematics that differ
 * on Lynx, and `ng generate service`, `pipe`, `guard` and the rest come from
 * Angular's as before.
 */
const useLynxSchematics = (): Rule =>
  updateWorkspace((workspace) => {
    const cli = (workspace.extensions['cli'] ?? {}) as JsonObject;
    const collections = Array.isArray(cli['schematicCollections'])
      ? (cli['schematicCollections'] as string[])
      : // What Angular CLI uses when the list isn't set.
        ['@schematics/angular'];
    workspace.extensions['cli'] = {
      ...cli,
      schematicCollections: [
        '@blotch/angular-lynx',
        ...collections.filter(
          (collection) => collection !== '@blotch/angular-lynx',
        ),
      ],
    };
  });

const updatePackageScripts = (): Rule => {
  return (tree: Tree) => {
    // `npm start` and `npm run build` go through the Angular CLI, which runs
    // the AngularLynx builders set up by useLynxBuilders. `ng new` already
    // writes these (and `npm test` as `ng test`); this keeps them for
    // projects whose scripts called rspeedy directly.
    const pkg = new JSONFile(tree, '/package.json');
    pkg.modify(['scripts', 'start'], 'ng serve');
    pkg.modify(['scripts', 'build'], 'ng build');
  };
};

const addCoreDependencies = (): Rule => {
  return chain([
    // The `ng build`, `ng serve` and `ng test` builders, the one build
    // dependency an AngularLynx app needs, as `@angular/build` is for a web
    // app. They bring rspeedy, the rsbuild plugin that compiles Angular, the
    // QR code plugin and the iOS and Android app builder with them. Taken at
    // this package's own release, which they were tested with.
    addDependency('@blotch/angular-lynx-build', ownVersion(), {
      type: DependencyType.Dev,
      install: InstallBehavior.Auto,
    }),
    // The runtime's peer: its types import Lynx's (TouchEvent, the main
    // thread's types), and so do apps' event handlers. Installed by name so
    // package managers that leave peers to the app (Yarn, npm with
    // legacy-peer-deps) have it too.
    addDependency('@lynx-js/types', VERSIONS.lynxTypes, {
      type: DependencyType.Dev,
      install: InstallBehavior.Auto,
    }),
    pinOwnVersion(),
  ]);
};

/**
 * Pins @blotch/angular-lynx itself to its exact version, as the builders are.
 *
 * `ng add` saves it with the package manager's prefix (`^22.3.6` with npm),
 * even for `ng add @blotch/angular-lynx@22.3.6`. Left that way, `npm update`
 * or a lockfile refresh would move the runtime to a newer release and leave
 * the builders behind, and the rsbuild plugin they bring writes imports of
 * the runtime's own exports, so the two must match. Pinned, `ng update` moves
 * all of them together (it keeps each one exact).
 *
 * Only a range of this very release is pinned: a dist-tag, a path or a
 * tarball the app chose is left as it is.
 */
const pinOwnVersion = (): Rule => (tree: Tree) => {
  const version = ownVersion();
  const pkg = new JSONFile(tree, '/package.json');
  // In whichever section the app has it: `ng add` saves it in
  // `dependencies`, but leaves one already installed where it is.
  const section = ([DependencyType.Default, DependencyType.Dev] as const).find(
    (type) => {
      const spec = pkg.get([type, '@blotch/angular-lynx']);
      return spec === `^${version}` || spec === `~${version}`;
    },
  );
  if (section === undefined) return;
  return addDependency('@blotch/angular-lynx', version, {
    type: section,
    existing: ExistingBehavior.Replace,
    // Brings the lockfile's copy of the spec in line, which `npm ci` checks.
    install: InstallBehavior.Auto,
  });
};
