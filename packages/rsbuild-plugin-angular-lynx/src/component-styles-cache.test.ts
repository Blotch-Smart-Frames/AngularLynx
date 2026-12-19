import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTransformStylesheet,
  forgetComponentStyleSizes,
} from './component-styles-cache';
import type { ComponentStyleSize } from './utils/angular/budgets';

describe('createTransformStylesheet', () => {
  // The real path: macOS's temporary folder is behind a link, and the
  // transform writes paths relative to where cacheDir really is.
  const basePath = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'component-styles-')),
  );
  const containing = path.join(basePath, 'src', 'app.component.ts');
  const appCss = path.join(basePath, 'src', 'app.css');
  // Where the build writes the CSS it extracts, and compiles it from.
  const cacheDir = path.join(basePath, 'node_modules', '.cache', 'css');
  fs.mkdirSync(cacheDir, { recursive: true });
  /**
   * Writes the component's `styleUrl` file, and returns its path.
   */
  const styleUrl = (css: string): string => {
    fs.mkdirSync(path.dirname(appCss), { recursive: true });
    fs.writeFileSync(appCss, css);
    return appCss;
  };

  afterAll(() => {
    fs.rmSync(basePath, { recursive: true, force: true });
  });
  let componentStyleSizes: Map<string, ComponentStyleSize>;
  let transformStylesheet: ReturnType<typeof createTransformStylesheet>;

  beforeEach(() => {
    componentStyleSizes = new Map();
    transformStylesheet = createTransformStylesheet({
      basePath,
      cacheDir,
      componentStyleSizes,
    });
  });

  it('returns the CSS for Angular to embed and scope', async () => {
    // Angular's compiler scopes what this returns for the component's
    // encapsulation; component-styles.ts takes it back out of the output.
    await expect(
      transformStylesheet('.a{color:red}', containing, undefined, 0, 'App'),
    ).resolves.toBe('.a{color:red}');
  });

  it("reads a styleUrl file, which Angular's host hands over as ''", async () => {
    // @angular/build's readResource gives '' for a stylesheet, as its own
    // builder bundles the file.
    await expect(
      transformStylesheet('', containing, styleUrl('.b{color:blue}'), 0, 'App'),
    ).resolves.toBe('.b{color:blue}');
  });

  it("fails with the file's path when a styleUrl file can't be read", async () => {
    const missing = path.join(basePath, 'src', 'missing.css');
    await expect(
      transformStylesheet('', containing, missing, 0, 'App'),
    ).rejects.toThrow(missing);
  });

  describe('relative paths', () => {
    // The build compiles the CSS from cacheDir, not from beside the
    // component, so the paths it names are rebased onto cacheDir.
    it("resolves a styleUrl file's paths from the file's folder", async () => {
      const file = path.join(basePath, 'src', 'app', 'card', 'card.css');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '@reference "../../styles.css";');

      await expect(
        transformStylesheet('', containing, file, 0, 'Card'),
      ).resolves.toBe('@reference "../../../src/styles.css";');
    });

    it("resolves inline styles' paths from the component's folder", async () => {
      await expect(
        transformStylesheet(
          '.a { background: url(./a.png) }',
          path.join(basePath, 'src', 'app', 'card.ts'),
          undefined,
          0,
          'Card',
        ),
      ).resolves.toBe('.a { background: url(../../../src/app/a.png) }');
    });

    it('rebases onto where cacheDir really is, as rspack names the files it compiles', async () => {
      // A node_modules that's a link to another folder: rspack resolves the
      // link, so Tailwind and css-loader resolve paths from the real folder.
      const real = fs.mkdtempSync(path.join(os.tmpdir(), 'real-modules-'));
      const linked = path.join(basePath, 'linked');
      fs.mkdirSync(path.join(real, 'cache'));
      fs.symlinkSync(real, linked);
      try {
        const transform = createTransformStylesheet({
          basePath,
          cacheDir: path.join(linked, 'cache'),
        });
        const styles = path.join(basePath, 'src', 'styles.css');

        await expect(
          transform('@reference "./styles.css";', styles, undefined, 0, 'App'),
        ).resolves.toBe(
          `@reference "${path
            .relative(
              fs.realpathSync(path.join(real, 'cache')),
              path.join(basePath, 'src', 'styles.css'),
            )
            .replace(/\\/g, '/')}";`,
        );
      } finally {
        fs.rmSync(real, { recursive: true, force: true });
      }
    });

    it('records the size of the stylesheet as written', async () => {
      await transformStylesheet(
        '@import "./a.css";',
        containing,
        undefined,
        0,
        'App',
      );

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/app.component.ts', size: 18 },
      ]);
    });
  });

  it('works without a size map', async () => {
    const transform = createTransformStylesheet({ basePath, cacheDir });

    await expect(
      transform('.a{}', containing, undefined, 0, 'App'),
    ).resolves.toBe('.a{}');
  });

  describe('componentStyleSizes', () => {
    it('records the compiled size of each stylesheet, labeled like Angular', async () => {
      await transformStylesheet(
        '',
        containing,
        styleUrl('.a{color:red}'),
        0,
        'App',
      );
      // Inline styles have no file, so they're labeled with their component.
      await transformStylesheet('.é{}', containing, undefined, 1, 'App');

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/app.css', size: 13 },
        { label: 'src/app.component.ts', size: 5 },
      ]);
    });

    it('keeps the latest size when a stylesheet is recompiled', async () => {
      await transformStylesheet('', containing, styleUrl('.a{}'), 0, 'App');
      await transformStylesheet(
        '',
        containing,
        styleUrl('.a{color:red}'),
        0,
        'App',
      );
      // A call without a class name for a stylesheet already recorded doesn't
      // replace its size.
      await transformStylesheet('', containing, styleUrl(''), 0, undefined);

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/app.css', size: 13 },
      ]);
    });

    it('records a stylesheet first seen without a class name', async () => {
      await transformStylesheet('.a{}', containing, undefined, 0, undefined);

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/app.component.ts', size: 4 },
      ]);
    });

    it("forgets the stylesheets a recompiled component no longer has, and keeps other components'", async () => {
      const kept = path.join(basePath, 'src', 'other.component.ts');
      await transformStylesheet('', containing, styleUrl('.a{}'), 0, 'App');
      await transformStylesheet('.b{}', containing, undefined, 1, 'App');
      await transformStylesheet('.c{}', kept, undefined, 0, 'Other');

      // The component drops its styleUrl; the other file didn't change, so
      // Angular doesn't compile it again.
      transformStylesheet.startCompile(new Set([containing]));
      await transformStylesheet(
        '.b{color:red}',
        containing,
        undefined,
        0,
        'App',
      );
      await transformStylesheet(
        '.b{color:red}',
        containing,
        undefined,
        0,
        undefined,
      );

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/other.component.ts', size: 4 },
        { label: 'src/app.component.ts', size: 13 },
      ]);
    });

    it('forgets a recompiled component left with no stylesheets, which Angular hands over none for', async () => {
      const kept = path.join(basePath, 'src', 'other.component.ts');
      await transformStylesheet('', containing, styleUrl('.a{}'), 0, 'App');
      await transformStylesheet('.c{}', kept, undefined, 0, 'Other');

      transformStylesheet.startCompile(new Set([containing]));

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/other.component.ts', size: 4 },
      ]);
    });

    it('forgets a component\'s stylesheets when only its template changed, as when it drops a <link rel="stylesheet">', async () => {
      const kept = path.join(basePath, 'src', 'other.component.ts');
      const template = path.join(basePath, 'src', 'app.component.html');
      const linked = path.join(basePath, 'src', 'linked.css');
      fs.mkdirSync(path.dirname(linked), { recursive: true });
      fs.writeFileSync(linked, '.l{}');
      await transformStylesheet('', containing, linked, 0, 'App');
      await transformStylesheet('.c{}', kept, undefined, 0, 'Other');

      // The template no longer links the stylesheet; the component's own file
      // didn't change, so Angular hands over no stylesheet for it.
      transformStylesheet.startCompile(
        new Set([template]),
        new Map([
          [containing, [template, linked]],
          [kept, [path.join(basePath, 'src', 'other.component.html')]],
        ]),
      );

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/other.component.ts', size: 4 },
      ]);
    });

    it('forgets every size before a full compile, which compiles every component again', async () => {
      await transformStylesheet('.c{}', containing, undefined, 0, 'App');

      transformStylesheet.startCompile(undefined);

      expect(componentStyleSizes.size).toBe(0);
    });

    it('has nothing to forget without a size map', () => {
      const withoutSizes = createTransformStylesheet({ basePath, cacheDir });
      expect(() => {
        withoutSizes.startCompile(undefined);
      }).not.toThrow();
    });

    it("forgets a deleted component's stylesheets only", async () => {
      const kept = path.join(basePath, 'src', 'other.component.ts');
      await transformStylesheet('.a{}', containing, undefined, 0, 'App');
      await transformStylesheet('.b{}', containing, undefined, 1, 'App');
      await transformStylesheet('.c{}', kept, undefined, 0, 'Other');

      forgetComponentStyleSizes(componentStyleSizes, containing);

      expect([...componentStyleSizes.values()]).toEqual([
        { label: 'src/other.component.ts', size: 4 },
      ]);
    });
  });
});
