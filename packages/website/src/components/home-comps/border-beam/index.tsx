import { BorderBeam as Beam } from 'border-beam';
import type { FC } from 'react';
import { BEAM_CSS } from './beam-css';
import styles from './index.module.scss';

type BorderBeamProps = {
  /** Seconds the light takes to go round. */
  readonly duration: number;
  /** The frame's corner radius, inside its border. */
  readonly radius: number;
  /** Whether it's lit. It fades in and out as this changes. */
  readonly active?: boolean;
  /** For a frame that's dark in both of the site's themes. */
  readonly onDark?: boolean;
};

/**
 * libraries.dev's border beam, in AngularLynx's colors, over the frame it's
 * put in: a card, the phone or a column of a table.
 *
 * The package means its beam to go round what it lights. This one has nothing
 * in it, and covers its parent instead: the light's position is a property
 * that everything inside a beam inherits, so a beam round the phone would have
 * the browser restyle the whole app in it on every frame. The package stops
 * it while it's off screen.
 */
export const BorderBeam: FC<BorderBeamProps> = ({
  duration,
  radius,
  active,
  onDark,
}) => (
  <Beam
    // The beam for a card. Its colors and how strong they are come from the
    // stylesheet, for both themes, so which theme it's given doesn't matter.
    size="md"
    theme="dark"
    // Its hue drifts by 30° otherwise, out of the brand's colors.
    staticColors
    duration={duration}
    borderRadius={radius}
    active={active}
    className={[styles['frame'], onDark && styles['on-dark']]
      .filter(Boolean)
      .join(' ')}
    css={BEAM_CSS}
    aria-hidden="true"
  >
    {null}
  </Beam>
);
