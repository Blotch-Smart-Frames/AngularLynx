import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ownVersion } from './versions';

describe('ownVersion', () => {
  it("is exactly the runtime's own version, not a range", () => {
    // Read from here rather than imported: it must be the runtime's
    // package.json, not schematics/package.json one folder closer.
    const { version } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };

    expect(ownVersion()).toBe(version);
  });
});
