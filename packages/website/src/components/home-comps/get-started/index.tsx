import { BorderBeam } from 'border-beam';
import type { FC, ReactNode } from 'react';
import styles from './index.module.scss';

/**
 * What the stylesheet can't say, as the beam names these after an id of its
 * own (`{id}`): where the light is on its way round, and how to hold it still
 * for a reader who prefers reduced motion, which the package doesn't.
 */
const BEAM_CSS = `
[data-beam="{id}"] { --beam-angle: var(--beam-angle-{id}); }
@media (prefers-reduced-motion: reduce) {
  [data-beam="{id}"][data-active] {
    --beam-opacity-{id}: 1;
    --beam-angle-{id}: 150deg;
    animation: none;
  }
}`;

/**
 * The look of the page's "Get started" links, in the hero and in the closing
 * banner: put round the link, it lights its border with libraries.dev's beam
 * in AngularLynx's colors, and turns the light up on hover.
 */
export const GetStartedBeam: FC<{ readonly children: ReactNode }> = ({
  children,
}) => (
  <BorderBeam
    size="sm"
    // The button is dark in both of the site's themes, so its beam is the one
    // for a dark surface in both.
    theme="dark"
    // Its hue drifts by 30° otherwise, out of the brand's colors.
    staticColors
    borderRadius={999}
    className={styles['beam']}
    css={BEAM_CSS}
  >
    {children}
  </BorderBeam>
);
