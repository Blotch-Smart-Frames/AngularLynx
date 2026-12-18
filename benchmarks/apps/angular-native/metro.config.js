const { getDefaultConfig } = require('expo/metro-config');
const { withAngularNative } = require('@ng-native/metro/config.cjs');
const path = require('node:path');

// Registers the transformer that compiles Angular ahead of time, compiles each component's CSS
// into the sheet the engine reads, and adds the polyfills Angular needs before `@angular/core`
// is first evaluated. No options: the framework packages are ordinary dependencies here.
const config = withAngularNative(getDefaultConfig(__dirname));

// The rows screen's instrument, as Angular Native's canary adds it: a polyfill because it has to
// wrap `nativeFabricUIManager` before React Native's core loads the Fabric renderer, which copies
// the methods off it (see src/app/bench/instrument.js). Only in a rows build.
if ((process.env.EXPO_PUBLIC_BENCH_SCREEN || '').startsWith('rows')) {
  const polyfills = config.serializer.getPolyfills;
  config.serializer.getPolyfills = (options) => [
    ...polyfills(options),
    path.resolve(__dirname, 'src/app/bench/instrument.js'),
  ];
}

module.exports = config;
