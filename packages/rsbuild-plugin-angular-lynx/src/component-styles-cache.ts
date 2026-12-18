import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { rebaseStylesheetPaths } from './component-style-paths.js';
import type { ComponentStyleSize } from './utils/angular/budgets.js';

/**
 * The key a stylesheet's size is recorded under in `componentStyleSizes`:
 * per component, since two components sharing a stylesheet each ship it.
 */
const componentStyleSizeKey = (
  containingFile: string,
  stylesheetKey: string,
): string => `${containingFile}#${stylesheetKey}`;

/**
 * Drops the recorded stylesheet sizes of a component whose file was deleted,
 * so `anyComponentStyle` budgets stop reporting styles that no longer ship.
 */
export const forgetComponentStyleSizes = (
  componentStyleSizes: Map<string, ComponentStyleSize>,
  containingFile: string,
): void => {
  const prefix = componentStyleSizeKey(containingFile, '');
  for (const key of componentStyleSizes.keys()) {
    if (key.startsWith(prefix)) {
      componentStyleSizes.delete(key);
    }
  }
};

/**
 * Builds the `transformStylesheet` callback that Angular's AOT compiler invokes
 * for every component stylesheet (inline `styles: []` and external `styleUrls`).
 *
 * It returns the CSS for the compiler to embed in the component's definition
 * and scope for the component's `encapsulation`, as on the web.
 * extractComponentStyles() (component-styles.ts) then lifts it back out of the
 * compiled code and writes it to `cacheDir`, which the build compiles it
 * from. So the callback rebases the relative paths the CSS names
 * (`@reference "../styles.css"`, `url(./a.png)`) from the `styleUrl` file's
 * folder, or for inline styles the component's, onto `cacheDir`
 * (component-style-paths.ts). It also records each stylesheet's size, for
 * `anyComponentStyle` budgets.
 *
 * For a `styleUrl(s)` file it reads the file itself: Angular's compiler host
 * hands over `''` for one (since @angular/build 22.2.4), as Angular's own
 * builder bundles `stylesheetFile` rather than read `data`.
 *
 * Call `startCompile(changed, resources)` before each compile with the files
 * that changed, or `undefined` for a full compile, and the template and
 * stylesheet files each component reads. It drops the recorded sizes of the
 * changed files and of the components that read one, or all of them:
 * Angular compiles those components again with all their stylesheets, so a
 * `styleUrl`, `styles` entry or template `<link rel="stylesheet">` a
 * component no longer has, or a component left with none, stops counting
 * against a budget, and a component nothing changed for keeps its sizes.
 */
export const createTransformStylesheet = (params: {
  basePath: string;
  /**
   * The folder the build writes the extracted CSS to and compiles it from.
   * It must exist.
   */
  cacheDir: string;
  /**
   * The compiled size of every component stylesheet, for `anyComponentStyle`
   * budgets. Overwritten each time Angular compiles a stylesheet, so watch
   * rebuilds check the current sizes.
   */
  componentStyleSizes?: Map<string, ComponentStyleSize>;
}): ((
  data: string,
  containingFile: string,
  stylesheetFile?: string,
  order?: number,
  className?: string,
) => Promise<string>) & {
  readonly startCompile: (
    changed: ReadonlySet<string> | undefined,
    resources?: ReadonlyMap<string, readonly string[]>,
  ) => void;
} => {
  const { basePath, componentStyleSizes } = params;
  // Where the folder really is: rspack resolves links in the paths of the
  // files it compiles, so Tailwind and css-loader resolve from there.
  const cacheDir = realpathSync(params.cacheDir);

  const transform = async (
    inline: string,
    containingFile: string,
    stylesheetFile?: string,
    order?: number,
    className?: string,
  ): Promise<string> => {
    const data =
      stylesheetFile === undefined
        ? inline
        : await readFile(stylesheetFile, 'utf8');
    const key = componentStyleSizeKey(
      containingFile,
      stylesheetFile ?? `__inline_${order}`,
    );
    // Angular's AOT compiler may invoke this callback more than once for the
    // same stylesheet: once without a class name, and once with it. The first
    // size recorded with the class name wins over a later call without one.
    if (componentStyleSizes && (className || !componentStyleSizes.has(key))) {
      componentStyleSizes.set(key, {
        // Angular labels a component style budget failure with the stylesheet;
        // inline styles have none, so they're labeled with their component.
        label: path
          .relative(basePath, stylesheetFile ?? containingFile)
          .replace(/\\/g, '/'),
        size: Buffer.byteLength(data),
      });
    }
    return rebaseStylesheetPaths(
      data,
      path.dirname(stylesheetFile ?? containingFile),
      cacheDir,
    );
  };
  return Object.assign(transform, {
    startCompile: (
      changed: ReadonlySet<string> | undefined,
      resources: ReadonlyMap<string, readonly string[]> = new Map(),
    ): void => {
      if (!componentStyleSizes) return;
      if (changed === undefined) {
        componentStyleSizes.clear();
        return;
      }
      const readers = [...resources]
        .filter(([, files]) => files.some((file) => changed.has(file)))
        .map(([component]) => component);
      for (const file of [...changed, ...readers]) {
        forgetComponentStyleSizes(componentStyleSizes, file);
      }
    },
  });
};
