import { describe, expect, it } from 'vitest';
import { compiledTestFiles } from './package-files.ts';

describe('compiledTestFiles', () => {
  it("finds a package's compiled tests, with their types and maps", () => {
    expect(
      compiledTestFiles([
        'dist/index.js',
        'dist/angular.test.d.ts',
        'dist/utils/analyze.test.js',
        'dist/utils/analyze.test.js.map',
        'dist/setup.spec.mjs',
        'dist/setup.spec.d.mts',
      ]),
    ).toEqual([
      'dist/angular.test.d.ts',
      'dist/utils/analyze.test.js',
      'dist/utils/analyze.test.js.map',
      'dist/setup.spec.mjs',
      'dist/setup.spec.d.mts',
    ]);
  });

  // dolan copies its components' tests into apps, as sources.
  it('leaves test sources a package ships on purpose', () => {
    expect(
      compiledTestFiles([
        'dist/ui/components/accordion/accordion.test.ts',
        'schematics/files/src/app/app.spec.ts.template',
      ]),
    ).toEqual([]);
  });

  it('leaves files whose names only contain the word', () => {
    expect(
      compiledTestFiles(['dist/unit-test.js', 'dist/testing/render.js']),
    ).toEqual([]);
  });
});
