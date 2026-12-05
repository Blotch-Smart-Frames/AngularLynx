import 'package:material_ui/material_ui.dart';

import '../data/favorites.dart';
import '../data/pokemon.dart';
import '../widgets/pokemon_list.dart';
import 'tabs.dart';

/// The Favorites tab: the same list, of the favorited ids, each row
/// fetching its detail for its name (the original's `favorites.tsx`).
class FavoritesScreen extends StatelessWidget {
  const FavoritesScreen({super.key});

  @override
  Widget build(BuildContext context) => TabScreenFrame(
    child: ListenableBuilder(
      listenable: Favorites.instance,
      builder: (context, _) => PokemonList(
        data: [for (final id in Favorites.instance.ids) Pokemon.fromId(id)],
        headerText: 'Favorites',
        emptyState: ListEmptyState.empty,
        emptyMessage: 'No favorite Pokémon saved',
      ),
    ),
  );
}
