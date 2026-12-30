import {
  type CSSProperties,
  type FC,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { BoxBackdrop } from './box-backdrop';
import styles from './index.module.scss';

/**
 * How much a feature sells AngularLynx, which sets its bubble's size: large
 * for a reason to pick it on its own, medium for what people check it has,
 * and small for what they'd expect, or what supports something bigger.
 */
type Size = 'large' | 'medium' | 'small';

type Feature = { label: string; link: string; size: Size };

/**
 * One bubble per feature, each linking to the page that teaches it, in small
 * clouds with a title each: one cloud of them all is too much to read through
 * on a phone. Within each group the sizes and the labels' lengths are
 * interleaved, so the large bubbles spread over it and no row is all long or
 * all short.
 *
 * A bubble is for a feature someone would pick AngularLynx for, not for each
 * option or helper: the feature-cloud skill (.claude/skills/feature-cloud)
 * says what earns one, and how to size, word and place it.
 */
const groups: { title: string; features: Feature[] }[] = [
  {
    title: 'Angular, as you know it',
    features: [
      { label: 'Signals', link: '/guide/concepts/signals', size: 'medium' },
      { label: '@defer', link: '/guide/defer', size: 'small' },
      {
        label: 'Share code with web',
        link: '/guide/sharing-code',
        size: 'large',
      },
      { label: 'Routing', link: '/guide/routing/', size: 'medium' },
      { label: 'HTTP', link: '/guide/http', size: 'small' },
      { label: 'Forms', link: '/guide/forms', size: 'medium' },
      { label: 'i18n', link: '/guide/i18n/', size: 'small' },
      {
        label: 'WebSockets',
        link: '/guide/http#real-time-with-websockets',
        size: 'small',
      },
    ],
  },
  {
    title: 'Native UI',
    features: [
      { label: 'UI components', link: '/dolan/', size: 'large' },
      { label: 'Charts', link: '/dolan/chart', size: 'medium' },
      {
        label: 'Haptics',
        link: '/api/angular-lynx/device/haptics',
        size: 'small',
      },
      { label: 'Liquid Glass', link: '/dolan/glass', size: 'large' },
      { label: 'Gestures', link: '/guide/gestures/', size: 'medium' },
      {
        label: 'Pull to refresh',
        link: '/api/elements/refresh',
        size: 'small',
      },
      {
        label: 'Stack navigation',
        link: '/guide/routing/stack',
        size: 'large',
      },
      { label: 'Dynamic color', link: '/dolan/dynamic-color', size: 'medium' },
      { label: 'Overlays', link: '/guide/overlays', size: 'small' },
      { label: 'Native tabs', link: '/guide/routing/tabs', size: 'large' },
      { label: 'Virtual lists', link: '/api/elements/list', size: 'medium' },
      {
        label: 'Splash screen',
        link: '/api/angular-lynx/host/splash-screen',
        size: 'small',
      },
      { label: 'Animations', link: '/guide/animations/', size: 'large' },
      { label: 'Accessibility', link: '/guide/accessibility', size: 'medium' },
      { label: 'Custom fonts', link: '/guide/custom-fonts/', size: 'small' },
      { label: 'Canvas & WebGL', link: '/guide/canvas/', size: 'medium' },
      { label: '3D with three.js', link: '/guide/canvas/3d', size: 'large' },
      { label: 'CSS Modules', link: '/guide/css-modules', size: 'small' },
      { label: 'Tailwind CSS', link: '/guide/tailwindcss', size: 'medium' },
      { label: 'Dark mode', link: '/guide/dark-mode', size: 'medium' },
    ],
  },
  {
    title: 'Phone features',
    features: [
      {
        label: 'Push notifications',
        link: '/api/angular-lynx/device/push-notifications',
        size: 'large',
      },
      {
        label: 'Audio',
        link: '/api/angular-lynx/hardware/audio-player',
        size: 'small',
      },
      { label: 'Camera & photos', link: '/guide/image-picker', size: 'medium' },
      {
        label: 'Biometrics',
        link: '/api/angular-lynx/hardware/biometrics',
        size: 'medium',
      },
      { label: 'Share sheet', link: '/guide/share', size: 'small' },
      {
        label: 'Home Screen widgets',
        link: '/api/angular-lynx/device/widgets',
        size: 'large',
      },
      { label: 'NFC', link: '/api/angular-lynx/hardware/nfc', size: 'medium' },
      {
        label: 'Barcode scanner',
        link: '/api/angular-lynx/hardware/barcode-scanner',
        size: 'small',
      },
      {
        label: 'Geolocation',
        link: '/api/angular-lynx/hardware/geolocation',
        size: 'medium',
      },
      { label: 'Maps', link: '/api/elements/map-view', size: 'medium' },
      {
        label: 'Live activities',
        link: '/api/angular-lynx/device/live-activities',
        size: 'large',
      },
      {
        label: 'Motion & steps',
        link: '/api/angular-lynx/hardware/motion',
        size: 'small',
      },
      {
        label: 'Bluetooth',
        link: '/api/angular-lynx/hardware/bluetooth',
        size: 'medium',
      },
      { label: 'Deep links', link: '/guide/deep-links', size: 'medium' },
      { label: 'App shortcuts', link: '/guide/shortcuts', size: 'small' },
      {
        label: 'Watch apps',
        link: '/guide/native-apps/watch-app',
        size: 'medium',
      },
      {
        label: 'Background refresh',
        link: '/api/angular-lynx/device/background-refresh',
        size: 'medium',
      },
      { label: 'Storage', link: '/guide/persistent-storage', size: 'small' },
      {
        label: 'iCloud & Drive sync',
        link: '/api/angular-lynx/synced-storage',
        size: 'medium',
      },
      {
        label: 'Achievements',
        link: '/api/angular-lynx/accounts/games',
        size: 'medium',
      },
      {
        label: 'Weather',
        link: '/api/angular-lynx/device/weather',
        size: 'medium',
      },
    ],
  },
  {
    title: "People's data",
    features: [
      {
        label: 'Photo albums',
        link: '/api/angular-lynx/media/photo-albums',
        size: 'small',
      },
      {
        label: 'Health data',
        link: '/api/angular-lynx/media/health',
        size: 'medium',
      },
      {
        label: 'Contacts',
        link: '/api/angular-lynx/media/contacts',
        size: 'small',
      },
      {
        label: 'Calendar events',
        link: '/api/angular-lynx/media/calendar',
        size: 'small',
      },
      {
        label: 'Now playing',
        link: '/api/angular-lynx/media/now-playing',
        size: 'small',
      },
      {
        label: 'Reminders',
        link: '/api/angular-lynx/media/reminders',
        size: 'small',
      },
      {
        label: 'Apple Home',
        link: '/api/angular-lynx/media/apple-home',
        size: 'small',
      },
    ],
  },
  {
    title: 'Sign-in and payments',
    features: [
      {
        label: 'In-app purchases',
        link: '/api/angular-lynx/accounts/purchases',
        size: 'large',
      },
      {
        label: 'Sign in with Apple',
        link: '/api/angular-lynx/accounts/apple-sign-in',
        size: 'medium',
      },
      {
        label: 'Wallet passes',
        link: '/api/angular-lynx/accounts/wallet-passes',
        size: 'medium',
      },
      {
        label: 'Apple & Google Pay',
        link: '/api/angular-lynx/accounts/pay',
        size: 'medium',
      },
      {
        label: 'Google Sign-In',
        link: '/api/angular-lynx/accounts/google-sign-in',
        size: 'medium',
      },
    ],
  },
  {
    title: 'Build, test and ship',
    features: [
      {
        label: 'Main-thread scripts',
        link: '/guide/main-thread/',
        size: 'medium',
      },
      {
        label: 'Live reload on device',
        link: '/guide/native-apps/devices#develop-in-the-real-app-with-ng-serve',
        size: 'large',
      },
      { label: 'Debugging', link: '/guide/debugging', size: 'small' },
      {
        label: 'Native plugins',
        link: '/guide/native-plugins/',
        size: 'medium',
      },
      { label: 'iOS & Android', link: '/guide/native-apps', size: 'large' },
      { label: 'Testing', link: '/guide/testing/', size: 'medium' },
      { label: 'App Store', link: '/guide/publishing', size: 'large' },
      {
        label: 'Embed in a native app',
        link: '/guide/embedding/',
        size: 'medium',
      },
    ],
  },
];

/**
 * Each bubble leans a few degrees, alternating sides, as if dropped into
 * place. Fixed tables rather than random values so the server and the client
 * render the same markup, and so the cloud looks the same on every visit.
 */
const tilts = [-6, 4, -3, 7, -5, 2, 6, -4, 3, -7, 5, -2];

/**
 * A little unevenness in the stagger (in milliseconds) keeps the pop-in from
 * reading as a metronome.
 */
const jitters = [0, 40, -30, 20, -10, 50, -40, 10, 30, -20, 0, 25];

/**
 * The gap between one bubble's pop and the next (in milliseconds). Each new
 * feature would otherwise push the last bubble's pop later, so the whole
 * cloud shares a fixed budget, and the gap only shrinks below 45ms once the
 * list is long enough to need it.
 */
const stagger = Math.min(
  45,
  1600 / groups.reduce((count, { features }) => count + features.length, 0),
);

/**
 * How many bubbles come before each group's, so that the pop runs on from one
 * group to the next.
 */
const firsts = groups.map((_, index) =>
  groups
    .slice(0, index)
    .reduce((count, { features }) => count + features.length, 0),
);

/**
 * 'still': drawn in place, as the server renders it and as readers who prefer
 * reduced motion see it. 'armed': scaled to nothing, waiting below the fold.
 * 'in': popping up one after another, as the reader scrolls to it.
 */
type Phase = 'still' | 'armed' | 'in';

const Bubble: FC<{ feature: Feature; index: number }> = ({
  feature,
  index,
}) => (
  <li
    className={`${styles['bubble']} ${styles[feature.size]}`}
    style={
      {
        '--i': index,
        '--tilt': `${tilts[index % tilts.length]}deg`,
        '--jitter': `${jitters[index % jitters.length]}ms`,
      } as CSSProperties
    }
  >
    <a href={feature.link} className={styles['link']}>
      <span className={styles['label']}>{feature.label}</span>
    </a>
  </li>
);

export const FeatureBubbles: FC = () => {
  const frame = useRef<HTMLElement>(null);
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>('still');

  useEffect(() => {
    const el = frame.current;
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // A section already on screen when the page loads stays as it is: a pop
    // the reader didn't scroll to would only be a delay.
    const rect = el.getBoundingClientRect();
    if (rect.top < innerHeight && rect.bottom > 0) return;

    setPhase('armed');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setPhase('in');
        observer.disconnect();
      },
      // Wait until the section's top is well inside the viewport, so the
      // first bubbles pop where the reader is looking rather than at the
      // bottom edge.
      { rootMargin: '0px 0px -15% 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      ref={frame}
      // 'still' has no rule of its own: it's what the stylesheet draws by
      // default.
      className={[styles['bubbles-frame'], styles[phase]]
        .filter(Boolean)
        .join(' ')}
      aria-labelledby={titleId}
    >
      <BoxBackdrop />
      <h2 id={titleId} className={styles['title']}>
        What's in the box
      </h2>
      <p className={styles['desc']}>
        Angular's own features, plus the native UI and phone features
        AngularLynx adds. Pick one to read how it works.
      </p>
      <div
        className={styles['groups']}
        style={{ '--stagger': `${stagger}ms` } as CSSProperties}
      >
        {groups.map(({ title, features }, group) => (
          <div key={title} className={styles['group']}>
            <h3 id={`${titleId}-${group}`} className={styles['group-title']}>
              {title}
            </h3>
            <ul
              className={styles['cloud']}
              aria-labelledby={`${titleId}-${group}`}
            >
              {features.map((feature, index) => (
                <Bubble
                  key={feature.link}
                  feature={feature}
                  index={firsts[group] + index}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
};
