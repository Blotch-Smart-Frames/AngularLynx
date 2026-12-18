import { defineConfig } from '@rslib/core';

export default defineConfig({
  lib: [
    {
      format: 'esm',
      syntax: 'es2022',
      dts: true,
      // The package is ESM, so under `node16`/`nodenext` module resolution
      // TypeScript requires relative imports in the emitted .d.ts files to
      // carry their `.js` extension. Without it, a lynx.config.ts
      // type-checked with that resolution loses the plugin's types (found by
      // @arethetypeswrong/cli in the E2E package checks).
      redirect: { dts: { extension: true } },
    },
  ],
  source: {
    entry: {
      'loaders/ignore-css-loader': './src/loaders/ignore-css-loader.ts',
      polyfills: './src/polyfills.js',
      // What the `intl` option's generated module runs after FormatJS's
      // polyfills (see src/intl/apply-intl.ts).
      'intl-runtime': './src/intl/runtime.ts',
      index: './src/index.ts',
      // The build's CSS lowering as PostCSS plugins, for a project that runs
      // it without building (see src/postcss.ts).
      postcss: './src/postcss.ts',
      // What the unit-test builder in @blotch/angular-lynx-build adds to
      // Angular's test build for the testing library's background realm.
      'unit-test': './src/unit-test.ts',
      // The logic of the hot update clients, which entry.ts adds to apps'
      // development bundles (see src/client/). Their wiring is copied below.
      'client/background-hot-updates': './src/client/background-hot-updates.ts',
      'client/main-thread-hot-updates':
        './src/client/main-thread-hot-updates.ts',
      'client/css-hot-update': './src/client/css-hot-update.ts',
    },
  },
  output: {
    // Every dependency and peer stays external, as by default, except the
    // runtime. The plugin peers on @blotch/angular-lynx at exactly its own
    // version, but it imports nothing of the runtime's code: only
    // drawn-tags.json (src/drawn-tags.ts), which must be bundled. Left
    // external, Node refuses the JSON import, which has no `type: 'json'`
    // attribute, and every build that loads the plugin fails.
    autoExternal: { exclude: ['@blotch/angular-lynx'] },
    // typescript must not be bundled into the ESM output — TypeScript's CJS code
    // uses __filename which is unavailable in ES module scope. It is loaded at
    // runtime from the installed package instead.
    externals: { typescript: 'typescript' },
    // Stylesheets the plugin adds to apps' bundles, copied as they are: they
    // go through the app's own CSS pipeline, not this library's.
    copy: [
      { from: './src/styles', to: 'styles' },
      // The ES built-ins the build imports into the modules that name them
      // (src/es-builtins.ts), as the ES modules they are: one bundle would
      // carry them all.
      { from: './src/es-builtins', to: 'es-builtins' },
      // The hot update clients' wiring, which only the app's development
      // build can compile (see each file).
      {
        from: './src/client/*.{js,cjs}',
        to: 'client/[name][ext]',
      },
    ],
  },
});
