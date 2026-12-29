import { type JsonValue, schema } from '@angular-devkit/core';
import { resolveAppOptions } from '@blotch/angular-lynx-native';
import { describe, expect, it } from 'vitest';

import applicationSchema from './schema.json';

type AppOptions = Parameters<typeof resolveAppOptions>[0];

type OptionSchema = { readonly type?: unknown; readonly default?: unknown };

/**
 * The build target `ng add` writes for a new app: the Angular options it
 * keeps from `ng new` and the app's identity, with no native feature turned
 * on.
 */
const NEW_APP = {
  browser: 'src/main.ts',
  tsConfig: 'tsconfig.app.json',
  styles: ['src/styles.css'],
  appName: 'my-app',
  appId: 'com.example.myapp',
};

const REASON = 'Why the app asks.';

/** Options that turn another on, which it needs to build at all. */
type Needs = {
  readonly calendar?: boolean;
  readonly motion?: boolean;
  readonly permissions?: Readonly<Record<string, string>>;
};

/** What each permission that can't stand alone needs beside it. */
const PERMISSION_NEEDS: Readonly<Record<string, Needs>> = {
  locationAlways: { permissions: { location: REASON } },
  preciseLocation: { permissions: { location: REASON } },
  calendar: { calendar: true },
  calendarWriteOnly: { calendar: true },
  motion: { motion: true },
  stepHistory: { motion: true, permissions: { motion: REASON } },
};

/** What each flag that can't stand alone needs beside it. */
const FLAG_NEEDS: Readonly<Record<string, Needs>> = {
  backgroundLocation: { permissions: { location: REASON } },
  backgroundRecording: { permissions: { microphone: REASON } },
};

/** Every permission an app can ask for, as the schema lists them. */
const PERMISSIONS = Object.keys(
  applicationSchema.properties.permissions.properties,
);

/** Every option that is off unless an app turns it on. */
const FLAGS = Object.entries(
  applicationSchema.properties as Record<string, OptionSchema>,
)
  .filter(([, option]) => option.type === 'boolean' && option.default === false)
  .map(([name]) => name);

/**
 * Fills in what a target leaves out the way Angular CLI does before it starts
 * a builder: each default the schema gives, and an empty array or object for
 * each one it declares, nested ones included (`addUndefinedDefaults`). The
 * application builder hands the result to the native builder as it is, so an
 * option the app never set still arrives with a value: an app without
 * notifications sends `notifications: { channels: [] }`.
 */
const fillAsAngularCli = async (
  options: Record<string, unknown>,
): Promise<AppOptions> => {
  const registry = new schema.CoreSchemaRegistry();
  registry.addPostTransform(schema.transforms.addUndefinedDefaults);
  const validate = await registry.compile(
    applicationSchema as unknown as schema.JsonSchema,
  );
  const { data, errors } = await validate(
    structuredClone(options) as JsonValue,
  );
  expect(errors ?? []).toEqual([]);
  return data as AppOptions;
};

/**
 * The app the native builder makes of the options, or why it refuses them.
 */
const resolve = (options: AppOptions) => {
  try {
    return { app: resolveAppOptions(options, { projectName: 'my-app' }) };
  } catch (error) {
    return { error: (error as Error).message };
  }
};

/**
 * Checks that the native builder makes an app of the options as angular.json
 * sets them, and the same app once Angular CLI has filled them in. Two
 * refusals would compare equal too, and prove nothing about the defaults.
 */
const expectSameAppFilledIn = async (target: Record<string, unknown>) => {
  const asSet = resolve(target as AppOptions);

  expect(asSet).not.toHaveProperty('error');
  expect(resolve(await fillAsAngularCli(target))).toEqual(asSet);
};

/**
 * The native builder's own tests call it with only the options they set, and
 * the release gate's native builds hand it angular.json's options without
 * Angular CLI's defaults. Only `ng build --platform` fills those in, so a
 * filled-in default the builder reads as set reached apps unnoticed: 22.3.7
 * refused to build any app without `permissions.notifications` (#1336). These
 * hold the builder to reading every default as unset, whatever the app sets.
 */
describe('the options Angular CLI hands the native builder', () => {
  it('builds a new app as it would from the options angular.json sets', async () => {
    await expectSameAppFilledIn(NEW_APP);
  });

  it.each(PERMISSIONS)(
    'builds an app that asks for %s as it would from the options angular.json sets',
    async (permission) => {
      const { permissions, ...needs } = PERMISSION_NEEDS[permission] ?? {};

      await expectSameAppFilledIn({
        ...NEW_APP,
        ...needs,
        permissions: { ...permissions, [permission]: REASON },
      });
    },
  );

  it('builds an app that says what health data it reads as it would from the options angular.json sets', async () => {
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { health: { reason: REASON, data: ['steps', 'sleep'] } },
    });
    // Its data is left out here, not filled in as an empty list.
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { health: { reason: REASON } },
    });
  });

  it('builds an app that reads the photos on Android as it would from the options angular.json sets', async () => {
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { photos: { reason: REASON, android: true } },
    });
    // Whether Android reads them is left out here, and not filled in.
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { photos: { reason: REASON } },
    });
  });

  it('builds an app that reads Google Tasks as it would from the options angular.json sets', async () => {
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { reminders: { reason: REASON, googleTasks: true } },
    });
    // Whether Android reads them is left out here, and not filled in.
    await expectSameAppFilledIn({
      ...NEW_APP,
      permissions: { reminders: { reason: REASON } },
    });
  });

  it.each(FLAGS)(
    'builds an app that turns on %s as it would from the options angular.json sets',
    async (flag) => {
      await expectSameAppFilledIn({
        ...NEW_APP,
        ...FLAG_NEEDS[flag],
        [flag]: true,
      });
    },
  );
});
