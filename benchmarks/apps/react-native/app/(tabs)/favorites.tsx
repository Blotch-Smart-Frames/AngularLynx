import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import PokemonList from '@/components/PokemonList';
import ListEmpty from '@/components/ListEmpty';
import TabScreenFrame from '@/components/TabScreenFrame';
import { useFavoritesStore } from '@/store/favorites';
import { pokemonFromId } from '@/lib/mappers/pokemon';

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
