import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type App,
  applyDeviceFeatureChecks,
  checkedApps,
  EJECT_MARKER,
  createDeviceFeatureUsageCollector,
  DEVICE_FEATURE_RULES,
  deviceFeatureCheckMessages,
  DeviceFeatureChecksPlugin,
  findDeviceFeatureUses,
  resolveDeviceFeatureChecks,
} from './device-feature-checks.js';
import { LAYERS, PACKAGES_DIR } from './layers.js';

/**
 * The uses `code` makes, as the messages name them.
 */
const usesIn = (code: string, file = '/app/src/app.ts'): string[] =>
  findDeviceFeatureUses(code, file).map((use) => use.label);

/** The imports most of these modules start with. */
const IMPORTS = `
  import { inject } from '@angular/core';
  import { LynxContacts, LynxImagePicker, LynxNfc, LynxWifi } from '@blotch/angular-lynx';
`;

describe('resolveDeviceFeatureChecks', () => {
  it("is 'warning' unless angular.json says otherwise", () => {
    expect(resolveDeviceFeatureChecks(undefined)).toBe('warning');
    expect(resolveDeviceFeatureChecks({})).toBe('warning');
    expect(resolveDeviceFeatureChecks({ deviceFeatureChecks: 'error' })).toBe(
      'error',
    );
    expect(resolveDeviceFeatureChecks({ deviceFeatureChecks: 'off' })).toBe(
      'off',
    );
  });

  it('refuses any other value', () => {
    expect(() =>
      resolveDeviceFeatureChecks({ deviceFeatureChecks: true }),
    ).toThrow(
      "deviceFeatureChecks must be 'warning', 'error' or 'off', not true.",
    );
  });
});

