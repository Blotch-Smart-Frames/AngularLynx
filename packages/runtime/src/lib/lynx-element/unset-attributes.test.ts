// What a removal sends native, by what the element is known to have (see
// LynxElement's #removePlainAttribute). Lynx hands a removal to the native
// setter as a null, which some don't read as "never set", so an attribute the
// element never had sends none. What apps see of it is in the testing
// library's unset-attributes.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_BLUR_CAPTURE_TARGET } from '../lynx-document/android-blur-capture';
import type { ElementRef } from '../types/lynx';
import { LynxElement } from './lynx-element';

type FakeEl = {
  id: number;
  parent: FakeEl | null;
  children: FakeEl[];
  attrs: Map<string, unknown>;
};

let nextId = 1;
/** The attribute writes native got: [element id, name, value]. */
let writes: unknown[][] = [];

const makeEl = (attrs: Record<string, unknown> = {}): FakeEl => ({
  id: nextId++,
  parent: null,
  children: [],
  attrs: new Map(Object.entries(attrs)),
});

const readAttribute = vi.fn(
  (n: FakeEl, name: string): unknown => n.attrs.get(name) ?? null,
);

const detach = (child: FakeEl): void => {
  child.parent?.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
};

/**
 * An element LynxDocument made.
 */
const made = (tag: string, attrs?: Record<string, unknown>): LynxElement =>
  LynxElement.made(makeEl(attrs) as unknown as ElementRef, tag);

/**
 * The wrapper of an element that was there already, as a snapshot's is.
 */
const found = (tag: string, attrs?: Record<string, unknown>): LynxElement => {
  const el = new LynxElement(makeEl(attrs) as unknown as ElementRef);
  el.tagName = tag;
  return el;
};

const id = (el: LynxElement): number => (el.element as unknown as FakeEl).id;

const flush = (): void => LynxElement.commitPendingAttributeRemovals();

