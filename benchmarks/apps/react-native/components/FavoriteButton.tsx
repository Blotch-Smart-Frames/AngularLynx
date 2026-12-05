import { useFavoritesStore } from '@/store/favorites';
import { useCallback } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { Pressable } from 'react-native';
import { Colors } from '@/constants/colors';
import { SVGIcon } from './SVGIcon';
import HeartIcon from '@/assets/icons/heart.svg';
import HeartSolidIcon from '@/assets/icons/heart-solid.svg';

interface Props {
  name: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function FavoriteButton({ name, size = 20, style, testID }: Props) {
  const isFavorite = useFavoritesStore((state) => !!state.favorites[name]);
  const toggle = useFavoritesStore((state) => state.toggle);

  const onPress = useCallback(() => {
    toggle(name);
  }, [toggle, name]);

  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      style={style}
      testID={testID}
      accessibilityLabel={
        isFavorite ? 'Remove from favorites' : 'Add to favorites'
      }
    >
      <SVGIcon
        size={size}
        icon={isFavorite ? HeartSolidIcon : HeartIcon}
        color={isFavorite ? '#E53935' : Colors.textSecondary}
      />
    </Pressable>
  );
}