describe('findDeviceFeatureUses', () => {
  it('finds a service the app injects, provides or names', () => {
    expect(usesIn(`${IMPORTS} class Scan { #nfc = inject(LynxNfc); }`)).toEqual(
      ['LynxNfc'],
    );
    expect(
      usesIn(`
        import { LynxNfc as Nfc } from '@blotch/angular-lynx';
        export const providers = [Nfc];
      `),
    ).toEqual(['LynxNfc']);
    expect(
      usesIn(`
        import * as lynx from '@blotch/angular-lynx';
        import * as core from '@angular/core';
        class Scan { nfc = core.inject(lynx.LynxNfc); }
      `),
    ).toEqual(['LynxNfc']);
  });

  it('finds an element by the directive Angular names for its tag', () => {
    /**
     * A component as Angular's compiler writes it, with what it matched.
     */
    const component = (tag: string, directive: string) => `
      import * as i0 from '@angular/core';
      import * as i1 from '@blotch/angular-lynx';
      import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
      export class Shops {
        static ɵcmp = /*@__PURE__*/ i0.ɵɵdefineComponent({ type: Shops, selectors: [['app-shops']], decls: 1, vars: 0,
          template: function Shops_Template(rf, ctx) { if (rf & 1) { i0.ɵɵelement(0, '${tag}'); } },
          dependencies: [i1.${directive}] });
      }`;
    expect(usesIn(component('map-view', 'LynxMapView'))).toEqual([
      '<map-view>',
    ]);
    // Importing LYNX_ELEMENTS, as most components do, shows no map.
    expect(usesIn(component('view', 'LynxView'))).toEqual([]);
  });

  it('finds a method called on an injected service, however the app keeps it', () => {
    // An ES private field, which the compiled code keeps as one.
    expect(
      usesIn(`${IMPORTS}
        class A { #contacts = inject(LynxContacts); load() { return this.#contacts.getAll(); } }
      `),
    ).toEqual(['LynxContacts.getAll()']);
    // A TypeScript field, which Angular's compiler assigns in the
    // constructor (useDefineForClassFields: false).
    expect(
      usesIn(`${IMPORTS}
        class B { constructor() { this.wifi = inject(LynxWifi); } join() { this.wifi.join({ ssid: 'x' }); } }
      `),
    ).toEqual(['LynxWifi.join()']);
    expect(
      usesIn(`${IMPORTS}
        export function network() { const wifi = inject(LynxWifi); return wifi.currentNetwork(); }
      `),
    ).toEqual(['LynxWifi.currentNetwork()']);
    expect(
      usesIn(
        `${IMPORTS} export const leave = () => inject(LynxWifi).leave('x');`,
      ),
    ).toEqual(['LynxWifi.leave()']);
  });

  it('counts a method only when the call asks for what needs the setting', () => {
    const picker = (options: string) =>
      usesIn(`${IMPORTS}
        class P { #picker = inject(LynxImagePicker); take() { return this.#picker.pick(${options}); } }
      `);
    expect(picker(`{ source: 'camera', quality: 0.8 }`)).toEqual([
      "LynxImagePicker.pick({ source: 'camera' })",
    ]);
    expect(picker(`{ source: 'library' }`)).toEqual([]);
    expect(picker('')).toEqual([]);
    // A variable can't be read, so the check stays quiet.
    expect(picker(`{ source: this.source }`)).toEqual([]);
    expect(picker('options')).toEqual([]);
  });

  it('reads the value a key ends up with', () => {
    const picker = (options: string) =>
      usesIn(`${IMPORTS}
        class P { #picker = inject(LynxImagePicker); take() { return this.#picker.pick(${options}); } }
      `);
    const camera = ["LynxImagePicker.pick({ source: 'camera' })"];
    // A later spread, computed key or shorthand may hold another source.
    expect(picker(`{ source: 'camera', ...options }`)).toEqual([]);
    expect(picker(`{ source: 'camera', [key]: 'library' }`)).toEqual([]);
    expect(picker(`{ source: 'camera', source }`)).toEqual([]);
    expect(picker(`{ source: 'camera', source: 'library' }`)).toEqual([]);
    // What comes before the last one doesn't matter.
    expect(picker(`{ ...options, source: 'camera' }`)).toEqual(camera);
    expect(picker(`{ source: 'library', source: 'camera' }`)).toEqual(camera);
    expect(picker(`{ source: 'camera', 1: true, quality: 0.8 }`)).toEqual(
      camera,
    );
  });

  it('reads the other argument checks: true, and true or an object', () => {
    const geo = (call: string) =>
      usesIn(`
        import { inject } from '@angular/core';
        import { LynxGeolocation } from '@blotch/angular-lynx';
        class G { #geo = inject(LynxGeolocation); go() { ${call}; } }
      `).filter((label) => label !== 'LynxGeolocation');
    expect(geo('this.#geo.requestPermission({ always: true })')).toEqual([
      'LynxGeolocation.requestPermission({ always: true })',
    ]);
    expect(geo('this.#geo.requestPermission({ always: false })')).toEqual([]);
    expect(geo('this.#geo.watchPosition({ background: true }, f)')).toEqual([
      'LynxGeolocation.watchPosition({ background })',
    ]);
    expect(
      geo("this.#geo.watchPosition({ background: { title: 'Run' } }, f)"),
    ).toEqual(['LynxGeolocation.watchPosition({ background })']);
    expect(geo('this.#geo.watchPosition({}, f)')).toEqual([]);
    expect(geo('this.#geo.watchRegion(area, f)')).toEqual([
      'LynxGeolocation.watchRegion()',
    ]);
  });

  it("ties a field to its own class's service", () => {
    expect(
      usesIn(`${IMPORTS}
        class A { #s = inject(LynxContacts); }
        class B { #s = inject(LynxWifi); go() { this.#s.join(); } }
      `),
    ).toEqual(['LynxWifi.join()']);
  });

  it("leaves out calls it can't tie to a service", () => {
    // A constructor parameter, whose type the compiled code has lost.
    expect(
      usesIn(`${IMPORTS}
        class A { constructor(contacts) { this.contacts = contacts; } load() { return this.contacts.getAll(); } }
      `),
    ).toEqual([]);
    // A field of another class with the same name.
    expect(
      usesIn(`${IMPORTS}
        class Friends { contacts = inject(LynxContacts); }
        class Search { contacts = new URLSearchParams(); find() { return this.contacts.getAll('x'); } }
      `),
    ).toEqual([]);
    // A field one class sets to the service and to something else.
    expect(
      usesIn(`${IMPORTS}
        class A { contacts = inject(LynxContacts); reset() { this.contacts = new URLSearchParams(); this.contacts.getAll('x'); } }
      `),
    ).toEqual([]);
    // A parameter, or another variable, with the name a variable has.
    expect(
      usesIn(`${IMPORTS}
        function a() { const contacts = inject(LynxContacts); }
        function b(contacts) { return contacts.getAll('x'); }
      `),
    ).toEqual([]);
    expect(
      usesIn(`${IMPORTS}
        function a() { const contacts = inject(LynxContacts); }
        function b() { const contacts = new URLSearchParams(); return contacts.getAll('x'); }
        function c() { const { contacts } = data; return contacts.getAll('x'); }
      `),
    ).toEqual([]);
    // A variable declared without a value, and `this` outside a class.
    expect(
      usesIn(`${IMPORTS}
        let contacts;
        contacts = inject(LynxContacts);
        contacts.getAll();
        function Friends() { this.contacts = inject(LynxContacts); this.contacts.getAll(); }
      `),
    ).toEqual([]);
    // A method of the same name on something else.
    expect(
      usesIn(`${IMPORTS}
        class A { #params = new URLSearchParams(); go() { return this.#params.getAll('x'); } }
      `),
    ).toEqual([]);
  });

  it('leaves out a variable or field the code gives something else, however it writes it', () => {
    const calls = (writes: string) =>
      usesIn(`${IMPORTS}
        let contacts = inject(LynxContacts);
        class A {
          contacts = inject(LynxContacts);
          reset(key, data, lists) { ${writes} }
          load() { return this.contacts.getAll('x'); }
        }
        contacts.getAll('x');
      `).filter((label) => label !== 'LynxContacts');
    // Kept as they were, both calls are the service's, as they are when the
    // code writes the service again, or another object's `contacts`.
    for (const writes of [
      '',
      `this.contacts = inject(LynxContacts);`,
      `data.contacts = null; ({ a: data.contacts } = data);`,
    ]) {
      expect(calls(writes), writes).toEqual(['LynxContacts.getAll()']);
    }
    // Each write here may put something else in them.
    for (const writes of [
      `contacts = new URL(data); this.contacts = new URLSearchParams();`,
      `contacts ??= data; this.contacts ||= data;`,
      `contacts++; this['contacts'] = data;`,
      `!data; --contacts; this.contacts--;`,
      `({ contacts, a: this.contacts } = data);`,
      `[contacts, ...this.contacts] = data;`,
      `({ contacts = data, ...this.contacts } = data);`,
      `[contacts = data, { a: this.contacts = data }] = data;`,
      `for (contacts of lists); for (this.contacts in data);`,
    ]) {
      expect(calls(writes), writes).toEqual([]);
    }
    // A method in a pattern isn't JavaScript, but the parser reads it, and
    // it writes nothing.
    expect(calls(`({ contacts() {} } = data);`)).toEqual([
      'LynxContacts.getAll()',
    ]);
    // A field whose name the code computes may be any of the class's.
    expect(
      usesIn(`${IMPORTS}
        class A { contacts = inject(LynxContacts); set(key, value) { this[key] = value; } load() { return this.contacts.getAll(); } }
      `),
    ).toEqual([]);
  });

  it("reads `this` as the class's only where it is the class's instance", () => {
    const calls = (code: string) =>
      usesIn(`${IMPORTS}
        class A { contacts = inject(LynxContacts); ${code} }
      `).filter((label) => label !== 'LynxContacts');
    // Methods, accessors, field initializers, and arrow functions in them,
    // which keep the `this` around them.
    for (const code of [
      `load() { return this.contacts.getAll(); }`,
      `get all() { return this.contacts.getAll(); }`,
      `all = this.contacts.getAll();`,
      `load = () => this.contacts.getAll();`,
      `load() { return [1].map(() => this.contacts.getAll()); }`,
    ]) {
      expect(calls(code), code).toEqual(['LynxContacts.getAll()']);
    }
    // An object literal's method, a function, and a static member each have
    // a `this` of their own.
    for (const code of [
      `search() { return { contacts: new URLSearchParams(), find() { return this.contacts.getAll('x'); } }; }`,
      `search() { return { contacts: new URLSearchParams(), get all() { return this.contacts.getAll('x'); } }; }`,
      `search() { return function () { return this.contacts.getAll('x'); }; }`,
      `static find() { return this.contacts.getAll('x'); }`,
      `static { this.contacts.getAll('x'); }`,
    ]) {
      expect(calls(code), code).toEqual([]);
    }
    // But their writes may reach the instance, through call(), apply() or
    // bind(), or as a method the code sets on it, so they untie the field,
    // even a write of the service itself.
    for (const code of [
      `load() { function reset() { this.contacts = { getAll: () => [] }; } reset.call(this); return this.contacts.getAll(); }`,
      `load() { function reset() { this['contacts'] = null; } reset.apply(this, []); return this.contacts.getAll(); }`,
      `load() { const reset = function () { this.contacts = null; }.bind(this); reset(); return this.contacts.getAll(); }`,
      `load() { this.reset = { reset() { this.contacts = inject(LynxContacts); } }.reset; return this.contacts.getAll(); }`,
      `static reset() { this.contacts = null; } load() { return this.contacts.getAll(); }`,
    ]) {
      expect(calls(code), code).toEqual([]);
    }
    // Outside any class, such a write has no field to untie.
    expect(
      usesIn(`${IMPORTS}
        function reset() { this.contacts = null; }
        class A { contacts = inject(LynxContacts); load() { return this.contacts.getAll(); } }
      `),
    ).toEqual(['LynxContacts.getAll()']);
  });

  it("doesn't count an import or re-export alone, a type, or another package's class", () => {
    expect(usesIn(`${IMPORTS} export {};`)).toEqual([]);
    expect(
      usesIn(`
        import { LynxNfc } from '@blotch/angular-lynx';
        export { LynxNfc };
      `),
    ).toEqual([]);
    expect(
      usesIn(`
        import type { LynxNfc } from '@blotch/angular-lynx';
        let nfc: LynxNfc;
      `),
    ).toEqual([]);
    expect(
      usesIn(`
        import { inject } from '@angular/core';
        import { LynxNfc } from './my-nfc';
        class A { nfc = inject(LynxNfc); }
      `),
    ).toEqual([]);
    expect(usesIn(`const name = 'LynxNfc';`)).toEqual([]);
  });

  it('reads the other shapes code takes', () => {
    // Parentheses, a second call, and the app's other imports.
    expect(
      usesIn(`${IMPORTS}
        import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
        import { Component } from '@angular/core';
        import { helper } from './helper';
        class A {
          #contacts = inject((LynxContacts));
          a() { return (this.#contacts).getAll(); }
          b() { return this.#contacts.getAll({ fields: ['name'] }); }
        }
      `),
    ).toEqual(['LynxContacts.getAll()']);
    // An inline type, a side-effect import and a default import name no
    // service; a field without a value, or with a computed name, binds none.
    expect(
      usesIn(`
        import '@blotch/angular-lynx';
        import lynx from '@blotch/angular-lynx';
        import { inject } from '@angular/core';
        import { type LynxWifi, LynxContacts } from '@blotch/angular-lynx';
        class A { #wifi; ['contacts'] = inject(LynxContacts); go() { this.#wifi.join(); } }
      `),
    ).toEqual([]);
    // A call that isn't inject() returns something else.
    expect(
      usesIn(`${IMPORTS}
        const wifi = wrap(LynxWifi);
        wifi.join();
      `),
    ).toEqual([]);
  });

  it('parses JavaScript modules too', () => {
    expect(
      usesIn(
        `import { LynxNfc } from '@blotch/angular-lynx'; export const p = [LynxNfc];`,
        '/app/src/app.js',
      ),
    ).toEqual(['LynxNfc']);
  });
});

