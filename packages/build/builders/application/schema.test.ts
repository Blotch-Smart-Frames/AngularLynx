import { type JsonValue, schema } from '@angular-devkit/core';
import { describe, expect, it } from 'vitest';

import applicationSchema from './schema.json';

/**
 * The errors Angular CLI's registry finds in angular.json's build options,
 * as it checks them before it starts the builder.
 */
const errorsIn = async (options: Record<string, unknown>) => {
  const registry = new schema.CoreSchemaRegistry();
  const validate = await registry.compile(
    applicationSchema as unknown as schema.JsonSchema,
  );
  const { errors } = await validate(options as JsonValue);
  return errors ?? [];
};

describe('scriptChecksAllow in angular.json', () => {
  it('takes a path, and an object with module and optional', async () => {
    expect(
      await errorsIn({
        scriptChecksAllow: [
          'src/app/slug.ts',
          { module: 'zod/v4/core/regexes.js', optional: true },
          { module: 'src/words.ts' },
        ],
      }),
    ).toEqual([]);
  });

  it('refuses an object with a key an entry doesn’t take, or without module', async () => {
    // cspell:ignore optinal
    for (const entry of [
      { module: 'zod/v4/core/regexes.js', optinal: true },
      { optional: true },
      { module: '' },
      { module: 'zod/v4/core/regexes.js', optional: 'yes' },
      '',
    ]) {
      expect(await errorsIn({ scriptChecksAllow: [entry] })).not.toEqual([]);
    }
  });
});
