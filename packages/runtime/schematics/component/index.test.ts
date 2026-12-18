import {
  SchematicTestRunner,
  type UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const runner = new SchematicTestRunner(
  '@blotch/angular-lynx',
  path.join(import.meta.dirname, '../collection.json'),
);

// Angular's own schematics, to make the app `ng new` would. The package's
// exports don't list collection.json, so it's found next to package.json.
const angular = new SchematicTestRunner(
  '@schematics/angular',
  path.join(
    path.dirname(
      createRequire(import.meta.url).resolve(
        '@schematics/angular/package.json',
      ),
    ),
    'collection.json',
  ),
);

describe('the component schematic', () => {
  let tree: UnitTestTree;

  /**
   * Gives the app the testing library, as `add-testing` installs it.
   */
  const withTestingLibrary = () => {
    const pkg = tree.readJson('package.json') as Record<
      string,
      Record<string, string>
    >;
    pkg['devDependencies']!['@blotch/angular-lynx-testing-library'] = '22.3.6';
    tree.overwrite('package.json', JSON.stringify(pkg));
  };

  const generate = async (options: Record<string, unknown> = {}) => {
    tree = await runner.runSchematic(
      'component',
      { name: 'sign-in', project: 'my-app', ...options },
      tree,
    );
  };

  beforeEach(async () => {
    tree = await angular.runSchematic('workspace', {
      name: 'workspace',
      newProjectRoot: 'projects',
      version: '22.2.0',
    });
    tree = await angular.runSchematic(
      'application',
      { name: 'my-app', projectRoot: '', skipInstall: true },
      tree,
    );
  });

  it('names the Lynx test `*.test.ts` by default', async () => {
    withTestingLibrary();

    await generate();

    expect(tree.readText('src/app/sign-in/sign-in.test.ts')).toContain(
      'await render(SignIn)',
    );
    expect(tree.exists('src/app/sign-in/sign-in.spec.ts')).toBe(false);
  });

  it('names the Lynx test `*.spec.ts` with `testFileSuffix: spec`', async () => {
    withTestingLibrary();

    await generate({ testFileSuffix: 'spec' });

    const spec = tree.readText('src/app/sign-in/sign-in.spec.ts');
    expect(spec).toContain('await render(SignIn)');
    expect(spec).not.toContain('TestBed');
    expect(tree.exists('src/app/sign-in/sign-in.test.ts')).toBe(false);
  });

  it("keeps Angular's TestBed spec without the testing library, whatever the suffix", async () => {
    await generate({ testFileSuffix: 'spec' });

    expect(tree.readText('src/app/sign-in/sign-in.spec.ts')).toContain(
      'TestBed',
    );
    expect(tree.exists('src/app/sign-in/sign-in.test.ts')).toBe(false);
  });
});