describe('createDeviceFeatureUsageCollector', () => {
  const NFC = `import { LynxNfc } from '@blotch/angular-lynx'; export const p = [LynxNfc];`;

  it("keeps each module's uses, replaced when it's transformed again", () => {
    const collector = createDeviceFeatureUsageCollector();
    collector.record('/app/src/a.ts', NFC);
    collector.record('/app/src/b.ts', NFC);
    collector.record('/app/src/c.ts', NFC);
    collector.record('/app/src/c.ts', 'export {};');
    expect(
      collector.usesIn(['/app/src/a.ts', '/app/src/b.ts', '/app/src/c.ts']),
    ).toEqual([
      {
        rule: expect.any(Number),
        label: 'LynxNfc',
        files: [
          path.normalize('/app/src/a.ts'),
          path.normalize('/app/src/b.ts'),
        ],
      },
    ]);
    // In the rules' order, whatever order the modules came in.
    collector.record(
      '/app/src/d.ts',
      `${IMPORTS} export const p = [LynxNfc]; export const go = () => inject(LynxWifi).join();`,
    );
    expect(collector.usesIn(['/app/src/d.ts']).map((use) => use.label)).toEqual(
      ['LynxNfc', 'LynxWifi.join()'],
    );
    // Only the bundle's modules count.
    expect(collector.usesIn(['/app/src/b.ts'])[0]?.files).toEqual([
      path.normalize('/app/src/b.ts'),
    ]);
    expect(collector.usesIn([])).toEqual([]);
  });

  it("leaves out other packages' modules and AngularLynx's own", () => {
    const collector = createDeviceFeatureUsageCollector();
    collector.record('/app/node_modules/some-lib/index.js', NFC);
    collector.record('/app/node_modules/@blotch/angular-lynx/fesm.mjs', NFC);
    collector.record(path.join(PACKAGES_DIR, 'ui/dist/index.js'), NFC);
    expect(
      collector.usesIn([
        '/app/node_modules/some-lib/index.js',
        '/app/node_modules/@blotch/angular-lynx/fesm.mjs',
        path.join(PACKAGES_DIR, 'ui/dist/index.js'),
      ]),
    ).toEqual([]);
  });
});

/**
 * The rule a use is of, by how the message names it.
 */
const ruleOf = (label: string, service = label.split('.')[0]) =>
  DEVICE_FEATURE_RULES.findIndex(
    (rule) =>
      rule.service === service &&
      (rule.label === label ||
        (!rule.label &&
          (label === service
            ? !rule.methods
            : rule.methods?.some((method) => label.endsWith(`.${method}()`))))),
  );

const usage = (label: string, files = ['/app/src/app/scan.ts']) => ({
  rule: ruleOf(label),
  label,
  files,
});

