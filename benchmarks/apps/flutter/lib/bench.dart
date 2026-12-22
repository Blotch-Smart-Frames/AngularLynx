// The busy Pokédex (SPEC.md, "Busy Pokédex"): what a `pokedex` screen asks
// of the Pokédex, the row marker, and the busy slices.

import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'config.dart';

/// The row marker: a 1pt strip down each row of the Pokédex on a `pokedex`
/// launch, the color the benchmark's probe looks for to tell a drawn row from
/// a blank one (SPEC.md, "Blank"). Near enough to white not to show. Flutter
/// paints it into its own Metal layer with the rest of the row, so the probe,
/// which reads UIKit's layers, can't see it here: it's drawn so the rows are
/// the same as the other apps'.
const sentinelRow = Color(0xFFFEFEFD);

/// What a `pokedex` screen, such as `pokedex?busy=100&from=launch`, asks of
/// the Pokédex. Every row draws the row marker on such a launch (`pokedex`
/// alone does only that), and [busy] is the length of each busy slice of
/// Dart's UI thread, in ms (0 for none), from [from]: `drawn`, once the
/// Pokédex is fully drawn, or `launch`, before the app runs.
class PokedexBench {
  const PokedexBench({required this.busy, required this.from});

  final double busy;
  final String from;

  /// The screen's, or null for any other screen.
  static PokedexBench? parse(String screen) {
    final uri = Uri.tryParse(screen.replaceFirst(RegExp('^/+'), ''));
    if (uri == null || uri.path != 'pokedex') return null;
    // A number as the other apps read it (`Number(…)`), so `busy=100.0` or
    // `busy=2.5` asks every app for the same slices; anything that isn't a
    // positive finite number is none, so a slice can't run forever.
    final busy = double.tryParse(uri.queryParameters['busy'] ?? '') ?? 0;
    return PokedexBench(
      busy: busy.isFinite && busy > 0 ? busy : 0,
      from: uri.queryParameters['from'] == 'launch' ? 'launch' : 'drawn',
    );
  }
}

/// The busy Pokédex this launch asked for (the launch's screen, or the
/// build's: `benchScreen`), or null.
final PokedexBench? pokedexBench = PokedexBench.parse(benchScreen);

var _busySlices = false;

/// The busy Pokédex's load: from now until the process ends, slices of [ms]
/// milliseconds of the thread doing nothing else, each started by a timer, so
/// whatever was waiting runs between two (a frame, a response, a touch).
/// Here that's Dart's UI thread, which Flutter runs on iOS's main thread: the
/// thread UIKit delivers touches on, and Flutter builds and lays out each
/// frame on, so a busy Flutter app can't draw a new frame of the list until
/// a slice ends. Once per process. [now] runs the first slice before
/// returning, for a launch busy from the start; otherwise it waits for the
/// thread's next turn.
void startBusy(double ms, {bool now = false}) {
  if (_busySlices || ms <= 0) return;
  _busySlices = true;
  void slice() {
    final watch = Stopwatch()..start();
    while (watch.elapsedMicroseconds < ms * 1000) {
      // Busy on purpose.
    }
    Timer.run(slice);
  }

  if (now) {
    slice();
  } else {
    Timer.run(slice);
  }
}
