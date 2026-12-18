import type { Schema as AngularComponentSchema } from '@schematics/angular/component/schema';

import type { TestFileSuffix } from '../utility/test-files';

/**
 * The options in schema.json: Angular's component schematic's own, which this
 * schematic hands it, and AngularLynx's `testFileSuffix`, which it keeps
 * (Angular's schematic would reject it).
 */
export type Schema = AngularComponentSchema & {
  /** What the Lynx test's name ends in before `.ts`. */
  testFileSuffix?: TestFileSuffix;
};