describe('deviceFeatureCheckMessages', () => {
  it.each(['LynxBackgroundRefresh', 'provideBackgroundRefresh'])(
    'asks for backgroundRefresh in a module that only has %s',
    (name) => {
      const uses = findDeviceFeatureUses(
        `import { ${name} } from '@blotch/angular-lynx';
export const uses = ${name};`,
        '/app/src/app.config.ts',
      ).map((use) => ({ ...use, files: ['/app/src/app.config.ts'] }));
      expect(deviceFeatureCheckMessages(uses, {}, '/app')).toEqual([
        expect.stringContaining('add "backgroundRefresh": true to'),
      ]);
      expect(
        deviceFeatureCheckMessages(uses, { backgroundRefresh: true }, '/app'),
      ).toEqual([]);
    },
  );

  it('asks for syncedStorage in an app with LynxSyncedStorage', () => {
    const uses = [usage('LynxSyncedStorage')];
    expect(deviceFeatureCheckMessages(uses, {}, '/app')).toEqual([
      expect.stringContaining('add "syncedStorage": true to'),
    ]);
    expect(
      deviceFeatureCheckMessages(uses, { syncedStorage: true }, '/app'),
    ).toEqual([]);
  });

  it('names the use, the files, what the apps do without the setting, and the fix', () => {
    expect(deviceFeatureCheckMessages([usage('LynxNfc')], {}, '/app')).toEqual([
      `LynxNfc is used in src/app/scan.ts, but angular.json's build options have no permissions.nfc, so the iOS and Android apps leave out its native code: its state is unsupported and every call rejects with unsupported. To fix it, add "permissions": { "nfc": "Reads the tag on your frame" } to the build options. If that code never runs in the iOS or Android app, set "deviceFeatureChecks": "off".`,
    ]);
  });

  it('asks for map where a template has a <map-view>', () => {
    const map = {
      ...usage('<map-view>'),
      rule: ruleOf('<map-view>', 'LynxMapView'),
    };
    expect(deviceFeatureCheckMessages([map], {}, '/app')).toEqual([
      expect.stringContaining(
        'have no map, so the iOS and Android apps leave out its native code: it\'s an empty view. To fix it, add "map": { "androidApiKeyEnv": "GOOGLE_MAPS_API_KEY" } to',
      ),
    ]);
    for (const on of [true, { androidApiKey: 'AIza-key' }]) {
      expect(deviceFeatureCheckMessages([map], { map: on }, '/app')).toEqual(
        [],
      );
    }
  });

  it('says nothing once a setting that turns the feature on is there', () => {
    expect(
      deviceFeatureCheckMessages(
        [usage('LynxNfc')],
        { permissions: { nfc: { reason: 'Reads tags', required: true } } },
        '/app',
      ),
    ).toEqual([]);
    expect(
      deviceFeatureCheckMessages(
        [usage('LynxCalendar.saveEvent()')],
        { calendar: true, permissions: { calendarWriteOnly: 'Saves it' } },
        '/app',
      ),
    ).toEqual([]);
    expect(
      deviceFeatureCheckMessages(
        [usage('LynxPurchases'), usage('LynxShareTarget')],
        {
          inAppPurchases: { storeKitConfiguration: 'Products.storekit' },
          shareTarget: { mimeTypes: ['image/*'] },
        },
        '/app',
      ),
    ).toEqual([]);
  });

  it('asks for widgets until the list has one', () => {
    const messages = (widgets?: readonly object[]) =>
      deviceFeatureCheckMessages([usage('LynxWidgets')], { widgets }, '/app');
    const missing = [
      expect.stringContaining(
        'To fix it, add "widgets": [{ "id": "today", "name": "Today", "sizes": ["small"] }] to',
      ),
    ];
    expect(messages()).toEqual(missing);
    expect(messages([])).toEqual(missing);
    expect(
      messages([{ id: 'today', name: 'Today', sizes: ['small'] }]),
    ).toEqual([]);
  });

  it('asks for liveActivities until the list has one', () => {
    const messages = (liveActivities?: readonly object[]) =>
      deviceFeatureCheckMessages(
        [usage('LynxLiveActivities')],
        { liveActivities },
        '/app',
      );
    const missing = [
      expect.stringContaining(
        'To fix it, add "liveActivities": [{ "kind": "timer" }] to',
      ),
    ];
    expect(messages()).toEqual(missing);
    expect(messages([])).toEqual(missing);
    expect(messages([{ kind: 'timer' }])).toEqual([]);
  });

  it('names pay for LynxPay, unless the app sets it', () => {
    const uses = [usage('LynxPay')];
    expect(deviceFeatureCheckMessages(uses, { pay: false }, '/app')).toEqual([
      expect.stringMatching(
        /LynxPay is used in .* have no\s+pay, .*availability\(\) is unsupported and pay\(\) rejects with unavailable.*"pay": \{ "country": "GB"/s,
      ),
    ]);
    expect(
      deviceFeatureCheckMessages(uses, { pay: { country: 'GB' } }, '/app'),
    ).toEqual([]);
  });

  it('names walletPasses for LynxWalletPasses, unless the app sets it', () => {
    const uses = [usage('LynxWalletPasses')];
    expect(
      deviceFeatureCheckMessages(uses, { walletPasses: false }, '/app'),
    ).toEqual([
      expect.stringMatching(
        /LynxWalletPasses is used in .*canAdd\(\) is false and add\(\) rejects with unavailable.*"walletPasses": true/s,
      ),
    ]);
    expect(
      deviceFeatureCheckMessages(uses, { walletPasses: true }, '/app'),
    ).toEqual([]);
  });

  it('takes either form of games', () => {
    const uses = [usage('LynxGames')];
    expect(deviceFeatureCheckMessages(uses, {}, '/app')).toEqual([
      expect.stringContaining(
        'add "games": { "android": { "projectId": "…" } } to the build options',
      ),
    ]);
    expect(deviceFeatureCheckMessages(uses, { games: true }, '/app')).toEqual(
      [],
    );
    expect(
      deviceFeatureCheckMessages(
        uses,
        { games: { android: { projectId: '123456789012' } } },
        '/app',
      ),
    ).toEqual([]);
  });

  it("reads what Angular CLI fills in for options angular.json doesn't set as left out", () => {
    // The schema declares `reason` and `required` for the permissions that
    // take an object, and Angular CLI gives each such option one with both
    // undefined.
    expect(
      deviceFeatureCheckMessages(
        [usage('LynxNfc'), usage('LynxWifi.join()')],
        {
          permissions: {
            nfc: { reason: undefined, required: undefined },
            camera: { reason: undefined, required: undefined },
          },
          wifi: { join: undefined, readCurrentNetwork: undefined },
          inAppPurchases: undefined,
        },
        '/app',
      ),
    ).toHaveLength(2);
  });

  it('reads false, and a Wi-Fi part, as left out', () => {
    expect(
      deviceFeatureCheckMessages(
        [usage('LynxFilePicker')],
        { filePicker: false },
        '/app',
      ),
    ).toHaveLength(1);
    const wifi = [usage('LynxWifi.join()'), usage('LynxWifi.currentNetwork()')];
    expect(
      deviceFeatureCheckMessages(wifi, { wifi: { join: true } }, '/app'),
    ).toEqual([expect.stringContaining('LynxWifi.currentNetwork() is used')]);
    expect(
      deviceFeatureCheckMessages(
        wifi,
        { wifi: { join: true, readCurrentNetwork: true } },
        '/app',
      ),
    ).toEqual([]);
  });

  it('asks for the full calendar permission to read the calendars and their events', () => {
    const reads = [
      usage('LynxCalendar.calendars()'),
      usage('LynxCalendar.events()'),
    ];
    expect(
      deviceFeatureCheckMessages(
        reads,
        { calendar: true, permissions: { calendarWriteOnly: 'Saves it' } },
        '/app',
      ),
    ).toEqual([
      expect.stringContaining('LynxCalendar.calendars() is used'),
      expect.stringContaining('LynxCalendar.events() is used'),
    ]);
    expect(
      deviceFeatureCheckMessages(
        reads,
        { calendar: true, permissions: { calendar: 'Shows your free times' } },
        '/app',
      ),
    ).toEqual([]);
  });

  it('offers each setting that would do', () => {
    const [message] = deviceFeatureCheckMessages(
      [usage('LynxCalendar.saveEvent()')],
      { calendar: true },
      '/app',
    );
    expect(message).toContain(
      'have no permissions.calendar or permissions.calendarWriteOnly,',
    );
    expect(message).toContain(
      'add "permissions": { "calendar": "Shows your free times" } or "permissions": { "calendarWriteOnly": "Saves your booking to your calendar" } to',
    );
  });

  it('knows a setting that turns the native code on in one app only', () => {
    const messages = (
      service: string,
      permissions: readonly string[] = [],
      apps?: readonly App[],
    ) =>
      deviceFeatureCheckMessages(
        [usage(service)],
        {
          permissions: Object.fromEntries(
            permissions.map((name) => [name, 'Shows your song']),
          ),
        },
        '/app',
        apps,
      );
    const fix =
      'add "permissions": { "nowPlaying": "Shows the song you are playing" } to';
    const [neither] = messages('LynxNowPlaying');
    expect(neither).toContain(
      'no permissions.nowPlaying, so the iOS and Android apps leave out',
    );
    expect(neither).toContain(fix);
    // iOS reads the Music app with the same code for either service. Android
    // needs notification access, which only nowPlaying asks for.
    const [onlyMusic, ...more] = messages('LynxNowPlaying', ['appleMusic']);
    expect(onlyMusic).toContain('so the Android app leaves out');
    expect(onlyMusic).toContain(fix);
    expect(more).toEqual([]);
    expect(messages('LynxNowPlaying', ['nowPlaying'])).toEqual([]);
    expect(messages('LynxAppleMusic', ['nowPlaying'])).toEqual([]);

    // An iOS build needs either, and following its message mustn't put the
    // notification listener in the Android app.
    for (const [service, missing] of [
      ['LynxNowPlaying', 'permissions.nowPlaying or permissions.appleMusic'],
      ['LynxAppleMusic', 'permissions.appleMusic or permissions.nowPlaying'],
    ] as const) {
      const [onIos] = messages(service, [], ['ios']);
      expect(onIos).toContain(`have no ${missing}, so the iOS app leaves out`);
      expect(onIos).toContain(
        'add "permissions": { "appleMusic": "Shows the song you are playing" } to',
      );
      expect(onIos).not.toContain('"nowPlaying"');
    }
    expect(messages('LynxNowPlaying', ['appleMusic'], ['ios'])).toEqual([]);
    const [onAndroid] = messages('LynxNowPlaying', ['appleMusic'], ['android']);
    expect(onAndroid).toContain(
      'no permissions.nowPlaying, so the Android app leaves out',
    );
    expect(onAndroid).toContain(fix);
  });

  it('names the one app a setting changes', () => {
    expect(
      deviceFeatureCheckMessages([usage('LynxAppleSignIn')], {}, '/app')[0],
    ).toContain('so the iOS app leaves out its native code');
    const [appleHome] = deviceFeatureCheckMessages(
      [usage('LynxAppleHome')],
      {},
      '/app',
    );
    expect(appleHome).toContain('so the iOS app leaves out its native code');
    expect(appleHome).toContain(
      '"permissions": { "appleHome": "Shows the temperature of your rooms" }',
    );
    const [appleMusic] = deviceFeatureCheckMessages(
      [usage('LynxAppleMusic')],
      {},
      '/app',
    );
    expect(appleMusic).toContain('so the iOS app leaves out its native code');
    expect(appleMusic).toContain(
      '"permissions": { "appleMusic": "Shows the song you are playing" }',
    );
    // The step history is Android's alone: iOS reads it with
    // permissions.motion.
    const history = {
      rule: DEVICE_FEATURE_RULES.findIndex((rule) =>
        rule.needs.some(
          (setting) => setting.name === 'permissions.stepHistory',
        ),
      ),
      label: 'LynxMotion.stepsBetween()',
      files: ['/app/src/app/walk.ts'],
    };
    const motion = { motion: true, permissions: { motion: 'Counts steps' } };
    expect(deviceFeatureCheckMessages([history], motion, '/app')).toEqual([
      expect.stringContaining(
        'no permissions.stepHistory, so the Android app leaves out its native code',
      ),
    ]);
    expect(
      deviceFeatureCheckMessages(
        [history],
        { ...motion, permissions: { motion: 'Steps', stepHistory: 'History' } },
        '/app',
      ),
    ).toEqual([]);
  });

  it('says what Android needs beside the reason to read health data', () => {
    const usages = DEVICE_FEATURE_RULES.flatMap((rule, index) =>
      rule.service === 'LynxHealth'
        ? [{ rule: index, label: 'LynxHealth', files: ['/app/src/app/app.ts'] }]
        : [],
    );
    const messages = (health?: unknown, apps?: readonly App[]) =>
      deviceFeatureCheckMessages(
        usages,
        { permissions: { health } },
        '/app',
        apps,
      );
    const fix =
      '"permissions": { "health": { "reason": "Shows your steps and your sleep", "data": ["steps", "sleep"] } }';

    // Once for both, for an app that sets nothing.
    expect(messages()).toEqual([
      expect.stringContaining('no permissions.health, so the iOS and Android'),
    ]);
    expect(messages()[0]).toContain(fix);
    for (const health of ['Steps', { reason: 'Steps' }]) {
      expect(messages(health)).toEqual([
        expect.stringContaining(
          'no permissions.health.data, so the Android app leaves out its native code',
        ),
      ]);
      expect(messages(health)[0]).toContain(fix);
    }
    expect(messages({ reason: 'Steps', data: ['steps'] })).toEqual([]);
    // Android has no rings. The app says that they're all it reads, so it's
    // missing nothing, and more data would be more than it uses.
    expect(messages({ reason: 'Rings', data: ['activityRings'] })).toEqual([]);

    // An iOS build needs the reason alone, and following its message mustn't
    // have the Android app ask to read the data too.
    const [onIos] = messages(undefined, ['ios']);
    expect(onIos).toContain('no permissions.health, so the iOS app leaves');
    expect(onIos).toContain(
      'add "permissions": { "health": "Shows your steps and your sleep" } to',
    );
    expect(onIos).not.toContain('"data"');
    expect(messages('Steps', ['ios'])).toEqual([]);
    expect(messages(undefined, ['android'])[0]).toContain(fix);
  });

  it('says what Android needs beside the reason to read reminders', () => {
    const usages = DEVICE_FEATURE_RULES.flatMap((rule, index) =>
      rule.service === 'LynxReminders'
        ? [{ rule: index, label: 'LynxReminders', files: ['/app/src/app.ts'] }]
        : [],
    );
    const messages = (reminders?: unknown, apps?: readonly App[]) =>
      deviceFeatureCheckMessages(
        usages,
        { permissions: { reminders } },
        '/app',
        apps,
      );
    const fix =
      '"permissions": { "reminders": { "reason": "Shows what is due today", "googleTasks": true } }';

    // Once for both, for an app that sets nothing.
    expect(messages()).toEqual([
      expect.stringContaining(
        'no permissions.reminders, so the iOS and Android',
      ),
    ]);
    expect(messages()[0]).toContain(fix);
    for (const reminders of ['Due', { reason: 'Due' }]) {
      expect(messages(reminders)).toEqual([
        expect.stringContaining(
          'no permissions.reminders.googleTasks, so the Android app leaves out its native code',
        ),
      ]);
      expect(messages(reminders)[0]).toContain(fix);
    }
    // Either answer is one: an app can want them on iOS alone.
    for (const googleTasks of [true, false]) {
      expect(messages({ reason: 'Due', googleTasks })).toEqual([]);
    }

    // An iOS build needs the reason alone, and following its message mustn't
    // put Google's library in the Android app.
    const [onIos] = messages(undefined, ['ios']);
    expect(onIos).toContain('no permissions.reminders, so the iOS app leaves');
    expect(onIos).toContain(
      'add "permissions": { "reminders": "Shows what is due today" } to',
    );
    expect(onIos).not.toContain('googleTasks');
    expect(messages('Due', ['ios'])).toEqual([]);
    expect(messages(undefined, ['android'])[0]).toContain(fix);
  });

  describe('LynxWeather', () => {
    const file = '/app/src/app.config.ts';
    const usesOf = (code: string) => {
      const collector = createDeviceFeatureUsageCollector();
      collector.record(file, code);
      return collector.usesIn([file]);
    };
    const weather = `import { LynxWeather } from '@blotch/angular-lynx';
export const uses = [LynxWeather];`;
    const withToken = `import { LynxWeather, provideWeatherToken } from '@blotch/angular-lynx';
export const uses = [LynxWeather, provideWeatherToken(() => token())];`;
    const messages = (
      code: string,
      options: Record<string, unknown>,
      ...apps: ('ios' | 'android')[]
    ) => deviceFeatureCheckMessages(usesOf(code), options, '/app', apps);

    it('asks an iOS build for the setting, when the app gives no token either', () => {
      expect(messages(weather, {}, 'ios')).toEqual([
        `LynxWeather is used in src/app.config.ts, but angular.json's build options have no weather, so the iOS app leaves out its native code: forecast() rejects with unavailable. To fix it, add "weather": true to the build options. If that code never runs in the iOS or Android app, set "deviceFeatureChecks": "off".`,
      ]);
      expect(messages(weather, { weather: true }, 'ios')).toEqual([]);
      expect(messages(withToken, {}, 'ios')).toEqual([]);
    });

    it('asks an Android build for the token, whatever the setting', () => {
      for (const options of [{}, { weather: true }]) {
        expect(messages(weather, options, 'android')).toEqual([
          `LynxWeather is used in src/app.config.ts, but the app never calls provideWeatherToken(), so in the Android app forecast() rejects with unavailable. To fix it, add provideWeatherToken(() => …) to the app's providers. If that code never runs in the iOS or Android app, set "deviceFeatureChecks": "off".`,
        ]);
      }
      expect(messages(withToken, {}, 'android')).toEqual([]);
    });

    it('asks for both without a platform, each for its own app', () => {
      expect(messages(weather, {}, 'ios', 'android')).toEqual([
        expect.stringContaining('add "weather": true to the build options'),
        expect.stringContaining("to the app's providers"),
      ]);
      expect(messages(weather, { weather: true }, 'ios', 'android')).toEqual([
        expect.stringContaining('provideWeatherToken()'),
      ]);
    });

    it('says nothing of a token alone', () => {
      expect(
        messages(
          `import { provideWeatherToken } from '@blotch/angular-lynx';
export const uses = provideWeatherToken(() => token());`,
          {},
          'ios',
          'android',
        ),
      ).toEqual([]);
    });
  });

  it('says what Android needs beside the reason to read the photos, until the app decides', () => {
    const usages = DEVICE_FEATURE_RULES.flatMap((rule, index) =>
      rule.service === 'LynxPhotoAlbums'
        ? [
            {
              rule: index,
              label: 'LynxPhotoAlbums',
              files: ['/app/src/app/app.ts'],
            },
          ]
        : [],
    );
    const messages = (photos?: unknown, apps?: readonly App[]) =>
      deviceFeatureCheckMessages(
        usages,
        { permissions: { photos } },
        '/app',
        apps,
      );
    const fix =
      '"permissions": { "photos": { "reason": "Shows the album you choose", "android": true } }';

    // Once for both, for an app that sets nothing.
    expect(messages()).toEqual([
      expect.stringContaining('no permissions.photos, so the iOS and Android'),
    ]);
    expect(messages()[0]).toContain(fix);
    // The reason alone is for iOS.
    for (const photos of ['Albums', { reason: 'Albums' }]) {
      expect(messages(photos)).toEqual([
        expect.stringContaining(
          'no permissions.photos.android, so the Android app leaves out its native code',
        ),
      ]);
      expect(messages(photos)[0]).toContain(fix);
      expect(messages(photos)[0]).toContain('"android": false leaves them out');
    }
    for (const android of [true, false]) {
      expect(messages({ reason: 'Albums', android })).toEqual([]);
    }

    // An iOS build needs the reason alone, and following its message mustn't
    // have the Android app ask for the photos too.
    expect(messages(undefined, ['ios'])).toEqual([
      expect.stringContaining('no permissions.photos, so the iOS app leaves'),
    ]);
    const [onIos] = messages(undefined, ['ios']);
    expect(onIos).toContain(
      'add "permissions": { "photos": "Shows the album you choose" } to',
    );
    expect(onIos).not.toMatch(/"android"|Google Play/);
    expect(messages('Albums', ['ios'])).toEqual([]);
    expect(messages(undefined, ['android'])[0]).toContain(fix);
  });

  it('says nothing about the apps the build options no longer decide', () => {
    // An Android build, or an ejected iOS project, has no use for Sign in
    // with Apple's setting.
    expect(
      deviceFeatureCheckMessages([usage('LynxAppleSignIn')], {}, '/app', [
        'android',
      ]),
    ).toEqual([]);
    expect(
      deviceFeatureCheckMessages([usage('LynxNfc')], {}, '/app', ['android']),
    ).toEqual([
      expect.stringContaining('so the Android app leaves out its native code'),
    ]);
  });

  it('counts the files past three', () => {
    const files = ['a', 'b', 'c', 'd', 'e'].map(
      (name) => `/app/src/${name}.ts`,
    );
    expect(
      deviceFeatureCheckMessages([usage('LynxNfc', files)], {}, '/app')[0],
    ).toContain('is used in src/a.ts, src/b.ts, src/c.ts and 2 more,');
  });
});

type Module = {
  nameForCondition(): string | null | undefined;
  layer?: string;
};

const runPlugin = (
  modules: Module[],
  {
    level = 'warning' as 'warning' | 'error',
    cache = undefined as unknown,
    buildOptions = {} as Record<string, unknown>,
    collector = createDeviceFeatureUsageCollector(),
    apps = ['ios', 'android'] as ('ios' | 'android')[],
  } = {},
) => {
  let finishModules: ((modules: Module[]) => void) | undefined;
  const compilation = {
    errors: [] as Error[],
    warnings: [] as Error[],
    hooks: {
      finishModules: {
        tap: (_: string, fn: (modules: Module[]) => void) => {
          finishModules = fn;
        },
      },
    },
  };
  const compiler = {
    options: { cache },
    hooks: {
      thisCompilation: {
        tap: (_: string, fn: (c: typeof compilation) => void) =>
          fn(compilation),
      },
    },
  };
  new DeviceFeatureChecksPlugin({
    collector,
    level,
    buildOptions,
    rootPath: '/app',
    apps,
  }).apply(compiler as never);
  finishModules?.(modules);
  return compilation;
};

const module = (file: string, layer: string = LAYERS.MAIN_THREAD): Module => ({
  nameForCondition: () => file,
  layer,
});

describe('DeviceFeatureChecksPlugin', () => {
  const collector = createDeviceFeatureUsageCollector();
  collector.record(
    '/app/src/scan.ts',
    `import { LynxNfc } from '@blotch/angular-lynx'; export const p = [LynxNfc];`,
  );

  it("warns about what the main thread's modules use", () => {
    const { warnings, errors } = runPlugin([module('/app/src/scan.ts')], {
      collector,
    });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.name).toBe('DeviceFeatureCheckWarning');
    expect(warnings[0]?.message).toContain('LynxNfc is used in src/scan.ts');
  });

  it("fails the build with 'error'", () => {
    const { warnings, errors } = runPlugin([module('/app/src/scan.ts')], {
      collector,
      level: 'error',
    });
    expect(warnings).toEqual([]);
    expect(errors[0]?.name).toBe('DeviceFeatureCheckError');
  });

  it('says nothing once angular.json turns the feature on', () => {
    const { warnings } = runPlugin([module('/app/src/scan.ts')], {
      collector,
      buildOptions: { permissions: { nfc: 'Reads tags' } },
    });
    expect(warnings).toEqual([]);
  });

  it("leaves out the background thread's copy, and a module rspack didn't bundle", () => {
    const { warnings } = runPlugin(
      [
        module('/app/src/scan.ts', LAYERS.BACKGROUND),
        { nameForCondition: () => undefined, layer: LAYERS.MAIN_THREAD },
      ],
      { collector },
    );
    expect(warnings).toEqual([]);
  });

  it("says nothing with rspack's persistent cache, whose modules aren't transformed again", () => {
    const { warnings } = runPlugin([module('/app/src/scan.ts')], {
      collector,
      cache: { type: 'persistent' },
    });
    expect(warnings).toEqual([]);
  });
});

