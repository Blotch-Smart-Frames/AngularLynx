import type { TestFileSuffix } from '../utility/test-files';

export type Schema = {
  project?: string;
  /**
   * What test file names end in before `.ts`. Given, it's recorded as the
   * component schematic's default; left out, that default (else `test`)
   * applies.
   */
  testFileSuffix?: TestFileSuffix;
};
