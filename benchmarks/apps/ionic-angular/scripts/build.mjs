// Builds the web app for release with the benchmark's build-time settings, and copies it into the
// iOS project (`cap sync ios`), ready for Xcode, or with `android` the Android one, for Gradle:
//
//   FIXTURE_ORIGIN=http://192.168.1.231:8787 BENCH_SCREEN='mount?kind=view&count=1500' \
//     node scripts/build.mjs
//
// Both are inlined into the bundle with `ng build --define`, as Expo inlines EXPO_PUBLIC_*
// variables. A launch can name another screen (src/app/data/config.ts); the built one is for the
// launches that name none, such as a launch from the home screen.
import { execFileSync } from 'node:child_process';

const define = (name) =>
  `${name}=${JSON.stringify(process.env[name.slice(2, -2)] ?? '')}`;
const run = (command, args) =>
  execFileSync(command, args, { stdio: 'inherit' });

run('npx', [
  'ng',
  'build',
  '--configuration',
  'production',
  '--define',
  define('__FIXTURE_ORIGIN__'),
  '--define',
  define('__BENCH_SCREEN__'),
]);
run('npx', ['cap', 'sync', process.argv[2] ?? 'ios']);