/**
 * A project folder whose `platforms` are ejected.
 */
const projects: string[] = [];
const projectWith = (...ejected: string[]): string => {
  const root = mkdtempSync(path.join(tmpdir(), 'device-feature-checks-'));
  projects.push(root);
  for (const platform of ejected) {
    mkdirSync(path.join(root, platform));
    writeFileSync(path.join(root, platform, EJECT_MARKER), '');
  }
  return root;
};
afterEach(() => {
  for (const root of projects.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('checkedApps', () => {
  it('checks the apps --platform builds, or both', () => {
    const root = projectWith();
    expect(checkedApps({}, root)).toEqual(['ios', 'android']);
    expect(checkedApps({ platform: 'all' }, root)).toEqual(['ios', 'android']);
    expect(checkedApps({ platform: 'ios' }, root)).toEqual(['ios']);
    expect(checkedApps({ platform: 'android' }, root)).toEqual(['android']);
  });

  it('leaves out an ejected app, which keeps the features it was ejected with', () => {
    expect(checkedApps({}, projectWith('ios'))).toEqual(['android']);
    expect(checkedApps({ platform: 'ios' }, projectWith('ios'))).toEqual([]);
    // A folder without the marker isn't an ejected project.
    const root = projectWith();
    mkdirSync(path.join(root, 'android'));
    expect(checkedApps({}, root)).toEqual(['ios', 'android']);
  });

  it("uses the native build's marker", () => {
    expect(
      readFileSync(path.join(PACKAGES_DIR, 'native/src/generate.ts'), 'utf8'),
    ).toContain(`export const EJECT_MARKER = '${EJECT_MARKER}';`);
  });
});

describe('applyDeviceFeatureChecks', () => {
  const apply = (
    level: 'warning' | 'off',
    buildOptions: Record<string, unknown> | undefined,
    projectRoot = projectWith(),
  ) => {
    let modify:
      | ((chain: unknown, utils: { environment: { name: string } }) => void)
      | undefined;
    const modifyBundlerChain = vi.fn((fn: never) => (modify = fn));
    applyDeviceFeatureChecks(
      { modifyBundlerChain, context: { rootPath: '/app' } } as never,
      {
        level,
        buildOptions,
        projectRoot,
        collector: createDeviceFeatureUsageCollector(),
      },
    );
    return { modifyBundlerChain, modify: () => modify };
  };

  it('adds the plugin to the lynx environment alone', () => {
    const { modify } = apply('warning', { permissions: {} });
    const use = vi.fn();
    const chain = { plugin: vi.fn(() => ({ use })) };
    modify()!(chain, { environment: { name: 'web' } });
    expect(chain.plugin).not.toHaveBeenCalled();
    modify()!(chain, { environment: { name: 'lynx' } });
    expect(use).toHaveBeenCalledWith(DeviceFeatureChecksPlugin, [
      expect.objectContaining({
        level: 'warning',
        rootPath: '/app',
        apps: ['ios', 'android'],
      }),
    ]);
  });

  it('adds nothing when no app it builds takes its features from angular.json', () => {
    expect(
      apply('warning', {}, projectWith('ios', 'android')).modifyBundlerChain,
    ).not.toHaveBeenCalled();
    expect(
      apply('warning', { platform: 'android' }, projectWith('android'))
        .modifyBundlerChain,
    ).not.toHaveBeenCalled();
  });

  it("adds nothing with 'off', or outside the Angular CLI, which has no settings to check", () => {
    expect(apply('off', {}).modifyBundlerChain).not.toHaveBeenCalled();
    expect(
      apply('warning', undefined).modifyBundlerChain,
    ).not.toHaveBeenCalled();
  });
});

describe('DEVICE_FEATURE_RULES', () => {
  /**
   * Every TypeScript file of the runtime's source, its tests left out.
   */
  const runtimeSource = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return runtimeSource(file);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
        ? [file]
        : [];
    });
  // Each class of the runtime: whether it's exported, its methods, and the
  // class it extends, whose methods it has too.
  const classes = new Map<
    string,
    { exported: boolean; methods: string[]; base?: string }
  >();
  for (const file of runtimeSource(
    path.join(PACKAGES_DIR, 'runtime/src/lib'),
  )) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
    );
    for (const statement of source.statements) {
      const exported =
        ts.canHaveModifiers(statement) &&
        (ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
          false);
      if (ts.isVariableStatement(statement)) {
        // A provider function, which has no methods a rule can name.
        for (const { name } of statement.declarationList.declarations) {
          if (ts.isIdentifier(name)) {
            classes.set(name.text, { exported, methods: [] });
          }
        }
      }
      if (!ts.isClassDeclaration(statement) || !statement.name) continue;
      const base = statement.heritageClauses
        ?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
        ?.types[0]?.expression.getText(source);
      classes.set(statement.name.text, {
        exported,
        methods: statement.members.flatMap((member) =>
          ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)
            ? [member.name.text]
            : [],
        ),
        base,
      });
    }
  }
  const methodsOf = (name: string | undefined): string[] => {
    const found = name === undefined ? undefined : classes.get(name);
    return found ? [...found.methods, ...methodsOf(found.base)] : [];
  };
  const schema = JSON.parse(
    readFileSync(
      path.join(PACKAGES_DIR, 'build/builders/application/schema.json'),
      'utf8',
    ),
  ) as {
    properties: Record<string, { properties?: Record<string, unknown> }>;
  };

  it("names the runtime's services and functions, and their methods", () => {
    for (const rule of DEVICE_FEATURE_RULES) {
      expect(classes.get(rule.service)?.exported, rule.service).toBe(true);
      // On the service itself, so a method of the same name on another
      // service doesn't keep a renamed one in the rules.
      expect(methodsOf(rule.service), rule.service).toEqual(
        expect.arrayContaining([...(rule.methods ?? [])]),
      );
      if (rule.provider) {
        const { name } = rule.provider;
        expect(classes.get(name)?.exported, name).toBe(true);
        // Looked for by a rule of its own.
        expect(DEVICE_FEATURE_RULES.map(({ service }) => service)).toContain(
          name,
        );
      }
    }
  });

  it('names settings the application builder takes', () => {
    for (const rule of DEVICE_FEATURE_RULES) {
      for (const setting of rule.needs) {
        const [option, key] = setting.name.split('.');
        expect(schema.properties, setting.name).toHaveProperty([option!]);
        if (key) {
          expect(
            schema.properties[option!]?.properties,
            setting.name,
          ).toHaveProperty([key]);
        }
      }
    }
  });
});
