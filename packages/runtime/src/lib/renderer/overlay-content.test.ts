// @vitest-environment jsdom
//
// An `<overlay>` holds its children in a full-size view of the runtime's
// (see LynxElement's #overlayContent). Lynx sizes an overlay's content only
// through its first child, which it lays out at the window's size, and lays
// a second child, or an absolutely positioned first one, out against the
// overlay's own 0×0 box. Drives the REAL renderer against a fake native
// tree, so Angular's own inserts and removals run against it.
import '@angular/compiler';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  provideZonelessChangeDetection,
  RendererFactory2,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LynxElement, processPendingRemovals } from '../lynx-element';
import { LynxDocument } from '../lynx-document';
import { setPageElementRef } from '../lynx-document/page-ref';
import { markFirstRenderComplete } from '../lynx-render-lifecycle';
import type { FakeNativeGlobal } from '../testing/fake-native-global';
import { LynxRendererFactory2 } from './lynx-renderer-factory2';
import { LYNX_DOCUMENT } from './token';

type FakeEl = {
  id: number;
  tag: string;
  parent: FakeEl | null;
  children: FakeEl[];
  classes: string[];
  style: string;
  attrs: Map<string, unknown>;
};

let nextId = 1;
let pageRoot: FakeEl;

const makeEl = (tag: string): FakeEl => ({
  id: nextId++,
  tag,
  parent: null,
  children: [],
  classes: [],
  style: '',
  attrs: new Map(),
});

const detach = (child: FakeEl): void => {
  const p = child.parent;
  if (!p) return;
  p.children.splice(p.children.indexOf(child), 1);
  child.parent = null;
};

const installNativeFakes = (): void => {
  nextId = 1;
  pageRoot = makeEl('page');
  const g = globalThis as unknown as FakeNativeGlobal<FakeEl> &
    Record<string, unknown>;
  g.__CreatePage = () => pageRoot;
  g.__CreateView = () => makeEl('view');
  g.__CreateText = () => makeEl('text');
  g.__CreateScrollView = () => makeEl('scroll-view');
  g.__CreateImage = () => makeEl('image');
  g.__CreateRawText = () => makeEl('raw-text');
  g.__CreateElement = (tag: string) => makeEl(tag);
  g.__CreateWrapperElement = () => makeEl('wrapper');
  g.__GetElementUniqueID = (n: FakeEl) => n.id;
  g.__GetTag = (n: FakeEl) => n.tag;
  g.__AppendElement = (parent: FakeEl, child: FakeEl) => {
    detach(child);
    parent.children.push(child);
    child.parent = parent;
    return child;
  };
  g.__InsertElementBefore = (parent: FakeEl, child: FakeEl, ref: FakeEl) => {
    detach(child);
    const i = parent.children.indexOf(ref);
    if (i < 0) throw new Error(`${ref.id} isn't a child of ${parent.id}`);
    parent.children.splice(i, 0, child);
    child.parent = parent;
    return child;
  };
  g.__RemoveElement = (_parent: FakeEl, child: FakeEl) => {
    detach(child);
    return child;
  };
  g.__GetParent = (n: FakeEl) => n.parent;
  g.__GetChildren = (n: FakeEl) => n.children.slice();
  g.__FirstElement = (n: FakeEl) => n.children[0] ?? null;
  g.__LastElement = (n: FakeEl) => n.children[n.children.length - 1] ?? null;
  g.__NextElement = (n: FakeEl) =>
    n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null;
  g.__AddClass = (n: FakeEl, name: string) => {
    n.classes.push(name);
  };
  g.__SetClasses = (n: FakeEl, s: string | undefined) => {
    n.classes = (s ?? '').split(' ').filter(Boolean);
  };
  g.__GetClasses = (n: FakeEl) => n.classes.slice();
  g.__SetAttribute = (n: FakeEl, name: string, value: unknown) => {
    n.attrs.set(name, value);
  };
  g.__GetAttributeByName = () => undefined;
  g.__SetID = () => {};
  g.__SetDataset = () => {};
  g.__SetConfig = () => {};
  g.__AddInlineStyle = () => {};
  g.__SetInlineStyles = (n: FakeEl, value: unknown) => {
    n.style = String(value ?? '');
  };
  g.__AddEvent = () => {};
  g.__FlushElementTree = () => {};
  g.__ElementAnimate = () => {};
  setPageElementRef(pageRoot as unknown as never);
};

const native = (el: LynxElement): FakeEl => el.element as unknown as FakeEl;

const find = (tag: string, root: FakeEl = pageRoot): FakeEl | undefined => {
  if (root.tag === tag) return root;
  for (const child of root.children) {
    const hit = find(tag, child);
    if (hit) return hit;
  }
  return undefined;
};

const withClass = (name: string): FakeEl | undefined => {
  const walk = (n: FakeEl): FakeEl | undefined =>
    n.classes.includes(name) ? n : n.children.map(walk).find(Boolean);
  return walk(pageRoot);
};

const FULL_SIZE = 'width: 100%; height: 100%;';

/**
 * The overlay's one native child, which must be the view the runtime made,
 * full-size unless `style` says otherwise.
 */
