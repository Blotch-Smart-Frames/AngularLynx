/// <reference types="node" />
// Not copied into apps, unlike tailwind-plugin.test.ts, which covers the
// plugin there: this runs Tailwind's own build, through Node and postcss, which
// an app's `ng test` can't count on. It checks the classes the plugin's colors
// make, with the Lynx preset, as an app's build does.
import { createRequire } from 'node:module';
import preset from '@lynx-js/tailwind-preset';
import tailwindcss from 'tailwindcss';
import { describe, expect, it } from 'vitest';

import { blotchPlugin } from './tailwind-plugin';

/**
 * The part of postcss these tests use.
 */
type PostCss = (plugins: unknown[]) => {
  process: (
    css: string,
    options: { from: undefined },
  ) => Promise<{ css: string }>;
};

// postcss runs Tailwind. It's Tailwind's own dependency, so it's loaded from
// there rather than added to this package.
const postcss = createRequire(
  createRequire(import.meta.url).resolve('tailwindcss'),
)('postcss') as PostCss;

/**
 * Compiles `classes` with Tailwind, the Lynx preset and the plugin, as an
 * app's build does, and returns the CSS.
 */
const compile = async (classes: string): Promise<string> => {
  const result = await postcss([
    tailwindcss({
      content: [{ raw: classes, extension: 'html' }],
      presets: [preset],
      plugins: [blotchPlugin],
    }),
  ]).process('@tailwind utilities;', { from: undefined });
  return result.css;
};

describe('blotchPlugin radii in a Tailwind build', () => {
  it('steps every corner class the components use from --radius', async () => {
    // One variable makes the whole app rounder or squarer: without the
    // plugin's steps, rounded-xl and up are Tailwind's fixed rem sizes.
    const css = await compile(
      'rounded-sm rounded-md rounded-lg rounded-xl rounded-2xl rounded-3xl rounded-t-2xl',
    );

    expect(css).toContain('border-radius: calc(var(--radius) - 4px)');
    expect(css).toContain('border-radius: calc(var(--radius) - 2px)');
    expect(css).toContain('border-radius: var(--radius)');
    expect(css).toContain('border-radius: calc(var(--radius) + 4px)');
    expect(css).toContain('border-radius: calc(var(--radius) + 8px)');
    expect(css).toContain('border-radius: calc(var(--radius) + 12px)');
    // A sheet rounds its top corners only.
    expect(css).toContain('border-top-left-radius: calc(var(--radius) + 8px)');
  });
});

describe('blotchPlugin colors in a Tailwind build', () => {
  it('keeps plain color classes on the complete color', async () => {
    const css = await compile('bg-primary text-foreground border-border');

    expect(css).toContain('background-color: var(--primary)');
    expect(css).toContain('color: var(--foreground)');
    expect(css).toContain('border-color: var(--border)');
    // No class reads the channels, so a theme without them still draws.
    expect(css).not.toContain('-rgb');
  });

  it('turns opacity modifiers into rgba() over the channels', async () => {
    const css = await compile(
      'bg-primary/50 text-foreground/70 border-border/60 bg-destructive/10 bg-chart-1/[.35]',
    );

    expect(css).toContain('background-color: rgba(var(--primary-rgb), 0.5)');
    expect(css).toContain('color: rgba(var(--foreground-rgb), 0.7)');
    expect(css).toContain('border-color: rgba(var(--border-rgb), 0.6)');
    expect(css).toContain(
      'background-color: rgba(var(--destructive-rgb), 0.1)',
    );
    expect(css).toContain('background-color: rgba(var(--chart-1-rgb), .35)');
  });

  it('gives every mapped color a modifier, except the translucent destructive-subtle and glass-dim', async () => {
    const names = [
      'background',
      'foreground',
      'card',
      'card-foreground',
      'primary',
      'primary-foreground',
      'secondary',
      'secondary-foreground',
      'muted',
      'muted-foreground',
      'accent',
      'accent-foreground',
      'destructive',
      'destructive-foreground',
      'border',
      'input',
      'ring',
      'chart-1',
      'chart-2',
      'chart-3',
      'chart-4',
      'chart-5',
      'glass-tint',
      'glass-tint-foreground',
      'glass-foreground',
      'glass-muted-foreground',
      'glass-clear-foreground',
    ];
    const css = await compile(
      [
        ...names.map((name) => `bg-${name}/50`),
        'bg-destructive-subtle/50',
        'bg-glass-dim/50',
      ].join(' '),
    );

    for (const name of names) {
      expect(css).toContain(`rgba(var(--${name}-rgb), 0.5)`);
    }
    // Tailwind can't add alpha to a complete color, so it makes no class.
    expect(css).not.toContain('destructive-subtle');
    expect(css).not.toContain('glass-dim');
  });
});

