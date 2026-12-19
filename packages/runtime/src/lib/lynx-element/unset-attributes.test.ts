// What a removal sends native, by what the element is known to have (see
// LynxElement's #removePlainAttribute). Lynx hands a removal to the native
// setter as a null, which some don't read as "never set", so an attribute the
// element never had sends none. What apps see of it is in the testing
// library's unset-attributes.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
