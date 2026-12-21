// Build-time settings (README.md, "Build-time settings"), compiled into the
// app with `--dart-define`, as the other apps inline theirs when they bundle,
// and the benchmark screen a launch can choose instead.

import 'startup.dart';

/// The fixture server (`benchmarks/fixtures/server.mjs`). The Simulator
/// reaches the Mac at localhost; a phone build gets the Mac's LAN address.
const fixtureOrigin = String.fromEnvironment('FIXTURE_ORIGIN', defaultValue: 'http://localhost:8787');

/// A benchmark screen to open on at launch instead of the tabs, such as
/// `mount?kind=view&count=1500` (SPEC.md, "Benchmark screens"). Empty for the
/// Pokédex. The launch's comes first: ios_session.py launches the app with
/// BENCH_SCREEN in its environment, so one build opens on every screen
/// (`AppStartup.launchBenchScreen`). Without it, the build's
/// (`--dart-define=BENCH_SCREEN`), for the harnesses that launch the app with
/// nothing to say which (Instruments, Android).
final String benchScreen = switch (AppStartup.launchBenchScreen()) {
  '' => const String.fromEnvironment('BENCH_SCREEN'),
  final screen => screen,
};

const api = '$fixtureOrigin/api/v2';
const sprites = '$fixtureOrigin/sprites/pokemon';

/// The list loads 50 Pokémon a page, as the original's `usePokemonList`.
const pageSize = 50;
