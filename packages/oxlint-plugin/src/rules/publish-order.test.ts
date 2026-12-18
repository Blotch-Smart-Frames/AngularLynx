import { describe, expect, it } from 'vitest';

// The real module, unlike consistent-package-versions.test.ts, which mocks
// it: findPublishOrderMismatches is what the rule reports, and packages/release
// has no test runner of its own.
import {
  PUBLISHABLE_PACKAGES,
  type PublishablePackage,
  findPublishOrderMismatches,
} from '../../../release/src/packages.ts';

/**
 * A package that only has a name, for a made-up publish order.
 */
const pkg = (name: string) => ({ name }) as PublishablePackage;

describe('findPublishOrderMismatches', () => {
  it('finds nothing in the published packages, which publish each pin and peer first', () => {
    expect(findPublishOrderMismatches()).toEqual([]);
  });

  it('reports a pin or peer on a package that publishes later', () => {
    // The order before the runtime moved first: the plugin and the builders
    // peered on a runtime published after them.
    const packages = [pkg('plugin'), pkg('build'), pkg('runtime')];
    const dependencies: Record<string, { name: string }[]> = {
      plugin: [{ name: 'runtime' }],
      build: [{ name: 'plugin' }, { name: 'runtime' }],
      runtime: [],
    };

    expect(
      findPublishOrderMismatches(packages, ({ name }) => dependencies[name]!),
    ).toEqual(['plugin → runtime', 'build → runtime']);
  });

  it('ignores a dependency outside the list', () => {
    expect(
      findPublishOrderMismatches([pkg('build')], () => [{ name: 'rspeedy' }]),
    ).toEqual([]);
  });

  it('publishes the runtime first, ahead of the packages that peer on it exactly', () => {
    expect(PUBLISHABLE_PACKAGES[0]?.name).toBe('@blotch/angular-lynx');
  });
});
