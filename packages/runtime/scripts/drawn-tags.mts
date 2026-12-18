/**
 * Writes drawn-tags.json, the tags the runtime draws as a Lynx element, each
 * with its element, from LYNX_DRAWN_TAGS and lynxElementOf
 * (src/lib/lynx-document/drawn-tags.ts), the one list of them. The package
 * exports it as `@blotch/angular-lynx/drawn-tags.json` for tools that run in
 * Node, which can't load the runtime's bundle, and the build plugin reports
 * every other tag from it. drawn-tags.test.ts fails when the file is stale.
 *
 * Run with `npm run generate:drawn-tags -w packages/runtime`.
 */
import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';

/**
 * The file's text: an object from each tag to its element, in tag order,
 * as oxfmt formats it.
 */
export const drawnTagsJson = (
  tags: Iterable<string>,
  elementOf: (tag: string) => string | undefined,
): string =>
  `${JSON.stringify(
    Object.fromEntries(
      [...tags].sort().map((tag) => [tag, elementOf(tag)] as const),
    ),
    null,
    2,
  )}\n`;

if (import.meta.main) {
  // The runtime's sources import each other without an extension, as its
  // bundler and Vitest resolve them; Node needs the `.ts`. They're ES
  // modules, which the package doesn't say (ng-packagr does, in dist).
  registerHooks({
    resolve: (specifier, context, nextResolve) => {
      const resolved = nextResolve(
        specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier)
          ? `${specifier}.ts`
          : specifier,
        context,
      );
      return resolved.url.endsWith('.ts')
        ? { ...resolved, format: 'module-typescript' }
        : resolved;
    },
  });
  const { LYNX_DRAWN_TAGS, lynxElementOf } =
    await import('../src/lib/lynx-document/drawn-tags.ts');
  writeFileSync(
    join(import.meta.dirname, '../drawn-tags.json'),
    drawnTagsJson(LYNX_DRAWN_TAGS, lynxElementOf),
  );
}
