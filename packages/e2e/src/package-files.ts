/**
 * A compiled test: its JavaScript, source map or type declarations, which a
 * build that compiles the whole `src` folder writes beside the package's own
 * files. A test's TypeScript source (`*.test.ts`) isn't one: dolan ships its
 * components' tests as sources, for `dolan add` to copy into apps.
 */
const COMPILED_TEST = /\.(?:test|spec)\.(?:[cm]?js(?:\.map)?|d\.[cm]?ts)$/;

/**
 * The compiled tests among a tarball's files, which no app needs and a
 * package's `files` field should leave out.
 */
export const compiledTestFiles = (files: Iterable<string>): string[] =>
  [...files].filter((file) => COMPILED_TEST.test(file));
