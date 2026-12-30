import { BorderBeam } from 'border-beam';
import type { FC, ReactNode } from 'react';
import { BEAM_CSS } from '../border-beam/beam-css';
import styles from './index.module.scss';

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