/**
 * Compiles `classes` with Tailwind's base layer and utilities, as an app's
 * stylesheet does, and returns the CSS.
 */
const compileWithBase = async (classes: string): Promise<string> => {
  const result = await postcss([
    tailwindcss({
      content: [{ raw: classes, extension: 'html' }],
      presets: [preset],
      plugins: [blotchPlugin],
    }),
  ]).process('@tailwind base;\n@tailwind utilities;', { from: undefined });
  return result.css;
};

/**
 * The selectors of the rule that gives `border-color: var(--border)`.
 */
const borderColorSelectors = (css: string): string[] => {
  const match = /([^{}]+)\{\s*border-color:\s*var\(--border\)\s*;?\s*\}/.exec(
    css,
  );
  return (match?.[1] ?? '').split(',').map((selector) => selector.trim());
};

describe('blotchPlugin border color in a Tailwind build', () => {
  it('gives the border color only to the border-width classes an app uses', async () => {
    // Every element with a border color, border or not, keeps about 1.3 KB
    // of native memory for it on iOS (#957), so `p-4` gets none.
    const css = await compileWithBase(
      'border border-t-2 border-x-4 border-[1.5px] dark:border p-4',
    );

    expect(borderColorSelectors(css).sort()).toEqual(
      [
        '.border',
        '.border-t-2',
        '.border-x-4',
        String.raw`.border-\[1\.5px\]`,
        String.raw`.dark\:border`,
      ].sort(),
    );
    expect(css).not.toMatch(/\*[^{]*\{[^}]*border-color/);
  });

  it('lets a color class win over the default', async () => {
    const css = await compileWithBase('border border-primary');

    // Both are one class, so the later rule wins.
    expect(css.indexOf('border-color: var(--border)')).toBeLessThan(
      css.indexOf('.border-primary'),
    );
    expect(css.indexOf('.border-primary')).toBeGreaterThan(-1);
  });

  it('writes no border color when no element has a border', async () => {
    const css = await compileWithBase('p-4 bg-primary');

    expect(css).not.toContain('var(--border)');
  });

  it("leaves Tailwind's class order alone", () => {
    // A base-layer rule naming `.border` would make oxfmt's class sorter,
    // which reads this order, put `border` before every other class.
    const tailwindRequire = createRequire(
      createRequire(import.meta.url).resolve('tailwindcss'),
    );
    const { createContext } = tailwindRequire('./lib/setupContextUtils') as {
      createContext: (config: unknown) => {
        getClassOrder: (classes: string[]) => [string, bigint | null][];
      };
    };
    const resolveConfig = tailwindRequire('../resolveConfig') as (
      config: unknown,
    ) => unknown;
    const order = new Map(
      createContext(
        resolveConfig({
          content: [],
          presets: [preset],
          plugins: [blotchPlugin],
        }),
      ).getClassOrder(['border', 'rounded-lg', 'p-4']),
    );

    // Tailwind 3 sorts the radius utilities before the width ones.
    expect(order.get('border')!).toBeGreaterThan(order.get('rounded-lg')!);
  });
});
