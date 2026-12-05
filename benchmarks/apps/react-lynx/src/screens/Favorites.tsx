import { useMemo } from '@lynx-js/react';
import { useShallow } from 'zustand/react/shallow';

import ListEmpty from '../components/ListEmpty';
import PokemonList from '../components/PokemonList';
import TabScreenFrame from '../components/TabScreenFrame';
import { pokemonFromId } from '../lib/mappers/pokemon';
import { useFavoritesStore } from '../store/favorites';

export default function Favorites() {
  const favoriteIds = useFavoritesStore(
    useShallow((state) => Object.keys(state.favorites)),
  );
  const favoritePokemon = useMemo(
    () => favoriteIds.map(pokemonFromId),
    [favoriteIds],
  );

  return (
    <TabScreenFrame>
      <PokemonList
        data={favoritePokemon}
        headerText="Favorites"
        ListEmptyComponent={
          <ListEmpty
            isLoading={false}
            isError={false}
            emptyMessage="No favorite Pokémon saved"
          />
        }
      />
    </TabScreenFrame>
  );
}
