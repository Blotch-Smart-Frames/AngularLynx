import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementRef } from '../types/lynx';
import { LynxElement } from './lynx-element';
import { isStickyPosition, STICKY_STYLE } from './sticky';

describe('isStickyPosition', () => {
  it.each([
    'sticky',
    'STICKY',
    ' sticky ',
    'sticky !important',
    'sticky!important',
  ])('is true for %j', (value) => {
    expect(isStickyPosition(value)).toBe(true);
  });

  it.each(['relative', 'fixed', 'var(--position)', '', null, undefined, 0])(
    'is false for %j',
    (value) => {
      expect(isStickyPosition(value)).toBe(false);
    },
  );
});

describe('a sticky element', () => {
  let element: LynxElement;
  /** The element's inline style as native has it. */
  let native: Map<string, string>;

  beforeEach(() => {
    const uidByRef = new WeakMap<object, number>();
    let nextUid = 1;
    globalThis.__GetElementUniqueID = vi.fn((ref: object) => {
      let id = uidByRef.get(ref);
      if (id == null) {
        id = nextUid++;
        uidByRef.set(ref, id);
      }
      return id;
    });
    native = new Map();
    // __SetInlineStyles replaces the whole inline style, and
    // __AddInlineStyle sets or (with null) removes one property.
    globalThis.__SetInlineStyles = vi.fn((_ref, style: unknown) => {
      native = new Map();
      for (const declaration of String(style ?? '').split(';')) {
        const colon = declaration.indexOf(':');
        if (colon < 0) continue;
        native.set(
          declaration.slice(0, colon).trim(),
          declaration.slice(colon + 1).trim(),
        );
      }
    });
    globalThis.__AddInlineStyle = vi.fn(
      (_ref, key: string | number, value: unknown) => {
        if (value == null) native.delete(String(key));
        else native.set(String(key), String(value));
      },
    );
    element = new LynxElement({} as ElementRef);
  });

  // Android drops what comes after a sticky element without one (issue
  // #1291, see sticky.ts).
  it('gets a z-index from style="..."', () => {
    element.setInlineStyles('position: sticky; top: 0');

    expect(Object.fromEntries(native)).toEqual({
      'z-index': '1',
      position: 'sticky',
      top: '0',
    });
  });

  it("keeps the app's own z-index", () => {
    element.setInlineStyles('position: sticky; z-index: 5');

    expect(native.get('z-index')).toBe('5');
    expect(globalThis.__SetInlineStyles).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(STICKY_STYLE),
    );
  });

  it('gets one from a [style.position] binding, until the app sets its own', () => {
    element.setStyle('position', 'sticky');
    expect(Object.fromEntries(native)).toEqual({
      'z-index': '1',
      position: 'sticky',
    });

    element.setStyle('z-index', '3');
    expect(native.get('z-index')).toBe('3');

    // The app's goes, and the element is still sticky.
    element.removeStyle('z-index');
    expect(native.get('z-index')).toBe('1');

    element.setStyle('position', 'relative');
    expect(Object.fromEntries(native)).toEqual({ position: 'relative' });
  });

  it('gets one from a [style.position.important] binding', () => {
    element.setStyle('position', 'sticky !important');

    expect(native.get('z-index')).toBe('1');
  });

  it('loses it with the binding', () => {
    element.setStyle('position', 'sticky');
    element.removeStyle('position');

    expect(Object.fromEntries(native)).toEqual({});
  });

  it('loses it when a binding overrides style="position: sticky"', () => {
    element.setInlineStyles('position: sticky');
    element.setStyle('position', 'static');

    expect(Object.fromEntries(native)).toEqual({ position: 'static' });
  });

  // A removal of a z-index the app never set would otherwise go to native,
  // which takes the runtime's away with it.
  it('keeps it when the app removes a z-index it never set', () => {
    element.setInlineStyles('position: sticky');
    element.removeStyle('z-index');
    element.removeStyle('z-index');

    expect(native.get('z-index')).toBe('1');
  });

  it('loses it with style="..."', () => {
    element.setInlineStyles('position: sticky');
    element.setInlineStyles('top: 0');

    expect(Object.fromEntries(native)).toEqual({ top: '0' });
  });

  it('keeps it while its other styles change', () => {
    element.setInlineStyles('position: sticky');
    element.setStyle('color', 'red');
    element.removeStyle('color');

    expect(Object.fromEntries(native)).toEqual({
      'z-index': '1',
      position: 'sticky',
    });
  });
});
