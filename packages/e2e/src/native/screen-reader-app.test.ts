import { describe, expect, it } from 'vitest';

import { releasesOf } from './screen-reader-app.ts';

describe('releasesOf', () => {
  it('sorts the build tools by version, without the previews', () => {
    expect(
      releasesOf(['36.0.0', '9.0.1', '35.0.1', '35.0.0', '37.0.0-rc2']),
    ).toEqual(['9.0.1', '35.0.0', '35.0.1', '36.0.0']);
  });

  it('sorts the platforms, without the previews and extensions', () => {
    expect(
      releasesOf([
        'android-37.0',
        'android-34-ext8',
        'android-34',
        'android-Baklava',
        'android-36',
        'android-36.1',
      ]),
    ).toEqual(['android-34', 'android-36', 'android-36.1', 'android-37.0']);
  });
});
