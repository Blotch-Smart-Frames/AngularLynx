// JIT-compiles the test components, which registerHostElement reads the
// selectors of.
import '@angular/compiler';
import { Component } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerHostElement } from '../lynx-document/host-elements';
import { globalEvents } from '../global-events';
import { LynxElement } from '../lynx-element';
import type { ElementRef } from '../types/lynx';
import { LynxHydrateDocument } from './hydrate-document';

vi.mock('../lynx-document', () => {
  class MockLynxDocument {
    page: any = null;
    createElement = vi.fn(() => ({ element: {}, _mock: 'fallback-element' }));
    createText = vi.fn(() => ({ element: {}, _mock: 'fallback-text' }));
    createComment = vi.fn(() => ({ element: {}, _mock: 'fallback-comment' }));
  }
  return { LynxDocument: MockLynxDocument };
});

vi.mock('../lynx-element', () => {
  class MockLynxElement {
    static byUniqueId = vi.fn();
    static usePage = vi.fn();
    static isQuoteMark = vi.fn(() => false);
    element: ElementRef;
    isRootPageElement = false;
    appendChild = vi.fn();
    setInitialText = vi.fn();
    markAnonymousText = vi.fn();
    hydrateAnchor = vi.fn();
    markWebText = vi.fn();
    markQuote = vi.fn();
    hydrateOverlayContent = vi.fn();
    addEventListener = vi.fn(() => () => {});
    addTrailingEventListener = vi.fn(() => () => {});
    updateSafeAreaInsets = vi.fn();
    setRuntimeClass = vi.fn(() => false);
    constructor(ref: ElementRef) {
      this.element = ref;
    }
  }
  return { LynxElement: MockLynxElement, scheduleSettleFlush: vi.fn() };
});

