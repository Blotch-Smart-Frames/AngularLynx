import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MainThreadElement } from '../main-thread/main-thread-element';
import type { ElementRef } from '../types/lynx';
import { LynxElement } from './lynx-element';

// A main-thread script's setAttribute() goes through the element's
// LynxElement (see script-attributes.ts).
describe('a main-thread script’s attributes', () => {
  let ref: ElementRef;
  let nextUid = 1;

  beforeEach(() => {
    ref = {} as ElementRef;
    // Each ref gets its own id, as LynxElement's registry needs.
    const uidByRef = new WeakMap<object, number>();
    vi.stubGlobal(
      '__GetElementUniqueID',
      vi.fn((element: object) => {
        let id = uidByRef.get(element);
        if (id == null) uidByRef.set(element, (id = nextUid++));
        return id;
      }),
    );
    vi.stubGlobal('__SetAttribute', vi.fn());
    vi.stubGlobal('__SetDataset', vi.fn());
    vi.stubGlobal('__SetInlineStyles', vi.fn());
    vi.stubGlobal('__AddInlineStyle', vi.fn());
    vi.stubGlobal('__FlushElementTree', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The element keeps it for a rebuilt native element (see
  // lynx-element-recreate.test.ts).
  it('are set by the element, and flushed', async () => {
    new LynxElement(ref);

    new MainThreadElement(ref).setAttribute('accessibility-label', 'Tapped');

    expect(__SetAttribute).toHaveBeenCalledWith(
      ref,
      'accessibility-label',
      'Tapped',
    );
    await Promise.resolve();
    expect(__FlushElementTree).toHaveBeenCalled();
  });

  // __SetAttribute takes no data-* attribute: Lynx keeps them in the
  // element's dataset.
  it('put a data-* attribute in the dataset, as a template’s does', () => {
    new LynxElement(ref);

    new MainThreadElement(ref).setAttribute('data-state', 'open');

    expect(__SetDataset).toHaveBeenCalledWith(ref, { state: 'open' });
    expect(__SetAttribute).not.toHaveBeenCalled();
  });

  // As a template's style="…" sits under its [style.x] bindings, and
  // Renderer2's setAttribute('style') does: a style set one at a time is
  // changed the same way.
  it('put a whole style under the styles set one at a time', () => {
    new LynxElement(ref);
    const script = new MainThreadElement(ref);
    script.setStyleProperty('opacity', '0');

    script.setAttribute('style', 'opacity: 1; color: red');

    expect(__SetInlineStyles).toHaveBeenLastCalledWith(
      ref,
      'opacity: 1; color: red',
    );
    expect(__AddInlineStyle).toHaveBeenLastCalledWith(ref, 'opacity', '0');
  });

  it('go straight to native on an element no LynxElement drives', () => {
    new LynxElement(ref);
    const other = {} as ElementRef;

    new MainThreadElement(other).setAttribute('accessibility-label', 'Other');

    expect(__SetAttribute).toHaveBeenCalledWith(
      other,
      'accessibility-label',
      'Other',
    );
  });
});
