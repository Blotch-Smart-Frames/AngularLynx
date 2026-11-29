// JIT-compiles the test component, which registerHostElement reads the
// selector of.
import '@angular/compiler';
import { Component } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { registerHostElement } from './host-elements';
import { isNativeElement, registerNativeElement } from './native-elements';

describe('registerNativeElement', () => {
  it('makes each tag one the host draws itself', () => {
    registerNativeElement('test-switch', 'test-map');

    expect(isNativeElement('test-switch')).toBe(true);
    expect(isNativeElement('test-map')).toBe(true);
    expect(isNativeElement('test-other')).toBe(false);
  });

  it('can register a tag twice, as two imports of a library would', () => {
    registerNativeElement('test-twice');
    registerNativeElement('test-twice');

    expect(isNativeElement('test-twice')).toBe(true);
  });

  it("refuses a tag the runtime creates itself, which it'd never reach", () => {
    expect(() => registerNativeElement('blur-view')).toThrow(
      'registerNativeElement: <blur-view> is a Lynx element the runtime creates itself.',
    );
    expect(() => registerNativeElement('scroll-view')).toThrow(
      'registerNativeElement: <scroll-view> is a Lynx element the runtime creates itself.',
    );
  });

  it("refuses a component's host, which createElement() makes another element", () => {
    @Component({ selector: 'test-caption', template: '' })
    class TestCaption {}
    registerHostElement(TestCaption, 'text');

    expect(() => registerNativeElement('test-caption')).toThrow(
      "registerNativeElement: <test-caption> is a component's host, which registerHostElement() made a <text>.",
    );
  });

  it('takes any hyphen a custom element name may have, as HTML does', () => {
    registerNativeElement('test--double', 'test-trailing-', 'test-2d');

    expect(isNativeElement('test--double')).toBe(true);
    expect(isNativeElement('test-trailing-')).toBe(true);
    expect(isNativeElement('test-2d')).toBe(true);
  });

  it('refuses a name without a hyphen, as the HTML tags the runtime maps have', () => {
    for (const tag of ['view', 'div', 'switch', 'Native-Switch']) {
      expect(() => registerNativeElement(tag)).toThrow(
        `registerNativeElement: "${tag}" isn't a custom element's name, such as 'native-switch': lowercase, with a hyphen.`,
      );
    }
  });

  it("refuses a name that doesn't start with a letter, or has a character a class or type selector would need escaped", () => {
    for (const tag of [
      '-test',
      '2d-test',
      'test_under-score',
      'test.dot-ted',
    ]) {
      expect(() => registerNativeElement(tag)).toThrow(
        `registerNativeElement: "${tag}" isn't a custom element's name, such as 'native-switch': lowercase, with a hyphen.`,
      );
    }
  });
});
