import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxElement } from '../lynx-element';
import type { ElementRef } from '../types/lynx';
import { markPlatform, platformClassOf } from './page-platform';

describe('platformClassOf', () => {
  it('names the class after the platform Lynx reports, in lower case', () => {
    expect(platformClassOf('iOS')).toBe('platform-ios');
    expect(platformClassOf('Android')).toBe('platform-android');
    expect(platformClassOf('Harmony')).toBe('platform-harmony');
    expect(platformClassOf('macOS')).toBe('platform-macos');
    expect(platformClassOf('windows')).toBe('platform-windows');
    expect(platformClassOf('web')).toBe('platform-web');
  });

  // A platform a later Lynx adds gets its class without a change here.
  it('names a platform it has never heard of, as a class Lynx can match', () => {
    expect(platformClassOf('Vision OS')).toBe('platform-vision-os');
  });

  it('gives no class when Lynx reports no platform', () => {
    expect(platformClassOf(undefined)).toBeUndefined();
    expect(platformClassOf('')).toBeUndefined();
  });
});

describe('markPlatform', () => {
  let classes: WeakMap<object, string[]>;
  const page = (): LynxElement => new LynxElement({} as ElementRef);
  const classesOf = (element: LynxElement): string[] =>
    classes.get(element.element) ?? [];

  beforeEach(() => {
    let nextId = 1;
    const ids = new WeakMap<object, number>();
    classes = new WeakMap();
    globalThis.__GetElementUniqueID = vi.fn((ref: object) => {
      if (!ids.has(ref)) ids.set(ref, nextId++);
      return ids.get(ref)!;
    });
    globalThis.__AddClass = vi.fn((ref: object, name: string) => {
      classes.set(ref, [...(classes.get(ref) ?? []), name]);
    });
    globalThis.__GetClasses = vi.fn((ref: object) => classes.get(ref) ?? []);
    globalThis.__SetClasses = vi.fn(
      (ref: object, value: string | undefined) => {
        classes.set(ref, (value ?? '').split(' ').filter(Boolean));
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The native main thread has only lynx.SystemInfo.
  it("gives the page its platform's class from lynx.SystemInfo", () => {
    vi.stubGlobal('lynx', { SystemInfo: { platform: 'iOS' } });
    const root = page();

    markPlatform(root);

    expect(classesOf(root)).toEqual(['platform-ios']);
  });

  // Lynx for Web and the background thread have the global.
  it('reads the global SystemInfo where lynx has none', () => {
    vi.stubGlobal('lynx', {});
    vi.stubGlobal('SystemInfo', { platform: 'web' });
    const root = page();

    markPlatform(root);

    expect(classesOf(root)).toEqual(['platform-web']);
  });

  it('gives no class where there is no SystemInfo', () => {
    vi.stubGlobal('lynx', undefined);
    vi.stubGlobal('SystemInfo', undefined);
    const root = page();

    markPlatform(root);

    expect(classesOf(root)).toEqual([]);
  });
});
