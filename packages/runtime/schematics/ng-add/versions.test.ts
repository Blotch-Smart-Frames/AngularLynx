import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { VERSIONS, ownVersionRange } from './versions';

// Read from here rather than imported: it must be the runtime's
// package.json, not schematics/package.json one folder closer.
const runtimePackage = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string; peerDependencies: Record<string, string> };

describe('ownVersionRange', () => {
  it("is a caret range on the runtime's own version", () => {
    expect(ownVersionRange()).toBe(`^${runtimePackage.version}`);
  });
});

describe('VERSIONS', () => {
  // The runtime's types import @lynx-js/types, so it's a peer: a strict
  // package manager resolves it from the runtime's own types, and tools that
  // follow peers see why the app installs it. `ng add` installs the range the
  // peer asks for, so the app never starts with a warning about it.
  it("installs @lynx-js/types at the runtime's peer range", () => {
    expect(runtimePackage.peerDependencies['@lynx-js/types']).toBe(
      VERSIONS.lynxTypes,
    );
  });
});
