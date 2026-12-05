// Its own file, so Favorites.instance is made fresh here: `flutter test` runs
// each file in its own isolate.
import 'package:flutter_test/flutter_test.dart';
import 'package:launchperf_flutter/data/favorites.dart';
import 'package:shared_preferences_platform_interface/in_memory_shared_preferences_async.dart';
import 'package:shared_preferences_platform_interface/shared_preferences_async_platform_interface.dart';
import 'package:shared_preferences_platform_interface/types.dart';

void main() {
  test('a stored value that can\'t be read as ids is replaced by the next toggle', () async {
    // A string where the list should be: getStringList throws on it.
    final storage = InMemorySharedPreferencesAsync.withData({'favorites': 'not a list'});
    SharedPreferencesAsyncPlatform.instance = storage;

    final favorites = Favorites.instance;
    await pumpEventQueue();
    favorites.toggle('7');
    await pumpEventQueue();

    expect(favorites.ids, ['7']);
    expect(await storage.getStringList('favorites', const SharedPreferencesOptions()), ['7']);
  });
}
