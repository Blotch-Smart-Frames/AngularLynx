// Its own file, so Favorites.instance is made fresh here: `flutter test` runs
// each file in its own isolate.
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:launchperf_flutter/data/favorites.dart';
import 'package:shared_preferences_platform_interface/in_memory_shared_preferences_async.dart';
import 'package:shared_preferences_platform_interface/shared_preferences_async_platform_interface.dart';
import 'package:shared_preferences_platform_interface/types.dart';

/// In-memory storage whose reads wait until [release] is called, so the test
/// can toggle while the first read is still pending.
final class _SlowReads extends InMemorySharedPreferencesAsync {
  _SlowReads(super.data) : super.withData();

  final _gate = Completer<void>();

  void release() => _gate.complete();

  @override
  Future<List<String>?> getStringList(String key, SharedPreferencesOptions options) async {
    await _gate.future;
    return super.getStringList(key, options);
  }
}

void main() {
  test('a stored id toggled on and off while the ids are read stays off', () async {
    final storage = _SlowReads({
      'favorites': ['1', '3'],
    });
    SharedPreferencesAsyncPlatform.instance = storage;

    final favorites = Favorites.instance;
    favorites.toggle('1');
    favorites.toggle('1');

    storage.release();
    await pumpEventQueue();

    expect(favorites.ids, ['3']);
    expect(await storage.getStringList('favorites', const SharedPreferencesOptions()), ['3']);
  });
}
