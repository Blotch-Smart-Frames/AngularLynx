import type React from 'react';
import { ToolCompare } from '../../tool-compare';
import styles from './index.module.scss';

export const Compare: React.FC = () => {
  return (
    <div className={styles['compare-frame']}>
      <div className={styles['title']}>Why AngularLynx</div>
      {/* The claim is about following Angular, not about having the most
          features: Angular Native has over-the-air updates and SQLite, which
          AngularLynx doesn't. It says "native" because Ionic, which is plain
          web Angular, draws in a WebView. Of the others that draw native UI
          from Angular, checked in December 2026:
          - Angular Native starts with its own `mount()`, swaps
            `<router-outlet>` for `<native-stack-outlet>`, and builds with
            Metro (https://ng-native.com/guide/manual-setup,
            https://ng-native.com/packages/router,
            https://ng-native.com/packages/schematics)
          - NativeScript builds with its own `ns` CLI (see `ToolCompare`)
          Recheck them before making the claim any stronger. */}
      <div className={styles['desc']}>
        <strong>
          The most idiomatic way to build native apps with Angular.
        </strong>{' '}
        Start with <code>bootstrapApplication()</code>, navigate with Angular's
        own router, and build and test with <code>ng</code>. The other tools
        each make you give something up.
      </div>
      {/* The same comparison as the introduction page's. */}
      <ToolCompare />
      <a href="/guide/introduction" className={styles['link']}>
        Learn more about AngularLynx{' '}
        <i className="fa-light fa-arrow-right" aria-hidden="true" />
      </a>
    </div>
  );
};
