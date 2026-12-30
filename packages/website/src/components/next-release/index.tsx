import { usePage } from '@rspress/core/runtime';
import { Callout } from '@rspress/core/theme-original';
import { UNRELEASED } from './unreleased';

const NOTES = {
  all: "The version of AngularLynx on npm doesn't have this yet.",
  android:
    'The version of AngularLynx on npm has this for iOS alone. Android comes with the next release.',
};

/**
 * The note a page has while npm doesn't have what it describes, or nothing.
 */
export const NextRelease = () => {
  const { page } = usePage();
  const missing = UNRELEASED[page.routePath];
  return (
    missing && (
      <Callout type="info" title="Needs the next release">
        <p>{NOTES[missing]}</p>
      </Callout>
    )
  );
};
