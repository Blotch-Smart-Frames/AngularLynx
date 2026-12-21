import { runOnBackground, useContext, useMainThreadRef } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';

import { Colors } from '../constants/colors';
import { HandlerContext } from '../lib/bench';
import { useFavoritesStore } from '../store/favorites';
import { Icons, SVGIcon, svgContent } from './SVGIcon';

interface Props {
  name: string;
  size?: number;
  className?: string;
}

const FAVORITE_COLOR = '#E53935';
const ADD_LABEL = 'Add to favorites';
const REMOVE_LABEL = 'Remove from favorites';

export function FavoriteButton(props: Props) {
  // The first-tap benchmark taps this heart, so it's the one the Pokédex's
  // main-thread build changes (HandlerContext).
  return useContext(HandlerContext) === 'main-thread' ? (
    <MainThreadFavoriteButton {...props} />
  ) : (
    <DefaultFavoriteButton {...props} />
  );
}

/** ReactLynx's default: catchtap runs on the background thread, toggles the store, and React's commit reaches the main thread as a patch. */
function DefaultFavoriteButton({ name, size = 20, className }: Props) {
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
      accessibility-label={isFavorite ? REMOVE_LABEL : ADD_LABEL}
    >
      <SVGIcon
        size={size}
        icon={isFavorite ? Icons.heartSolid : Icons.heart}
        color={isFavorite ? FAVORITE_COLOR : Colors.textSecondary}
      />
    </view>
  );
}

/**
 * The main thread's way, as the tap screen's (screens/BenchTap.tsx): the
 * 'main thread' function swaps the heart's label and icon on the elements
 * itself, so the tap is answered without waiting for the background thread,
 * which is still loading at launch when the first tap comes. It then saves
 * what it drew on the background thread (setFavorite, not toggle: at launch
 * the heart can still say "Add" for a favorite the background has loaded,
 * and a toggle would remove it); React's commit then sets the label and icon
 * the function already set.
 */
function MainThreadFavoriteButton({ name, size = 20, className }: Props) {
  const isFavorite = useFavoritesStore((state) => !!state.favorites[name]);
  const setFavorite = useFavoritesStore((state) => state.setFavorite);
  const button = useMainThreadRef<MainThread.Element>(null);
  const icon = useMainThreadRef<MainThread.Element>(null);
  const heart = svgContent(Icons.heart, Colors.textSecondary);
  const heartSolid = svgContent(Icons.heartSolid, FAVORITE_COLOR);

  const onTap = () => {
    'main thread';
    // The label on screen says which the heart is: the main thread's store
    // never reads the saved favorites (store/storage.ts), and the
    // background's commit may not have come since the last tap.
    const adding =
      button.current?.getAttribute('accessibility-label') !== REMOVE_LABEL;
    button.current?.setAttribute(
      'accessibility-label',
      adding ? REMOVE_LABEL : ADD_LABEL,
    );
    icon.current?.setAttribute('content', adding ? heartSolid : heart);
    runOnBackground(setFavorite)(name, adding);
  };

  return (
    // main-thread:catchtap, for the reason the default's is a catchtap.
    <view
      className={className}
      hit-slop="8px"
      main-thread:ref={button}
      main-thread:catchtap={onTap}
      accessibility-element
      accessibility-label={isFavorite ? REMOVE_LABEL : ADD_LABEL}
    >
      <svg
        main-thread:ref={icon}
        content={isFavorite ? heartSolid : heart}
        style={{ width: `${size}px`, height: `${size}px` }}
      />
    </view>
  );
}
