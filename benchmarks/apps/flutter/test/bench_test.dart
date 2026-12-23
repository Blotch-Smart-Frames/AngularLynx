import 'package:flutter_test/flutter_test.dart';
import 'package:launchperf_flutter/bench.dart';

void main() {
  group('PokedexBench.parse', () {
    test('reads the slices and when they start', () {
      final bench = PokedexBench.parse('pokedex?busy=100&from=launch')!;
      expect(bench.busy, 100);
      expect(bench.from, 'launch');
    });

    test('defaults to the markers alone, busy from fully drawn', () {
      final bench = PokedexBench.parse('pokedex')!;
      expect(bench.busy, 0);
      expect(bench.from, 'drawn');
    });

    test('reads a decimal busy as the other apps do', () {
      expect(PokedexBench.parse('pokedex?busy=100.0')!.busy, 100);
      expect(PokedexBench.parse('pokedex?busy=2.5')!.busy, 2.5);
    });

    test('takes no slices for a busy that is not a positive number', () {
      expect(PokedexBench.parse('pokedex?busy=-5')!.busy, 0);
      expect(PokedexBench.parse('pokedex?busy=lots')!.busy, 0);
      expect(PokedexBench.parse('pokedex?busy=Infinity')!.busy, 0);
      expect(PokedexBench.parse('pokedex?busy=NaN')!.busy, 0);
    });

    test('is null for any other screen', () {
      expect(PokedexBench.parse(''), isNull);
      expect(PokedexBench.parse('mount?kind=view&count=1500'), isNull);
    });
  });
}
