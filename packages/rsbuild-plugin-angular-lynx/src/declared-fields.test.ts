import { describe, expect, it } from 'vitest';
import {
  initializeDeclaredFields,
  isAngularPackageModule,
} from './declared-fields';

describe('initializeDeclaredFields', () => {
  it('gives each public field declared without a value `void 0`, static ones too', () => {
    expect(
      initializeDeclaredFields(
        'class A {\n  headers;\n  static x;\n  status = 200;\n}',
        'a.mjs',
      ),
    ).toBe(
      'class A {\n  headers = void 0;\n  static x = void 0;\n  status = 200;\n}',
    );
  });

  it('gives a field with a computed name, or none between it and the next, its value too', () => {
    expect(initializeDeclaredFields('class A { [key]\n b }', 'a.mjs')).toBe(
      'class A { [key] = void 0\n b = void 0 }',
    );
  });

  it('leaves private fields, accessors and methods alone', () => {
    const code =
      'class A { #p; accessor x; m() {} get y() { return 1; } static { this.z = 1; } }';

    expect(initializeDeclaredFields(code, 'a.mjs')).toBe(code);
  });

  it('finds the fields of class expressions and nested classes', () => {
    expect(
      initializeDeclaredFields(
        'const A = class { a; m() { return class { b; }; } };',
        'a.mjs',
      ),
    ).toBe(
      'const A = class { a = void 0; m() { return class { b = void 0; }; } };',
    );
  });

  it('returns the code itself when it has no class, or no field to give a value', () => {
    const plain = 'const a = { b: 1 };';
    const valued = 'class A { a = 1; }';

    expect(initializeDeclaredFields(plain, 'a.mjs')).toBe(plain);
    expect(initializeDeclaredFields(valued, 'a.mjs')).toBe(valued);
  });

  it('keeps every line where it was', () => {
    const code = 'class A {\n  a;\n  b;\n}\nfoo();';

    expect(initializeDeclaredFields(code, 'a.mjs').split('\n')).toHaveLength(5);
  });
});

describe('isAngularPackageModule', () => {
  it.each([
    '/app/node_modules/@angular/core/fesm2022/core.mjs',
    '/app/node_modules/@angular/common/fesm2022/http.mjs',
    '/app/node_modules/.pnpm/@angular+core@22.3.0/node_modules/@angular/core/fesm2022/core.mjs',
    'C:\\app\\node_modules\\@angular\\router\\fesm2022\\router.mjs',
  ])('matches a module of an Angular package: %s', (path) => {
    expect(isAngularPackageModule(path)).toBe(true);
  });

  it.each([
    '/app/src/app/app.ts',
    '/app/node_modules/rxjs/dist/esm/index.js',
    '/app/node_modules/@blotch/angular-lynx/fesm2022/blotch-angular-lynx.mjs',
    // A package Angular's depends on, inside an Angular package's folder.
    '/app/node_modules/@angular/build/node_modules/lodash/index.js',
    '/app/src/@angular/notes.ts',
  ])("doesn't match anything else: %s", (path) => {
    expect(isAngularPackageModule(path)).toBe(false);
  });
});