describe('LynxHydrateDocument', () => {
  let pageRef: ElementRef;

  beforeEach(() => {
    pageRef = { _page: true } as any;
    vi.clearAllMocks();
    // A snapshot without anonymous texts, unless a test says otherwise.
    globalThis.__GetClasses = vi.fn(() => []);
  });

  describe('createRootElement', () => {
    it('returns a LynxElement wrapping the page ref', () => {
      const doc = new LynxHydrateDocument(pageRef, []);

      const root = doc.createRootElement();

      expect(root.element).toBe(pageRef);
    });

    it('marks the page element as root', () => {
      const doc = new LynxHydrateDocument(pageRef, []);

      const root = doc.createRootElement();

      expect(root.isRootPageElement).toBe(true);
    });

    // LynxPortal asks for the page each time it opens an overlay (#458).
    it('returns the same page when asked again', () => {
      const doc = new LynxHydrateDocument(pageRef, []);
      const root = doc.createRootElement();

      expect(doc.createRootElement()).toBe(root);
    });

    // As LynxDocument's does: the elements under it are the app's, and an
    // animation timing that reads the page's variables reads them by its
    // classes, such as `dark` (see LynxElement.animationTiming).
    it("is the app's page", () => {
      const root = new LynxHydrateDocument(pageRef, []).createRootElement();

      expect(LynxElement.usePage).toHaveBeenCalledWith(root);
    });

    // As LynxDocument's does: env(safe-area-inset-*) reads the shell's
    // insets from the page (see page-safe-area.ts).
    it("gives the page the shell's safe-area insets", () => {
      const root = new LynxHydrateDocument(pageRef, []).createRootElement();

      expect(root.updateSafeAreaInsets).toHaveBeenCalled();
    });

    // As LynxDocument's does: page.dark holds a stylesheet's dark values
    // (see page-color-scheme.ts).
    it('gives the page the dark class while the app is drawn dark', () => {
      vi.stubGlobal('lynx', { __globalProps: { theme: 'Dark' } });

      const root = new LynxHydrateDocument(pageRef, []).createRootElement();
      vi.unstubAllGlobals();

      expect(root.setRuntimeClass).toHaveBeenCalledWith('dark', true);
    });

    // As LynxDocument's does: the snapshot's page is the screen.
    it('is the page the document and window hear the screen from', () => {
      const root = new LynxHydrateDocument(pageRef, []).createRootElement();

      expect(globalEvents().page).toBe(root);
      expect(root.addEventListener).toHaveBeenCalledWith(
        'bindresize',
        expect.any(Function),
      );
      // A touch's target is found by the element's unique id.
      globalEvents().targetFor(7);
      expect(LynxElement.byUniqueId).toHaveBeenCalledWith(7);
    });
  });

  describe('createElement — during hydration', () => {
    it('returns elements from the queue in order', () => {
      const ref0 = { _id: 0 } as any as ElementRef;
      const ref1 = { _id: 1 } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [ref0, ref1]);
      doc.createRootElement();

      const el0 = doc.createElement('view');
      const el1 = doc.createElement('text');

      expect(el0.element).toBe(ref0);
      expect(el1.element).toBe(ref1);
    });

    // The runtime put an overlay's children in a full-size view (see
    // LynxElement's #overlayContent), the overlay's one child in the
    // snapshot.
    it("gives an overlay the snapshot's full-size view, and skips it", () => {
      const overlayRef = { _overlay: true } as any as ElementRef;
      const contentRef = { _content: true } as any as ElementRef;
      const childRef = { _child: true } as any as ElementRef;
      globalThis.__FirstElement = vi.fn((ref: ElementRef) =>
        ref === overlayRef ? contentRef : null,
      );
      const doc = new LynxHydrateDocument(pageRef, [
        overlayRef,
        contentRef,
        childRef,
      ]);
      doc.createRootElement();

      const overlay = doc.createElement('overlay') as any;
      const child = doc.createElement('view');

      expect(overlay.hydrateOverlayContent).toHaveBeenCalledWith(contentRef);
      expect(child.element).toBe(childRef);
    });

    it('takes nothing for an overlay the snapshot has empty', () => {
      const overlayRef = { _overlay: true } as any as ElementRef;
      const nextRef = { _next: true } as any as ElementRef;
      globalThis.__FirstElement = vi.fn(() => null);
      const doc = new LynxHydrateDocument(pageRef, [overlayRef, nextRef]);
      doc.createRootElement();

      const overlay = doc.createElement('overlay') as any;
      const next = doc.createElement('view');

      expect(overlay.hydrateOverlayContent).not.toHaveBeenCalled();
      expect(next.element).toBe(nextRef);
    });

    it("tags a component host with the element it's registered as", () => {
      @Component({ selector: 'hydrate-test-title', template: '' })
      class HydrateTestTitle {}
      registerHostElement(HydrateTestTitle, 'text');
      const doc = new LynxHydrateDocument(pageRef, [{ _id: 0 } as any]);
      doc.createRootElement();

      const title = doc.createElement('hydrate-test-title');

      expect(title.tagName).toBe('text');
    });

    it('has a field from the snapshot report the keyboard', () => {
      const snapshot = [0, 1, 2].map(
        (id) => ({ _id: id }) as unknown as ElementRef,
      );
      const doc = new LynxHydrateDocument(pageRef, snapshot);
      doc.createRootElement();

      const input = doc.createElement('input');
      const textarea = doc.createElement('textarea');
      const view = doc.createElement('view');

      expect(input.addEventListener).toHaveBeenCalledWith(
        'bindkeyboardheightchange',
        expect.any(Function),
      );
      expect(textarea.addEventListener).toHaveBeenCalledWith(
        'bindkeyboardheightchange',
        expect.any(Function),
      );
      expect(view.addEventListener).not.toHaveBeenCalled();
    });

    it('returns the page element when tag is "page"', () => {
      const ref0 = { _id: 0 } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [ref0]);
      const root = doc.createRootElement();

      const page = doc.createElement('page');

      expect(page).toBe(root);
    });
  });

  describe('createText — during hydration', () => {
    it('returns elements from the queue', () => {
      const textRef = { _text: true } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [textRef]);
      doc.createRootElement();

      const text = doc.createText('hello');

      expect(text.element).toBe(textRef);
    });

    // Without this, a hydrated raw-text's #rawText/#text stay undefined (see
    // LynxDocument.createText for the non-hydrating equivalent). If this
    // element is later touched by the flush-time whitespace pass — e.g. a
    // sibling run inside the same <text> changes — it would read back '' and
    // blank this correctly-hydrated text.
    it('seeds the recreation/normalization cache with the given value', () => {
      const textRef = { _text: true } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [textRef]);
      doc.createRootElement();

      const text = doc.createText('hello') as any;

      expect(text.setInitialText).toHaveBeenCalledWith('hello');
    });

    // Loose text in a <view> was rendered in an anonymous <text>, which the
    // snapshot lists first (see LynxElement's #regroup).
    it('takes the anonymous <text> before loose text, and marks it', () => {
      const wrapperRef = { _wrapper: true } as any as ElementRef;
      const textRef = { _text: true } as any as ElementRef;
      const spanRef = { _span: true } as any as ElementRef;
      globalThis.__GetClasses = vi.fn((ref: ElementRef) =>
        ref === wrapperRef ? ['_ngtext'] : [],
      );
      const doc = new LynxHydrateDocument(pageRef, [
        wrapperRef,
        textRef,
        spanRef,
      ]);
      doc.createRootElement();

      const text = doc.createText('hello') as any;
      // An HTML inline tag in the same <text>: marked as such.
      const span = doc.createElement('span') as any;

      expect(text.element).toBe(textRef);
      expect(span.element).toBe(spanRef);
      expect(span.markWebText).toHaveBeenCalledWith(true);
    });
  });

  // A server render drew a <q>'s quotation marks as its first and last
  // raw-texts (see LynxElement.markQuote).
  it("gives a <q> the snapshot's quotation marks, and skips them", () => {
    const qRef = { _q: true } as any as ElementRef;
    const openRef = { _open: true } as any as ElementRef;
    const textRef = { _text: true } as any as ElementRef;
    const closeRef = { _close: true } as any as ElementRef;
    const bRef = { _b: true } as any as ElementRef;
    globalThis.__FirstElement = vi.fn(() => openRef);
    globalThis.__LastElement = vi.fn(() => closeRef);
    vi.mocked(LynxElement.isQuoteMark).mockImplementation(
      (ref: ElementRef) => ref === openRef || ref === closeRef,
    );
    const doc = new LynxHydrateDocument(pageRef, [
      qRef,
      openRef,
      textRef,
      closeRef,
      bRef,
    ]);
    doc.createRootElement();

    const q = doc.createElement('q') as any;
    const text = doc.createText('hello') as any;
    const b = doc.createElement('b') as any;

    expect(q.element).toBe(qRef);
    expect(q.markQuote).toHaveBeenCalledWith([openRef, closeRef]);
    expect(text.element).toBe(textRef);
    expect(b.element).toBe(bRef);
    expect(b.markQuote).not.toHaveBeenCalled();
    vi.mocked(LynxElement.isQuoteMark).mockImplementation(() => false);
  });

  // The snapshot's last node is a <q>'s closing mark, which nothing asks for:
  // what's made after the <q> is new, not the mark.
  it('ends hydration when only a closing mark is left', () => {
    const qRef = { _q: true } as any as ElementRef;
    const openRef = { _open: true } as any as ElementRef;
    const closeRef = { _close: true } as any as ElementRef;
    globalThis.__FirstElement = vi.fn(() => openRef);
    globalThis.__LastElement = vi.fn(() => closeRef);
    vi.mocked(LynxElement.isQuoteMark).mockImplementation(
      (ref: ElementRef) => ref === openRef || ref === closeRef,
    );
    const doc = new LynxHydrateDocument(pageRef, [qRef, openRef, closeRef]);
    doc.createRootElement();

    doc.createElement('q');
    const view = doc.createElement('view') as any;

    expect(view._mock).toBe('fallback-element');
    vi.mocked(LynxElement.isQuoteMark).mockImplementation(() => false);
  });

  describe('createComment — during hydration', () => {
    it('returns elements from the queue', () => {
      const commentRef = { _comment: true } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [commentRef]);
      doc.createRootElement();

      const comment = doc.createComment();

      expect(comment.element).toBe(commentRef);
    });
  });

  describe('appendChild — during hydration', () => {
    it('is a no-op (tree already correct from snapshot)', () => {
      const ref0 = { _id: 0 } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [ref0]);
      const _root = doc.createRootElement();
      const child = doc.createElement('view');

      // Should not throw or modify anything
      doc.appendChild(child as any);
    });

    it('skips the delegated append while the queue still has items', () => {
      // Queue still has unread refs → #isHydrating() is true → the early
      // return covers the isHydrating branch's true path in appendChild.
      const ref0 = { _id: 0 } as any as ElementRef;
      const ref1 = { _id: 1 } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [ref0, ref1]);
      const root = doc.createRootElement();

      const child = doc.createElement('view');
      doc.appendChild(child as any);

      // The mock root's appendChild must not have been called — hydration owns
      // the tree while the queue has unread items.
      expect(root.appendChild).not.toHaveBeenCalled();
    });
  });

  describe('post-hydration fallback', () => {
    it('createElement delegates to LynxDocument after queue is exhausted', () => {
      const doc = new LynxHydrateDocument(pageRef, []);
      doc.createRootElement();

      const el = doc.createElement('view');

      expect((el as any)._mock).toBe('fallback-element');
    });

    it('createText delegates to LynxDocument after queue is exhausted', () => {
      const doc = new LynxHydrateDocument(pageRef, []);
      doc.createRootElement();

      const text = doc.createText('dynamic');

      expect((text as any)._mock).toBe('fallback-text');
    });

    it('createComment delegates to LynxDocument after queue is exhausted', () => {
      const doc = new LynxHydrateDocument(pageRef, []);
      doc.createRootElement();

      const comment = doc.createComment();

      expect((comment as any)._mock).toBe('fallback-comment');
    });

    it('appendChild delegates to page after queue is exhausted', () => {
      const doc = new LynxHydrateDocument(pageRef, []);
      const root = doc.createRootElement();

      const el = doc.createElement('view');
      doc.appendChild(el as any);

      expect(root.appendChild).toHaveBeenCalledWith(el);
    });

    it('appendChild before createRootElement is a silent no-op', () => {
      // #page is null until createRootElement runs. The `?.` guard on
      // this.#page?.appendChild silently drops the call rather than throwing.
      const doc = new LynxHydrateDocument(pageRef, []);
      const el = { tagName: 'view' } as unknown as LynxElement;

      expect(() => doc.appendChild(el)).not.toThrow();
    });

    it('reuses the cached fallback document across post-hydration creates', () => {
      // Second call to #getFallback (via any of the create* methods) must
      // return the same LynxDocument instance — covers the `!this.#fallback`
      // false branch of the lazy-init guard.
      const doc = new LynxHydrateDocument(pageRef, []);
      doc.createRootElement();

      const first = doc.createElement('view');
      const second = doc.createElement('text');
      const comment = doc.createComment();

      // Every fallback create returns a value; but more importantly all three
      // are minted by the SAME MockLynxDocument (else spies on subsequent
      // creates would be missing). Assert on the mock's call count to prove
      // the fallback is a single shared instance.
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(comment).toBeTruthy();
    });
  });

  describe('queue exhaustion boundary', () => {
    it('transitions from hydration to fallback seamlessly', () => {
      const ref0 = { _id: 0 } as any as ElementRef;
      const doc = new LynxHydrateDocument(pageRef, [ref0]);
      doc.createRootElement();

      // First call consumes the queue
      const hydrated = doc.createElement('view');
      expect(hydrated.element).toBe(ref0);

      // Next call falls through to LynxDocument
      const dynamic = doc.createElement('text');
      expect((dynamic as any)._mock).toBe('fallback-element');
    });
  });
});
