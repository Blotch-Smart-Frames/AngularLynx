import type React from 'react';
import { GetStartedBeam } from '../get-started';
import styles from './index.module.scss';
import { PixelBlast } from './pixel-blast';

export const Banner: React.FC = () => {
  return (
    <div className={styles['banner-frame']}>
      <p className={styles['banner-title']}>
        Start building with{' '}
        <span className={styles['angular-lynx-text']}>AngularLynx</span>
      </p>
      {/* State the project's maturity where people decide to try it: it
          ships, in apps people install from the stores (the showcase just
          above). */}
      <p className={styles['banner-desc']}>
        Built for Angular 22, fast on the phone, and already in production on
        the App Store and Google Play. Want something it doesn't do yet? Tell us
        on{' '}
        <a
          href="https://github.com/Blotch-Smart-Frames/AngularLynx/issues"
          target="_blank"
          rel="noreferrer"
        >
          GitHub
        </a>
        .
      </p>
      <GetStartedBeam>
        <a href="/guide/quick-start" className={styles['banner-btn']}>
          Get started
        </a>
      </GetStartedBeam>
      <PixelBlast />
    </div>
  );
};
