import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { HEALTH_CONNECT_PERMISSIONS } from './permissions.ts';

const PACKAGES_DIR = path.join(import.meta.dirname, '../..');

const read = (file: string) =>
  readFileSync(path.join(PACKAGES_DIR, file), 'utf8');

const NAMES = Object.keys(HEALTH_CONNECT_PERMISSIONS).sort();

/**
 * The runtime, angular.json's schema and the Android shell each name what
 * LynxHealth reads, and none of them can import it from here. A name that one
 * of them lacks builds an app whose read is `unavailable` for no reason the
 * developer can see.
 */
describe("LynxHealth's data", () => {
  it('has the same names in the runtime', () => {
    const source = read('runtime/src/lib/health/health.ts');
    const data = /export type HealthData =([^;]+);/.exec(source)?.[1] ?? '';
    const metrics = /export type HealthMetric =([^;]+);/.exec(source)?.[1];
    const names = `${data}${metrics}`.matchAll(/'(\w+)'/g);
    expect([...names].map(([, name]) => name).sort()).toEqual(NAMES);
  });

  it("has the same names in angular.json's schema", () => {
    const schema = JSON.parse(
      read('build/builders/application/schema.json'),
    ) as {
      properties: {
        permissions: {
          properties: {
            health: {
              oneOf: [
                unknown,
                { properties: { data: { items: { enum: string[] } } } },
              ];
            };
          };
        };
      };
    };
    const [, options] = schema.properties.permissions.properties.health.oneOf;
    expect(options.properties.data.items.enum.toSorted()).toEqual(NAMES);
  });

  it('has the same permissions in the Android shell', () => {
    const source = read(
      'native/templates/android/app/src/main/java/dev/angularlynx/shell/HealthStore.kt',
    );
    const map = /HEALTH_PERMISSIONS[^(]*mapOf\(([\s\S]*?)\n\)/.exec(
      source,
    )?.[1];
    const pairs = (map ?? '').matchAll(/"(\w+)" to "([\w.]+)"/g);
    expect(
      Object.fromEntries(
        [...pairs].map(([, name, value]) => [
          name,
          `android.permission.health.${value}`,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(HEALTH_CONNECT_PERMISSIONS).filter(
          ([, permission]) => permission !== undefined,
        ),
      ),
    );
  });
});
