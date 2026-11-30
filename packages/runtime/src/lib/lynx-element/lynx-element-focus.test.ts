import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxElement } from './lynx-element';

/**
 * focus(), blur() and compareDocumentPosition(): the DOM methods Angular's
 * Signal Forms calls on a bound field's element (FormField.focus(),
 * focusBoundControl()).
 */
describe('LynxElement focus', () => {
  beforeEach(() => {
    let nextUid = 1;
    const idsByRef = new WeakMap<object, number>();
    vi.stubGlobal('__GetElementUniqueID', (ref: object) => {
      if (!idsByRef.has(ref)) idsByRef.set(ref, nextUid++);
      return idsByRef.get(ref);
    });
  });

  it("focus() calls the field's focus UI method", () => {
    const element = new LynxElement({} as never);
    const invoke = vi.spyOn(element, 'invoke').mockImplementation(() => {});

    element.focus({ preventScroll: true });

    expect(invoke).toHaveBeenCalledWith('focus');
  });

  it("blur() calls the field's blur UI method", () => {
    const element = new LynxElement({} as never);
    const invoke = vi.spyOn(element, 'invoke').mockImplementation(() => {});

    element.blur();

    expect(invoke).toHaveBeenCalledWith('blur');
  });

  it('compareDocumentPosition() orders elements as Angular placed them', () => {
    const parent = new LynxElement({} as never);
    const first = new LynxElement({} as never);
    const second = new LynxElement({} as never);
    vi.spyOn(parent, 'parentNode').mockReturnValue(null);
    vi.spyOn(first, 'parentNode').mockReturnValue(parent);
    vi.spyOn(second, 'parentNode').mockReturnValue(parent);
    vi.spyOn(first, 'nextSibling').mockReturnValue(second);
    vi.spyOn(second, 'nextSibling').mockReturnValue(null);

    expect(first.compareDocumentPosition(second)).toBe(4);
    expect(second.compareDocumentPosition(first)).toBe(2);
  });
});
