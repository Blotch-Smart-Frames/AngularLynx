import type { FC } from 'react';
import styles from './index.module.scss';

type ProductionApp = {
  /** The app's name, as both stores list it. */
  name: string;
  /** Who makes it. */
  maker: string;
  /** What it does, in a line. */
  description: string;
  /** The app's icon, served from docs/public. */
  icon: string;
  appStore: string;
  googlePlay: string;
};

/**
 * Apps built with AngularLynx that people download from the stores today.
 * The live examples above show what it can draw; these show that it ships.
 *
 * To add yours, open a pull request (the section's "Add yours" link opens
 * this file in GitHub's editor, which forks the repository for you): an
 * entry here, once the app is live on both stores, and its icon at 192 px
 * in docs/public/showcase/.
 */
const apps: readonly ProductionApp[] = [
  {
    name: 'Blotch Console',
    maker: 'Blotch Smart Frames',
    // From its store listing.
    description:
      'The companion app for the Blotch Smart Frame, an e-ink display for the weather, your calendar, train times, headlines or a favorite picture.',
    icon: '/showcase/blotch-console.png',
    appStore: 'https://apps.apple.com/app/blotch-console/id6839806146',
    googlePlay:
      'https://play.google.com/store/apps/details?id=ink.blotch.console',
  },
];

/**
 * Where the "Add yours" link goes: this file in GitHub's editor, so a
 * developer who has shipped an app can propose an entry in one pull request.
 */
const addYourAppHref =
  'https://github.com/Blotch-Smart-Frames/AngularLynx/edit/master/packages/website/src/components/home-comps/in-production/index.tsx';

/**
 * The home page's last word before the call to start: AngularLynx apps in
 * production, on the App Store and Google Play, linked to their listings so
 * a reader can install one and judge it on their own phone.
 */
export const InProduction: FC = () => (
  <section className={styles['frame']} aria-labelledby="showcase-title">
    <h2 id="showcase-title" className={styles['title']}>
      Showcase
    </h2>
    <p className={styles['desc']}>
      Apps built with AngularLynx, live on the stores. Install one and try it on
      your phone.
    </p>
    <ul className={styles['apps']}>
      {apps.map((app) => (
        <li key={app.name} className={styles['app']}>
          {/* The name says what the icon shows, so the icon is decoration. */}
          <img className={styles['icon']} src={app.icon} alt="" />
          <div className={styles['body']}>
            <p className={styles['name']}>{app.name}</p>
            <p className={styles['maker']}>by {app.maker}</p>
            <p className={styles['about']}>{app.description}</p>
            <div className={styles['stores']}>
              <a
                href={app.appStore}
                target="_blank"
                rel="noreferrer"
                className={styles['store']}
                aria-label={`${app.name} on the App Store`}
              >
                <i className="fa-brands fa-apple" aria-hidden="true" />
                App Store
              </a>
              <a
                href={app.googlePlay}
                target="_blank"
                rel="noreferrer"
                className={styles['store']}
                aria-label={`${app.name} on Google Play`}
              >
                <i className="fa-brands fa-google-play" aria-hidden="true" />
                Google Play
              </a>
            </div>
          </div>
        </li>
      ))}
    </ul>
    <p className={styles['add']}>
      Shipped an app with AngularLynx?{' '}
      <a href={addYourAppHref} target="_blank" rel="noreferrer">
        Add yours to the showcase
      </a>{' '}
      with a pull request.
    </p>
  </section>
);
