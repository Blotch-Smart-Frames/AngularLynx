import type { Rule, Tree } from '@angular-devkit/schematics';
import { getWorkspace } from '@schematics/angular/utility/workspace';

const PROVIDER = 'provideBrowserGlobalErrorListeners';

/**
 * A value import from `@angular/core` (not `import type`), with its names.
 */
const CORE_IMPORT = /import\s*\{([^}]*)\}\s*from\s*(['"])@angular\/core\2/;

/** The start of the providers array, and the space after its `[`. */
const PROVIDERS = /providers:\s*\[([ \t]*\n[ \t]*)?/;

/**
 * Adds `provideBrowserGlobalErrorListeners` to the file's `@angular/core`
 * import, or a new import of it where the file has none it can add to.
 */
const importProvider = (text: string): string => {
  const existing = CORE_IMPORT.exec(text);
  if (!existing) {
    return `import { ${PROVIDER} } from '@angular/core';\n${text}`;
  }
  const [statement, list, quote] = existing;
  const names = list
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  names.push(PROVIDER);
  const from = `from ${quote}@angular/core${quote}`;
  // One name a line where the import had them so, as a formatter writes an
  // import too long for one.
  const updated = list.includes('\n')
    ? `import {\n${names.map((name) => `  ${name},\n`).join('')}} ${from}`
    : `import { ${names.join(', ')} } ${from}`;
  return text.replace(statement, updated);
};

/**
 * Puts `provideBrowserGlobalErrorListeners()` first in the app's providers, as
 * `ng new` writes it, on a line of its own where they each have one.
 */
const provide = (text: string): string =>
  text.replace(PROVIDERS, (start, lineBreak: string | undefined) =>
    lineBreak
      ? `${start}${PROVIDER}(),${lineBreak}`
      : `${start}${PROVIDER}(), `,
  );

/**
 * Adds Angular's `provideBrowserGlobalErrorListeners()` to the app's config,
 * where `ng new` writes it and `ng add` used to take it out.
 *
 * Lynx fires no `error` event at the window, so on its main thread it heard
 * nothing. The runtime now reports what a main-thread timer's callback
 * throws, such as an error an RxJS subscriber throws, to the window as a
 * browser does, and with this provider those errors reach the app's
 * `ErrorHandler`, as they do on the web. `ng add` now keeps it.
 */
export default (): Rule => async (tree: Tree) => {
  const workspace = await getWorkspace(tree);
  for (const project of workspace.projects.values()) {
    if (project.extensions['projectType'] !== 'application') continue;
    const sourceRoot = project.sourceRoot ?? `${project.root || '.'}/src`;
    const path = `${sourceRoot}/app/app.config.ts`.replace(/^\.\//, '');
    if (!tree.exists(path)) continue;
    const text = tree.readText(path);
    // An AngularLynx app's config, which doesn't have it yet.
    if (!text.includes('provideRenderer(') || text.includes(PROVIDER)) {
      continue;
    }
    if (!PROVIDERS.test(text)) continue;
    tree.overwrite(path, provide(importProvider(text)));
  }
};