const contentOf = (overlay: FakeEl, style = FULL_SIZE): FakeEl => {
  expect(overlay.children).toHaveLength(1);
  const content = overlay.children[0]!;
  expect(content.tag).toBe('view');
  expect(content.style).toBe(style);
  return content;
};

describe('<overlay> content', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  beforeEach(() => {
    vi.stubGlobal('__MAIN_THREAD__', true);
    vi.stubGlobal('__PROFILE__', false);
    installNativeFakes();
    markFirstRenderComplete();
  });

  describe('through the element', () => {
    let doc: LynxDocument;
    let overlay: LynxElement;

    beforeEach(() => {
      doc = new LynxDocument();
      doc.createRootElement();
      overlay = doc.createElement('overlay') as LynxElement;
    });

    const view = (): LynxElement => doc.createElement('view') as LynxElement;

    it('puts its children in one full-size view', () => {
      const scrim = view();
      const sheet = view();
      overlay.appendChild(scrim);
      overlay.appendChild(sheet);

      const content = contentOf(native(overlay));
      expect(content.children).toEqual([native(scrim), native(sheet)]);
      // In the JS tree too: the view is the children's parent, and the
      // overlay's.
      const wrapper = scrim.parentNode()!;
      expect(wrapper).toBe(sheet.parentNode());
      expect(wrapper).not.toBe(overlay);
      expect(native(wrapper as LynxElement)).toBe(content);
      expect(wrapper.parentNode()).toBe(overlay);
    });

    it('makes no view for an overlay with nothing in it', () => {
      expect(native(overlay).children).toEqual([]);
    });

    it('inserts before a child, in the view', () => {
      const first = view();
      const last = view();
      overlay.appendChild(first);
      overlay.appendChild(last);

      const middle = view();
      overlay.insertBefore(middle, last);

      expect(contentOf(native(overlay)).children).toEqual([
        native(first),
        native(middle),
        native(last),
      ]);
    });

    it('inserts before the view at the start of it', () => {
      const second = view();
      overlay.appendChild(second);
      const wrapper = second.parentNode() as LynxElement;

      const first = view();
      overlay.insertBefore(first, wrapper);

      expect(contentOf(native(overlay)).children).toEqual([
        native(first),
        native(second),
      ]);
    });

    it('inserts before an empty view in it', () => {
      const only = view();
      overlay.appendChild(only);
      const wrapper = only.parentNode() as LynxElement;
      only.remove();
      processPendingRemovals();

      const next = view();
      overlay.insertBefore(next, wrapper);

      expect(contentOf(native(overlay)).children).toEqual([native(next)]);
    });

    it('inserts in a new view when it has none', () => {
      const only = view();
      overlay.insertBefore(only, null);

      expect(contentOf(native(overlay)).children).toEqual([native(only)]);
    });

    it('gives the next child a new view once the view is removed', () => {
      overlay.appendChild(view());
      const before = contentOf(native(overlay));

      overlay.removeChildren();
      processPendingRemovals();
      expect(native(overlay).children).toEqual([]);

      const next = view();
      overlay.appendChild(next);

      const after = contentOf(native(overlay));
      expect(after).not.toBe(before);
      expect(after.children).toEqual([native(next)]);
    });

    it('never puts a child in a view whose removal is waiting', () => {
      overlay.appendChild(view());
      const before = contentOf(native(overlay));

      // In the same cycle: the old view goes at its end.
      overlay.removeChildren();
      const next = view();
      overlay.appendChild(next);
      processPendingRemovals();

      const after = contentOf(native(overlay));
      expect(after).not.toBe(before);
      expect(after.children).toEqual([native(next)]);
    });

    it('takes its view back when the view goes back in', () => {
      const child = view();
      overlay.appendChild(child);
      const wrapper = child.parentNode() as LynxElement;
      const before = contentOf(native(overlay));

      // A move: out, and back in before the removal commits.
      wrapper.remove();
      overlay.appendChild(wrapper);
      processPendingRemovals();

      expect(contentOf(native(overlay))).toBe(before);
      expect(before.children).toEqual([native(child)]);
    });

    it("puts a hydrated overlay's children in the snapshot's view", () => {
      // The snapshot's overlay and its view, as a server render left them.
      const overlayRef = makeEl('overlay');
      const contentRef = makeEl('view');
      overlayRef.children.push(contentRef);
      contentRef.parent = overlayRef;
      const hydrated = new LynxElement(overlayRef as unknown as never);
      hydrated.tagName = 'overlay';

      hydrated.hydrateOverlayContent(contentRef as unknown as never);
      const child = view();
      hydrated.appendChild(child);

      expect(contentOf(overlayRef)).toBe(contentRef);
      expect(contentRef.children).toEqual([native(child)]);
      expect(native(child.parentNode() as LynxElement)).toBe(contentRef);
    });

    // Touches on the empty area of an overlay with events-pass-through
    // reach what's under it only where nothing of the overlay's is hit, so
    // its view sizes to its content then (see LynxElement's #passesTouches).
    it('sizes the view to its content while touches pass through', () => {
      overlay.setAttribute('events-pass-through', true);
      const child = view();
      overlay.appendChild(child);

      expect(contentOf(native(overlay), '').children).toEqual([native(child)]);
      // Native still gets the attribute.
      expect(native(overlay).attrs.get('events-pass-through')).toBe(true);
    });

    it('makes the view full-size again when touches stop passing', () => {
      overlay.appendChild(view());
      overlay.setAttribute('events-pass-through', 'true');
      contentOf(native(overlay), '');

      overlay.setAttribute('events-pass-through', 'false');
      contentOf(native(overlay));

      overlay.setAttribute('events-pass-through', true);
      overlay.removeAttribute('events-pass-through');
      contentOf(native(overlay));
    });

    it('reads events-pass-through only on an overlay', () => {
      const plain = view();
      plain.setAttribute('events-pass-through', true);
      plain.appendChild(view());

      expect(native(plain).style).toBe('');
      expect(native(plain).children).toHaveLength(1);
    });

    it('lets a child of the view be removed', () => {
      const keep = view();
      const drop = view();
      overlay.appendChild(keep);
      overlay.appendChild(drop);

      drop.remove();
      processPendingRemovals();

      expect(contentOf(native(overlay)).children).toEqual([native(keep)]);
    });
  });

  describe('through Angular', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          { provide: LYNX_DOCUMENT, useValue: new LynxDocument() },
          LynxRendererFactory2,
          { provide: RendererFactory2, useExisting: LynxRendererFactory2 },
        ],
      });
    });

    it('keeps a scrim and a sheet in the view, in order', () => {
      @Component({
        selector: 'test-sheet',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        template: `<overlay visible>
          <view class="scrim"></view>
          <view class="sheet" style="position: absolute; bottom: 0"></view>
        </overlay>`,
      })
      class TestSheet {}

      const fixture = TestBed.createComponent(TestSheet);
      fixture.detectChanges();

      const content = contentOf(find('overlay')!);
      expect(content.children).toEqual([
        withClass('scrim'),
        withClass('sheet'),
      ]);
    });

    it('takes a bare events-pass-through as on', () => {
      @Component({
        selector: 'test-toast',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        template: `<overlay visible events-pass-through>
          <view class="toast"></view>
        </overlay>`,
      })
      class TestToast {}

      const fixture = TestBed.createComponent(TestToast);
      fixture.detectChanges();

      const overlay = find('overlay')!;
      expect(contentOf(overlay, '').children).toEqual([withClass('toast')]);
      expect(overlay.attrs.get('events-pass-through')).toBe(true);
    });

    it('follows a bound events-pass-through on and off', () => {
      @Component({
        selector: 'test-bound',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        template: `<overlay
          visible
          [attr.events-pass-through]="passes() || null"
        >
          <view class="sheet"></view>
        </overlay>`,
      })
      class TestBound {
        readonly passes = signal(true);
      }

      const fixture = TestBed.createComponent(TestBound);
      fixture.detectChanges();
      const overlay = find('overlay')!;
      // Bound after the children went in, in the template's first pass.
      const content = contentOf(overlay, '');

      fixture.componentInstance.passes.set(false);
      fixture.detectChanges();
      expect(contentOf(overlay)).toBe(content);

      fixture.componentInstance.passes.set(true);
      fixture.detectChanges();
      expect(contentOf(overlay, '')).toBe(content);
      expect(content.children).toEqual([withClass('sheet')]);
    });

    it('follows a property binding of events-pass-through', () => {
      @Component({
        selector: 'test-property',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        template: `<overlay visible [events-pass-through]="passes()">
          <view class="sheet"></view>
        </overlay>`,
      })
      class TestProperty {
        readonly passes = signal(false);
      }

      const fixture = TestBed.createComponent(TestProperty);
      fixture.detectChanges();
      const overlay = find('overlay')!;
      contentOf(overlay);

      fixture.componentInstance.passes.set(true);
      fixture.detectChanges();
      contentOf(overlay, '');
    });

    it('shows and hides an @if in the view', () => {
      @Component({
        selector: 'test-toggle',
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
        template: `<overlay visible>
          @if (open()) {
            <view class="panel"></view>
          }
          <view class="footer"></view>
        </overlay>`,
      })
      class TestToggle {
        readonly open = signal(false);
      }

      const fixture = TestBed.createComponent(TestToggle);
      fixture.detectChanges();
      const content = contentOf(find('overlay')!);
      expect(withClass('panel')).toBeUndefined();

      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      const panel = withClass('panel')!;
      expect(panel.parent).toBe(content);
      // Where Angular put it: before the footer.
      expect(content.children.indexOf(panel)).toBeLessThan(
        content.children.indexOf(withClass('footer')!),
      );

      fixture.componentInstance.open.set(false);
      fixture.detectChanges();
      expect(withClass('panel')).toBeUndefined();
      expect(contentOf(find('overlay')!)).toBe(content);

      fixture.componentInstance.open.set(true);
      fixture.detectChanges();
      expect(withClass('panel')!.parent).toBe(content);
    });
  });
});