describe('taking away an attribute', () => {
  beforeEach(() => {
    writes = [];
    readAttribute.mockClear();
    vi.stubGlobal('__GetElementUniqueID', (n: FakeEl) => n.id);
    vi.stubGlobal('__GetParent', (n: FakeEl) => n.parent);
    vi.stubGlobal('__FirstElement', (n: FakeEl) => n.children[0] ?? null);
    vi.stubGlobal('__CreateView', () => makeEl());
    vi.stubGlobal('__CreateElement', () => makeEl());
    vi.stubGlobal('__AppendElement', (parent: FakeEl, child: FakeEl) => {
      detach(child);
      parent.children.push(child);
      child.parent = parent;
    });
    vi.stubGlobal('__RemoveElement', (_: FakeEl, child: FakeEl) =>
      detach(child),
    );
    vi.stubGlobal('__FlushElementTree', () => {});
    vi.stubGlobal('__GetAttributeByName', readAttribute);
    vi.stubGlobal(
      '__SetAttribute',
      (n: FakeEl, name: string, value: unknown) => {
        writes.push([n.id, name, value]);
        if (value == null) n.attrs.delete(name);
        else n.attrs.set(name, value);
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends nothing for one the element never had, and asks native nothing', () => {
    const el = made('view');

    el.setAttribute('name', undefined);
    el.removeAttribute('flatten');
    flush();

    expect(writes).toEqual([]);
    expect(readAttribute).not.toHaveBeenCalled();
  });

  it('sends one null for each time it was set', () => {
    const el = made('view');

    for (const value of ['a', null, undefined, 'b', null]) {
      el.setAttribute('name', value);
      flush();
    }

    expect(writes.map(([, , value]) => value)).toEqual(['a', null, 'b', null]);
  });

  it('still sends one null when it is cleared twice before the flush', () => {
    const el = made('view');
    el.setAttribute('name', 'a');

    el.setAttribute('name', null);
    el.setAttribute('name', undefined);
    flush();

    expect(writes.map(([, , value]) => value)).toEqual(['a', null]);
  });

  // The runtime writes a <text>'s `text` itself for the text it draws alone.
  it("always sends a <text>'s text", () => {
    const el = made('text');

    el.setAttribute('text', null);
    flush();

    expect(writes).toEqual([[id(el), 'text', null]]);
  });

  it('leaves a default LynxDocument gave the element, until the app sets its own', () => {
    const el = made('blur-view', { 'android-capture-target': 'page' });

    el.setAttribute('android-capture-target', undefined);
    flush();
    expect(writes).toEqual([]);

    el.setAttribute('android-capture-target', 'photo');
    el.setAttribute('android-capture-target', undefined);
    flush();
    expect(writes.map(([, , value]) => value)).toEqual(['photo', null]);
  });

  it("takes away what a server render's element has, and nothing else", () => {
    const el = found('textarea', { 'confirm-type': 'send' });

    el.setAttribute('confirm-type', undefined);
    el.setAttribute('input-filter', undefined);
    flush();
    el.setAttribute('confirm-type', null);
    flush();

    expect(writes).toEqual([[id(el), 'confirm-type', null]]);
  });

  // Lynx's C++ list never hears of a removal, and kept the old value (#1681).
  it.each([
    ['list-type', 'flow', 'single'],
    ['scroll-orientation', 'horizontal', 'vertical'],
    ['span-count', 2, 1],
    ['preload-buffer-count', 4, 0],
    ['initial-scroll-index', 20, -1],
    ['upper-threshold-item-count', 5, 0],
    ['lower-threshold-item-count', 5, 0],
    ['scroll-event-throttle', 16, 200],
    ['layout-id', 7, -1],
    ['need-visible-item-info', true, false],
    ['need-layout-complete-info', true, false],
    ['sticky', true, false],
    ['sticky-offset', 40, 0],
    ['update-animation', 'default', 'none'],
    ['enable-insert-platform-view-operation', true, false],
    ['experimental-search-ref-anchor-strategy', 2, 0],
  ])('gives a <list> back its default %s', (name, value, initial) => {
    const el = made('list');

    el.setAttribute(name, value);
    el.setAttribute(name, undefined);
    flush();
    el.setAttribute(name, null);
    flush();

    expect(writes.map(([, , sent]) => sent)).toEqual([value, initial]);
  });

  it("sends a null for a <list>'s other attributes, and other elements'", () => {
    const list = made('list');
    const scroll = made('scroll-view');
    for (const [el, name] of [
      [list, 'bounces'],
      [scroll, 'scroll-event-throttle'],
    ] as const) {
      el.setAttribute(name, 1);
      el.setAttribute(name, null);
    }
    flush();

    expect(writes.slice(2)).toEqual([
      [id(list), 'bounces', null],
      [id(scroll), 'scroll-event-throttle', null],
    ]);
  });

  it("takes a <list>'s attribute away in the web preview", () => {
    vi.stubGlobal('__WEB__', true);
    const el = made('list');
    el.setAttribute('span-count', 2);
    el.setAttribute('span-count', null);
    flush();

    expect(writes.map(([, , sent]) => sent)).toEqual([2, null]);
  });

  it('drops a removal waiting for the flush when the element is rebuilt', () => {
    const parent = made('view');
    const el = made('view');
    el.setAttribute('name', 'a');
    parent.appendChild(el);
    const old = id(el);
    el.remove();
    LynxElement.commitPendingRemovals();
    writes = [];

    el.setAttribute('name', null);
    parent.appendChild(el);
    flush();

    expect(id(el)).not.toBe(old);
    expect(writes).toEqual([]);
  });

  describe('with a default LynxDocument gives the element', () => {
    const TARGET = 'android-capture-target';
    let parent: LynxElement;
    let blur: LynxElement;

    /**
     * Takes the blur-view off the page, and its native view with it.
     */
    const takeOut = (): void => {
      blur.remove();
      LynxElement.commitPendingRemovals();
      writes = [];
    };

    /**
     * Puts it back, in a new native element, and gives what that was sent.
     */
    const putBack = (): unknown[] => {
      const old = id(blur);
      parent.appendChild(blur);
      flush();
      expect(id(blur)).not.toBe(old);
      return writes
        .filter(([element]) => element === id(blur))
        .map(([, , value]) => value);
    };

    beforeEach(() => {
      vi.stubGlobal('SystemInfo', { platform: 'Android' });
      parent = made('view');
      blur = made('blur-view', { [TARGET]: ANDROID_BLUR_CAPTURE_TARGET });
      parent.appendChild(blur);
    });

    it('keeps the default in a rebuilt element the app set none on', () => {
      blur.setAttribute(TARGET, undefined);
      takeOut();

      expect(putBack()).toEqual([ANDROID_BLUR_CAPTURE_TARGET]);
    });

    it('resets a rebuilt element when the app cleared its own, once', () => {
      blur.setAttribute(TARGET, 'photo');
      takeOut();
      blur.setAttribute(TARGET, undefined);

      expect(putBack()).toEqual([ANDROID_BLUR_CAPTURE_TARGET, null]);

      writes = [];
      blur.setAttribute(TARGET, null);
      flush();
      expect(writes).toEqual([]);
    });

    it('resets a rebuilt element when the clear was flushed before', () => {
      blur.setAttribute(TARGET, 'photo');
      blur.setAttribute(TARGET, undefined);
      flush();
      takeOut();

      expect(putBack()).toEqual([ANDROID_BLUR_CAPTURE_TARGET, null]);
    });

    it('gives a rebuilt element the value set after a clear', () => {
      blur.setAttribute(TARGET, 'photo');
      blur.setAttribute(TARGET, undefined);
      flush();
      blur.setAttribute(TARGET, 'map');
      takeOut();

      expect(putBack()).toEqual([ANDROID_BLUR_CAPTURE_TARGET, 'map']);
    });

    it('sends no reset when a value is set between the rebuild and the flush', () => {
      blur.setAttribute(TARGET, 'photo');
      takeOut();
      blur.setAttribute(TARGET, undefined);
      parent.appendChild(blur);
      blur.setAttribute(TARGET, 'map');
      flush();

      expect(
        writes
          .filter(([element]) => element === id(blur))
          .map(([, , value]) => value),
      ).toEqual([ANDROID_BLUR_CAPTURE_TARGET, 'map']);
    });

    // A <list> keeps its native element when it's taken out and put back.
    it('resets a <list> taken out and put back before the flush, once', () => {
      const list = made('list', { 'enable-async-list': true });
      parent.appendChild(list);
      list.setAttribute('enable-async-list', false);
      list.remove();
      LynxElement.commitPendingRemovals();
      writes = [];

      list.setAttribute('enable-async-list', undefined);
      parent.appendChild(list);
      flush();
      list.setAttribute('enable-async-list', null);
      flush();

      expect(writes).toEqual([[id(list), 'enable-async-list', null]]);
    });
  });
});
