import { Colors } from '../constants/colors';
import { useFavoritesStore } from '../store/favorites';
import { Icons, SVGIcon } from './SVGIcon';

interface Props {
  name: string;
  size?: number;
  className?: string;
}

export function FavoriteButton({ name, size = 20, className }: Props) {
  const isFavorite = useFavoritesStore((state) => !!state.favorites[name]);
  const toggle = useFavoritesStore((state) => state.toggle);

  return (
    // catchtap, not bindtap: inside a row, a tap on the heart mustn't also
    // reach the row and open the detail, as a nested Pressable keeps it in
    // React Native.
    <view
      className={className}
      hit-slop="8px"
      catchtap={() => toggle(name)}
      accessibility-element
      accessibility-label={
        isFavorite ? 'Remove from favorites' : 'Add to favorites'
      }
    >
      <SVGIcon
        size={size}
        icon={isFavorite ? Icons.heartSolid : Icons.heart}
        color={isFavorite ? '#E53935' : Colors.textSecondary}
      />
    </view>
  );
}
