import { RendererStyleFlags2 } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { globalEvents } from '../global-events';
import { InMemoryDocument } from '../testing/in-memory-document';
import { InMemoryElement } from '../testing/in-memory-element';
import {
  LONE_TEXT_ATTRIBUTE,
  LONE_TEXT_SPACES_ATTRIBUTE,
  LONE_TEXT_SPACE_AFTER_ATTRIBUTE,
  LONE_TEXT_SPACE_BEFORE_ATTRIBUTE,
} from './lone-text';
import {
  STATIC_BLOCK_ATTRIBUTE,
  type StaticBlock,
} from '../static-blocks/static-block';
import { LynxRenderer } from './renderer';

const createRenderer = () => {
  const doc = new InMemoryDocument();
  return { renderer: new LynxRenderer(doc), doc };
};

describe('LynxRenderer', () => {
  describe('data', () => {
    it('returns the same object reference on repeated access', () => {
      const { renderer } = createRenderer();
      expect(renderer.data).toBe(renderer.data);
    });

    it('preserves values written to data', () => {
      const { renderer } = createRenderer();
      renderer.data['_nghost-abc'] = true;
      expect(renderer.data['_nghost-abc']).toBe(true);
    });
  });

  describe('destroy', () => {
    it('does not throw', () => {
      const { renderer } = createRenderer();
      expect(() => renderer.destroy()).not.toThrow();
    });
  });

  describe('destroyNode', () => {
    it('marks the node destroyed, so its subtree is released', () => {
      // Non-null so Angular walks a destroyed view's top-level nodes; the
      // element releases its subtree from the canonical-wrapper registry
      // (see LynxElement.markDestroyed; teardown.test.ts covers the release).
      // It must be a no-op for nodes without the method (background/SSR
      // elements).
      const { renderer } = createRenderer();
      expect(renderer.destroyNode).toBeTypeOf('function');

      const node = { markDestroyed: vi.fn() };
      renderer.destroyNode!(node);
      expect(node.markDestroyed).toHaveBeenCalledTimes(1);

      const bare = {};
      expect(() => renderer.destroyNode!(bare)).not.toThrow();
    });
  });

  describe('createElement', () => {
    it('delegates to document.createElement', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createElement');
      renderer.createElement('view');
      expect(spy).toHaveBeenCalledWith('view');
    });

    it('returns a BaseLynxElement', () => {
      const { renderer } = createRenderer();
      const el = renderer.createElement('view');
      expect(el).toBeInstanceOf(InMemoryElement);
    });

    /**
     * Creates an element through the renderer and returns the scope classes
     * the renderer gave it.
     */
    const scopeClassesOf = (tag: string): string[] => {
      const { renderer, doc } = createRenderer();
      const el = new InMemoryElement();
      vi.spyOn(doc, 'createElement').mockReturnValue(el);
      const spy = vi.spyOn(el, 'addScopeClass');
      renderer.createElement(tag);
      return spy.mock.calls.map(([name]) => name);
    };

    // A component's host and a web tag render as a view, so a type selector
    // naming them only matches through the class the build plugin rewrites
    // it to (issue #227).
    it.each(['app-card', 'three-d-frame', 'div'])(
      'gives a <%s> its tag class',
      (tag) => {
        expect(scopeClassesOf(tag)).toEqual([`_ngtag-${tag}`]);
      },
    );

    it('lowercases the tag class, as type selectors ignore case', () => {
      expect(scopeClassesOf('App-Card')).toEqual(['_ngtag-app-card']);
    });

    it.each(['view', 'text', 'image', 'scroll-view', 'list'])(
      'gives a Lynx <%s> no tag class, as Lynx matches its tag',
      (tag) => {
        expect(scopeClassesOf(tag)).toEqual([]);
      },
    );
  });

  describe('createComment', () => {
    it('delegates to document.createComment', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createComment');
      renderer.createComment('placeholder');
      expect(spy).toHaveBeenCalled();
    });
  });

  describe('createText', () => {
    it('delegates to document.createText', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('hello');
      expect(spy).toHaveBeenCalledWith('hello');
    });

    // The renderer only COLLAPSES whitespace; positional edge-trimming is
    // deferred to the flush-time pass, which needs sibling context (see
    // inline-text.test.ts). So edge spaces are preserved through this layer.
    it('collapses interior whitespace runs to a single space', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('Hello   world');
      expect(spy).toHaveBeenCalledWith('Hello world');
    });

    it('collapses newlines and tabs to a single space, keeping edges', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('\n  Hello\t\tthere\n  world  \n');
      expect(spy).toHaveBeenCalledWith(' Hello there world ');
    });

    it('preserves leading/trailing edge spaces (trimming is deferred to flush)', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText(' Hello world ');
      expect(spy).toHaveBeenCalledWith(' Hello world ');
    });

    it('leaves already-clean text untouched', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('Hello world');
      expect(spy).toHaveBeenCalledWith('Hello world');
    });

    it('keeps the empty string empty', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('');
      expect(spy).toHaveBeenCalledWith('');
    });

    // Collapse touches ASCII whitespace only, so a non-breaking space is a
    // deliberate escape hatch for a value that needs a literal space.
    it('preserves a non-breaking space', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createText');
      renderer.createText('\u00A0Hello');
      expect(spy).toHaveBeenCalledWith('\u00A0Hello');
    });
  });

  describe('selectRootElement', () => {
    it('delegates to document.createRootElement', () => {
      const { renderer, doc } = createRenderer();
      const spy = vi.spyOn(doc, 'createRootElement');
      renderer.selectRootElement();
      expect(spy).toHaveBeenCalled();
    });
  });

  describe('appendChild', () => {
    it('calls appendChild on the parent element', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const child = new InMemoryElement();
      const spy = vi.spyOn(parent, 'appendChild');

      renderer.appendChild(parent, child);

      expect(spy).toHaveBeenCalledWith(child);
    });
  });

  describe('insertBefore', () => {
    it('calls parent.insertBefore when refChild is provided', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const newChild = new InMemoryElement();
      const ref = new InMemoryElement();
      parent.appendChild(ref);
      const spy = vi.spyOn(parent, 'insertBefore');

      renderer.insertBefore(parent, newChild, ref);

      expect(spy).toHaveBeenCalledWith(newChild, ref);
    });

    it('skips a node without a parent, as the DOM renderer does', () => {
      const { renderer } = createRenderer();
      const newChild = new InMemoryElement();
      const ref = new InMemoryElement();

      expect(() => renderer.insertBefore(null, newChild, ref)).not.toThrow();
      expect(newChild.parentNode()).toBeNull();
    });

    it('calls parent.appendChild when refChild is null', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const newChild = new InMemoryElement();
      const spy = vi.spyOn(parent, 'appendChild');

      renderer.insertBefore(parent, newChild, null);

      expect(spy).toHaveBeenCalledWith(newChild);
    });
  });

  describe('removeChild', () => {
    it('calls remove() on the old child', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const child = new InMemoryElement();
      parent.appendChild(child);
      const spy = vi.spyOn(child, 'remove');

      renderer.removeChild(parent, child);

      expect(spy).toHaveBeenCalled();
    });
  });

  describe('parentNode', () => {
    it('returns the parent element', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const child = new InMemoryElement();
      parent.appendChild(child);

      expect(renderer.parentNode(child)).toBe(parent);
    });

    it('returns null for a root element', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      expect(renderer.parentNode(el)).toBeNull();
    });
  });

  describe('nextSibling', () => {
    it('returns the next sibling', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const first = new InMemoryElement();
      const second = new InMemoryElement();
      parent.appendChild(first);
      parent.appendChild(second);

      expect(renderer.nextSibling(first)).toBe(second);
    });

    it('returns null for the last child', () => {
      const { renderer } = createRenderer();
      const parent = new InMemoryElement();
      const child = new InMemoryElement();
      parent.appendChild(child);

      expect(renderer.nextSibling(child)).toBeNull();
    });
  });

  describe('setAttribute', () => {
    it('delegates to el.setAttribute', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, 'id', 'main');

      expect(spy).toHaveBeenCalledWith('id', 'main');
    });

    // The element directives that read these match no element under this
    // renderer (see lynx-elements/declaration-only.ts), so it reads them.
    it('reads a static true/false or number attribute as the element directive did', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, 'flatten', 'false');
      renderer.setAttribute(el, 'ignore-focus', '');
      renderer.setAttribute(el, 'pan-intercept-scope', '5');

      expect(spy.mock.calls).toEqual([
        ['flatten', false],
        ['ignore-focus', true],
        ['pan-intercept-scope', 5],
      ]);
    });

    // The renderer asks what a name is on its first write only, and hands
    // the plain ones over as they come after (issue #1031).
    it('treats each later write of a name as it treated the first', () => {
      const { renderer } = createRenderer();
      const el = Object.assign(new InMemoryElement(), {
        setLoneText: vi.fn(),
      });
      const setAttribute = vi.spyOn(el, 'setAttribute');
      const setProperty = vi.spyOn(el, 'setProperty');

      for (let i = 0; i < 2; i++) {
        renderer.setAttribute(el, 'mode', 'aspectFit');
        renderer.setAttribute(el, 'flatten', 'false');
        renderer.setAttribute(el, LONE_TEXT_ATTRIBUTE, 'a');
        renderer.setProperty(el, 'src', 'a.png');
        renderer.setProperty(el, 'ignore-focus', '');
      }
      // A plain name first set as a property, then as an attribute, and a
      // name that's plain for a property only, the other way round.
      renderer.setAttribute(el, 'src', 'b.png');
      renderer.setProperty(el, LONE_TEXT_SPACES_ATTRIBUTE, 'b');
      renderer.setAttribute(el, LONE_TEXT_SPACES_ATTRIBUTE, 'c');

      expect(setAttribute.mock.calls).toEqual([
        ['mode', 'aspectFit'],
        ['flatten', false],
        ['mode', 'aspectFit'],
        ['flatten', false],
        ['src', 'b.png'],
      ]);
      expect(setProperty.mock.calls).toEqual([
        ['src', 'a.png'],
        ['ignore-focus', true],
        ['src', 'a.png'],
        ['ignore-focus', true],
        [LONE_TEXT_SPACES_ATTRIBUTE, 'b'],
      ]);
      expect(el.setLoneText.mock.calls).toEqual([['a'], ['a'], [' c ']]);
    });

    it("builds a static block whatever was set under its attribute's name before", () => {
      const doc = Object.assign(new InMemoryDocument(), {
        buildStaticBlock: vi.fn(),
      });
      const renderer = new LynxRenderer(doc);
      const el = new InMemoryElement();
      // A block is an array of its elements (see isStaticBlock).
      const block = [] as unknown as StaticBlock;

      renderer.setAttribute(el, STATIC_BLOCK_ATTRIBUTE, 'not a block');
      renderer.setAttribute(el, STATIC_BLOCK_ATTRIBUTE, block);

      expect(doc.buildStaticBlock).toHaveBeenCalledWith(
        el,
        block,
        renderer.staticBlockScope,
      );
    });

    it('still reads each name of a template that uses more than it keeps', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      for (let i = 0; i < 1100; i++) {
        renderer.setAttribute(el, `made-up-${i}`, 'x');
      }
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, 'made-up-1099', 'y');
      renderer.setAttribute(el, 'block-native-event', 'true');

      expect(spy.mock.calls).toEqual([
        ['made-up-1099', 'y'],
        ['block-native-event', true],
      ]);
    });

    // The build plugin binds a `<text>{{ value }}</text>`'s text to its
    // <text> (its lone-texts.ts), which the element draws itself.
    it('gives a lone text to the element, collapsed as a text node is', () => {
      const { renderer } = createRenderer();
      const el = Object.assign(new InMemoryElement(), {
        setLoneText: vi.fn(),
      });
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, LONE_TEXT_ATTRIBUTE, ' a \n  b ');

      expect(el.setLoneText).toHaveBeenCalledWith(' a b ');
      expect(spy).not.toHaveBeenCalled();
    });

    it('gives a lone text the spaces its attribute names, collapsed with its own', () => {
      const { renderer } = createRenderer();
      const el = Object.assign(new InMemoryElement(), {
        setLoneText: vi.fn(),
      });

      renderer.setAttribute(el, LONE_TEXT_SPACE_BEFORE_ATTRIBUTE, 'a');
      renderer.setAttribute(el, LONE_TEXT_SPACE_AFTER_ATTRIBUTE, 'b');
      renderer.setAttribute(el, LONE_TEXT_SPACES_ATTRIBUTE, ' c ');
      renderer.removeAttribute(el, LONE_TEXT_SPACES_ATTRIBUTE);

      expect(el.setLoneText.mock.calls).toEqual([
        [' a'],
        ['b '],
        [' c '],
        [' '],
      ]);
    });

    it('sets an attribute named like a lone text’s as any other', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, 'ng-lynx-text-other', 'x');

      expect(spy).toHaveBeenCalledWith('ng-lynx-text-other', 'x');
    });

    it('sets a lone text as `text` on an element without lone texts', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setAttribute(el, LONE_TEXT_ATTRIBUTE, 'hi');

      expect(spy).toHaveBeenCalledWith('text', 'hi');
    });
  });

  describe('removeAttribute', () => {
    it('delegates to el.removeAttribute', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'removeAttribute');

      renderer.removeAttribute(el, 'id');

      expect(spy).toHaveBeenCalledWith('id');
    });

    // A lone text bound to null shows nothing, as an interpolation of null
    // does.
    it('empties a lone text', () => {
      const { renderer } = createRenderer();
      const el = Object.assign(new InMemoryElement(), {
        setLoneText: vi.fn(),
      });
      const spy = vi.spyOn(el, 'removeAttribute');

      renderer.removeAttribute(el, LONE_TEXT_ATTRIBUTE);

      expect(el.setLoneText).toHaveBeenCalledWith('');
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('addClass', () => {
    it('delegates to el.addClass', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'addClass');

      renderer.addClass(el, 'active');

      expect(spy).toHaveBeenCalledWith('active');
    });
  });

  describe('removeClass', () => {
    it('delegates to el.removeClass', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'removeClass');

      renderer.removeClass(el, 'active');

      expect(spy).toHaveBeenCalledWith('active');
    });
  });

  describe('setStyle', () => {
    let renderer: LynxRenderer;
    let el: InMemoryElement;

    beforeEach(() => {
      ({ renderer } = createRenderer());
      el = new InMemoryElement();
    });

    it('converts camelCase style name to dash-case', () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(el, 'backgroundColor', 'red');
      expect(spy).toHaveBeenCalledWith('background-color', 'red');
    });

    it('passes dash-case names through unchanged when DashCase flag is set', () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(
        el,
        'background-color',
        'red',
        RendererStyleFlags2.DashCase,
      );
      expect(spy).toHaveBeenCalledWith('background-color', 'red');
    });

    it('appends !important when Important flag is set', () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(el, 'color', 'blue', RendererStyleFlags2.Important);
      expect(spy).toHaveBeenCalledWith('color', 'blue !important');
    });

    it('handles both DashCase and Important flags together', () => {
      const spy = vi.spyOn(el, 'setStyle');
      const flags =
        RendererStyleFlags2.DashCase | RendererStyleFlags2.Important;
      renderer.setStyle(el, 'font-size', '16px', flags);
      expect(spy).toHaveBeenCalledWith('font-size', '16px !important');
    });

    it('handles no flags (undefined)', () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(el, 'fontSize', '16px');
      expect(spy).toHaveBeenCalledWith('font-size', '16px');
    });

    // Angular's compiler writes a [style.--x] binding's name as --%NS%x, for
    // the renderer to fill with the app's CSS variable namespace.
    it("fills the namespace placeholder in a CSS variable's name", () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(
        el,
        '--%NS%primary',
        'red',
        RendererStyleFlags2.DashCase,
      );
      expect(spy).toHaveBeenCalledWith('--primary', 'red');
    });

    it("keeps a CSS variable's case, with or without the DashCase flag", () => {
      const spy = vi.spyOn(el, 'setStyle');
      renderer.setStyle(el, '--myColor', 'red', RendererStyleFlags2.DashCase);
      expect(spy).toHaveBeenLastCalledWith('--myColor', 'red');
      // As a call on Renderer2 from an app's own code has none.
      renderer.setStyle(el, '--myColor', 'blue');
      expect(spy).toHaveBeenLastCalledWith('--myColor', 'blue');
    });
  });

  describe('removeStyle', () => {
    let renderer: LynxRenderer;
    let el: InMemoryElement;

    beforeEach(() => {
      ({ renderer } = createRenderer());
      el = new InMemoryElement();
    });

    it('converts camelCase to dash-case before removing', () => {
      const spy = vi.spyOn(el, 'removeStyle');
      renderer.removeStyle(el, 'backgroundColor');
      expect(spy).toHaveBeenCalledWith('background-color');
    });

    it('passes dash-case through unchanged when DashCase flag is set', () => {
      const spy = vi.spyOn(el, 'removeStyle');
      renderer.removeStyle(
        el,
        'background-color',
        RendererStyleFlags2.DashCase,
      );
      expect(spy).toHaveBeenCalledWith('background-color');
    });

    it("fills the namespace placeholder in a CSS variable's name", () => {
      const spy = vi.spyOn(el, 'removeStyle');
      renderer.removeStyle(el, '--%NS%primary', RendererStyleFlags2.DashCase);
      expect(spy).toHaveBeenCalledWith('--primary');
    });

    it("keeps a CSS variable's case without the DashCase flag", () => {
      const spy = vi.spyOn(el, 'removeStyle');
      renderer.removeStyle(el, '--myColor');
      expect(spy).toHaveBeenCalledWith('--myColor');
    });
  });

  describe('setProperty', () => {
    it('delegates to el.setProperty', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setProperty');

      renderer.setProperty(el, 'value', 42);

      expect(spy).toHaveBeenCalledWith('value', 42);
    });

    it('reads a bound true/false string as the element directive did, and keeps a boolean', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setProperty');

      renderer.setProperty(el, 'event-through', 'true');
      renderer.setProperty(el, 'flatten', false);
      renderer.setProperty(el, 'user-interaction-enabled', undefined);

      expect(spy.mock.calls).toEqual([
        ['event-through', true],
        ['flatten', false],
        ['user-interaction-enabled', undefined],
      ]);
    });
  });

  describe('setValue', () => {
    it('calls setAttribute with "text" key', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setValue(el, 'hello world');

      expect(spy).toHaveBeenCalledWith('text', 'hello world');
    });

    // setValue only collapses interior runs; edge trimming is positional and
    // happens in the flush-time pass (see inline-text.test.ts), so edges are
    // preserved through this layer.
    it('collapses interior runs but preserves edges (trim deferred to flush)', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const spy = vi.spyOn(el, 'setAttribute');

      renderer.setValue(el, '  hello   world  ');

      expect(spy).toHaveBeenCalledWith('text', ' hello world ');
    });
  });

  describe('listen', () => {
    it('delegates to target.addEventListener and returns the cleanup function', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const cb = vi.fn();
      const cleanup = vi.fn(() => () => {});
      const spy = vi.spyOn(el, 'addEventListener').mockImplementation(cleanup);

      const unlisten = renderer.listen(el, 'bindtap', cb);

      expect(spy).toHaveBeenCalledWith('bindtap', cb, undefined);
      expect(typeof unlisten).toBe('function');
    });

    it('returned function calls the cleanup returned by addEventListener', () => {
      const { renderer } = createRenderer();
      const el = new InMemoryElement();
      const cb = vi.fn();
      const innerCleanup = vi.fn();
      vi.spyOn(el, 'addEventListener').mockReturnValue(innerCleanup);

      const unlisten = renderer.listen(el, 'bindtap', cb);
      unlisten();

      expect(innerCleanup).toHaveBeenCalled();
    });

    // The document and window stand-ins, and the web preview's DOM objects,
    // are EventTargets, whose addEventListener returns nothing.
    it('removes a listener from a target that returns no cleanup', () => {
      const { renderer } = createRenderer();
      const target = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      const cb = vi.fn();
      const options = { capture: true };

      const unlisten = renderer.listen(target, 'pointermove', cb, options);
      expect(target.addEventListener).toHaveBeenCalledWith(
        'pointermove',
        cb,
        options,
      );
      unlisten();

      expect(target.removeEventListener).toHaveBeenCalledWith(
        'pointermove',
        cb,
        options,
      );
    });

    // `renderer.listen('document', …)`, as Angular's DOM renderer takes it.
    it('listens on the document a global target names', () => {
      const { renderer } = createRenderer();
      const document = globalEvents().document;
      const cb = vi.fn();

      const unlisten = renderer.listen('document', 'click', cb);
      expect(document.hasListeners('click')).toBe(true);
      unlisten();

      expect(document.hasListeners('click')).toBe(false);
    });

    it("listens on the window, the document's defaultView", () => {
      const { renderer } = createRenderer();
      const add = vi.fn();
      vi.stubGlobal('addEventListener', add);
      const cb = vi.fn();

      renderer.listen('window', 'resize', cb);

      expect(add).toHaveBeenCalledWith('resize', cb, undefined);
      vi.unstubAllGlobals();
    });

    it("listens on the body, the document's page element", () => {
      const { renderer } = createRenderer();
      const page = {
        element: {},
        addEventListener: vi.fn(() => () => {}),
        addTrailingEventListener: vi.fn(() => () => {}),
      };
      globalEvents().attach(page, () => undefined);
      const cb = vi.fn();

      renderer.listen('body', 'click', cb);

      expect(page.addEventListener).toHaveBeenCalledWith(
        'click',
        cb,
        undefined,
      );
    });

    it('throws for a global target Angular has no name for', () => {
      const { renderer } = createRenderer();

      expect(() =>
        renderer.listen('screen' as 'window', 'click', vi.fn()),
      ).toThrow('Unsupported event target screen for event click');
    });
  });
});
