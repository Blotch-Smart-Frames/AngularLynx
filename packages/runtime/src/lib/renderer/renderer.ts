import {
  type ListenerOptions,
  type Renderer2,
  RendererStyleFlags2,
} from '@angular/core';
import { globalEvents } from '../global-events';
import type { LynxDocumentBase } from '../lynx-document';
import { tagClassFor } from '../lynx-document/element-tags';
import type { BaseLynxElement } from '../lynx-element';
import { templateAttributeValue } from '../lynx-elements/base';
import {
  STATIC_BLOCK_ATTRIBUTE,
  type StaticBlock,
  isStaticBlock,
} from '../static-blocks/static-block';

/**
 * Collapse every run of whitespace to a single space — WITHOUT trimming the ends.
 *
 * Angular's template compiler (`preserveWhitespaces: false`, the default)
 * already collapses interior whitespace but leaves the single leading/trailing
 * space that template indentation produces (e.g. `<text>\n  Hello\n</text>`
 * reaches us as `" Hello "`). Native Lynx has no CSS white-space model, so that
 * edge space renders as a literal indent on-device.
 *
 * We must strip that edge space — but NOT here, because whether an edge space is
 * trimmable depends on POSITION within the text's inline-formatting context. The
 * leading space of the FIRST run and the trailing space of the LAST run are
 * trimmed, but the space between two adjacent runs — e.g. the projected
 * `<text>One </text><text>two</text><text> three</text>` — is meaningful and
 * must survive (otherwise "One two three" renders as "Onetwothree"). The
 * renderer sees one text node at a time with no sibling context, and projected
 * runs from separate templates only form one inline context at runtime, so the
 * positional edge-trim runs later — at flush time over the assembled tree (see
 * `processPendingTextNormalization` in lynx-element.ts). Here we only collapse,
 * so the element can stash the collapsed-but-untrimmed value that pass re-derives
 * the display from. React Lynx sidesteps all this at compile time, where its JSX
 * transform still has the newline info Angular has already discarded by now.
 *
 * ASCII whitespace only, so a deliberate non-breaking space (U+00A0) survives as
 * an escape hatch for a value that needs a literal edge space.
 */
const collapseWhitespace = (value: string): string =>
  value.replace(/[ \t\n\r\f\v]+/g, ' ');

/**
 * Sets a lone text on a main-thread LynxElement: the text of a `<text>`
 * whose text node the build plugin compiled away (see setValue), which the
 * element draws as its `text` attribute where it can. Another document's
 * element has no lone texts, and shows the text as a `text` attribute.
 */
const setLoneText = (el: BaseLynxElement, value: string): void => {
  const lone = el as BaseLynxElement & { setLoneText?(value: string): void };
  if (lone.setLoneText) lone.setLoneText(value);
  else el.setAttribute('text', value);
};

/**
 * Empties the element a component is rendered into (see selectRootElement).
 * Only a main-thread LynxElement has children to remove: another document's
 * element (the testing doubles') keeps what it holds.
 */
const removeChildren = (el: BaseLynxElement): void => {
  (el as BaseLynxElement & { removeChildren?(): void }).removeChildren?.();
};

/**
 * Whether `el` is the app's page (see LynxDocument.createRootElement), which
 * holds the app and so is never emptied.
 */
const isRootPage = (el: BaseLynxElement): boolean =>
  (el as BaseLynxElement & { isRootPageElement?: boolean })
    .isRootPageElement === true;

/**
 * Marks an element created for a tag Lynx has no element for (a component's
 * host, or a web tag such as `div`) with the tag's class. It renders as a
 * `<view>` (or the element `registerHostElement` names), so a type selector
 * naming the tag, such as `app-card { height: 100%; }`, would match nothing;
 * the build plugin rewrites such selectors to the class (see element-tags.ts).
 * A scope class, so binding `class` doesn't drop it.
 */
const markTag = (element: BaseLynxElement, tag: string): void => {
  const tagClass = tagClassFor(tag);
  if (tagClass) element.addScopeClass(tagClass);
};

/**
 * A CSS variable's name as the stylesheets have it. Angular's compiler writes
 * the name of a `[style.--x]` binding with a placeholder for the app's CSS
 * variable namespace, `--%NS%x`, and its DOM renderer fills the placeholder
 * as it sets the style: with nothing, unless the app opted in with
 * `provideCssVarNamespacing()`. Passed on as it is, the binding set a
 * variable no `var(--x)` reads, so it changed nothing.
 *
 * It's filled with the default, whatever the app provides: Lynx CSS is
 * compiled ahead of time, where the build plugin gives the placeholders in
 * component styles the default too (`fillCssVarNamespace`), and a binding has
 * to set the name those styles read. The namespace keeps apps that share a
 * document apart, and a Lynx page holds one app.
 */
const cssVariableName = (style: string): string => style.replace('%NS%', '');

/**
 * The name the element takes for a style: a CSS variable's without Angular's
 * namespace placeholder, and a property's in dash-case, which Lynx expects
 * (`background-color`). Angular passes property names in camelCase unless the
 * DashCase flag is set, as it is for a variable, which keeps its case.
 */
const cssKeyFor = (style: string, flags?: RendererStyleFlags2): string => {
  if (style.startsWith('--')) return cssVariableName(style);
  return flags != null && flags & RendererStyleFlags2.DashCase
    ? style
    : style.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
};

export class LynxRenderer implements Renderer2 {
  readonly #document: LynxDocumentBase;
  /**
   * Stable storage for Angular's per-renderer metadata (e.g. component styles).
   * Must be the same object reference across calls — Angular reads back what it writes.
   */
  readonly #data: { [key: string]: unknown } = {};
  /**
   * The scope class every element this renderer creates gets, or null: an
   * Emulated component's `_ngcontent-<id>` (see EmulatedLynxRenderer).
   * Added here rather than in an override of createElement, which was a
   * call more for each element on PrimJS, which interprets every call
   * (issue #444).
   */
  readonly #contentClass: string | null;

  constructor(document: LynxDocumentBase, contentClass: string | null = null) {
    this.#document = document;
    this.#contentClass = contentClass;
  }

  /**
   * The class the elements of this renderer's static blocks get, as the
   * elements it creates do: none, unless the component's styles are scoped
   * (see EmulatedLynxRenderer).
   */
  get staticBlockScope(): string {
    return '';
  }

  get data(): { [key: string]: any } {
    return this.#data;
  }

  destroy(): void {
    // No-op: this renderer does not own the document (it is injected via DI)
    // and holds no other resources that require explicit cleanup.
  }
  createElement(name: string, _namespace?: string | null): BaseLynxElement {
    const element = this.#document.createElement(name);
    // A `<view>`, `<text>` or `<image>`, which is most of what a screen
    // makes, is Lynx's own element, which has no tag class: markTag would
    // only look that up, two calls and a lookup more for each element.
    if (name !== 'view' && name !== 'text' && name !== 'image') {
      markTag(element, name);
    }
    if (this.#contentClass !== null) {
      element.addScopeClass(this.#contentClass);
    }
    return element;
  }
  createComment(_value: string): BaseLynxElement {
    return this.#document.createComment();
  }
  createText(value: string): BaseLynxElement {
    return this.#document.createText(collapseWhitespace(value));
  }
  // Angular calls destroyNode() only when it's non-null, and then only for
  // the top-level nodes of a destroyed view (see destroyLView in
  // @angular/core), never the elements under them. LynxElement.markDestroyed
  // releases the node's whole subtree once its removal commits, so the
  // native-ref → canonical-wrapper registry doesn't keep any of them, or
  // their native elements, alive. A no-op for nodes without the method
  // (background-thread / SSR elements).
  destroyNode: ((node: unknown) => void) | null = (node: unknown): void => {
    (node as { markDestroyed?: () => void }).markDestroyed?.();
    // A canvas's GL context goes with it (see LynxCanvasElement).
    (node as { releaseContext?: () => void }).releaseContext?.();
  };

  appendChild(parent: BaseLynxElement, newChild: BaseLynxElement): void {
    parent.appendChild(newChild);
  }
  insertBefore(
    parent: BaseLynxElement | null,
    newChild: BaseLynxElement,
    refChild: BaseLynxElement | null,
    _isMove?: boolean,
  ): void {
    // Angular passes no parent for the anchor of a ViewContainerRef on an
    // element that isn't in the tree yet: the root element of an @if, @for
    // or @switch block, whose view is built before it's inserted. Angular
    // puts the anchor in place with the view, and its own DOM renderer skips
    // the insert, as this does: a <router-outlet> as a block's root element
    // threw here.
    if (!parent) return;
    if (refChild == null) {
      parent.appendChild(newChild);
    } else {
      parent.insertBefore(newChild, refChild);
    }
  }
  removeChild(
    _parent: BaseLynxElement,
    oldChild: BaseLynxElement,
    _isHostElement?: boolean,
  ): void {
    oldChild.remove();
  }
  /**
   * Angular calls selectRootElement for the element a root component renders
   * into: at bootstrap with the component's selector, and from
   * `createComponent(…, { hostElement })` (or `appRef.bootstrap(…, node)`)
   * with the element it was given.
   *
   * A selector has nothing to match on Lynx, which has no document to query:
   * the root component renders into the page, which the first call makes
   * (see LynxDocument.createRootElement). An element is used as it is, as
   * the web's DomRenderer uses it, and emptied first unless Angular asks to
   * keep what it holds (`preserveContent`, for hydration or ShadowDom), as
   * the web's `textContent = ''` empties it. The page is never emptied: it
   * holds the app.
   */
  selectRootElement(
    selectorOrNode?: string | BaseLynxElement | null,
    preserveContent?: boolean,
  ): BaseLynxElement {
    if (selectorOrNode == null || typeof selectorOrNode === 'string') {
      return this.#document.createRootElement();
    }
    if (!preserveContent && !isRootPage(selectorOrNode)) {
      removeChildren(selectorOrNode);
    }
    return selectorOrNode;
  }
  parentNode(node: BaseLynxElement): BaseLynxElement | null {
    return node.parentNode();
  }
  nextSibling(node: BaseLynxElement): BaseLynxElement | null {
    return node.nextSibling();
  }
  setAttribute(
    el: BaseLynxElement,
    name: string,
    value: string | StaticBlock,
    _namespace?: string | null,
  ): void {
    // Each element Angular makes with a static class has it written here
    // (`class="box"`), so it's asked for first: no static block or input
    // transform takes `class`, and the two lookups below were a step more
    // for every element.
    if (name === 'class') {
      el.setAttribute(name, value);
      return;
    }
    // The build plugin's static blocks: the root's elements come from the
    // block, which Angular hands over as a static attribute of the root.
    if (name === STATIC_BLOCK_ATTRIBUTE && isStaticBlock(value)) {
      this.#document.buildStaticBlock?.(el, value, this.staticBlockScope);
      return;
    }
    // A static attribute reaches here as a string: `flatten="false"` is
    // read as false, as the element directive's input reads it.
    el.setAttribute(name, templateAttributeValue(el.tagName, name, value));
  }
  removeAttribute(
    el: BaseLynxElement,
    name: string,
    _namespace?: string | null,
  ): void {
    el.removeAttribute(name);
  }
  addClass(el: BaseLynxElement, name: string): void {
    el.addClass(name);
  }
  removeClass(el: BaseLynxElement, name: string): void {
    el.removeClass(name);
  }
  setStyle(
    el: BaseLynxElement,
    style: string,
    value: any,
    flags?: RendererStyleFlags2,
  ): void {
    const cssKey = cssKeyFor(style, flags);
    // Important flag signals [style.foo.important] binding — append !important.
    const cssValue =
      flags != null && flags & RendererStyleFlags2.Important
        ? `${String(value)} !important`
        : value;
    el.setStyle(cssKey, cssValue);
  }
  removeStyle(
    el: BaseLynxElement,
    style: string,
    flags?: RendererStyleFlags2,
  ): void {
    el.removeStyle(cssKeyFor(style, flags));
  }
  /**
   * Angular calls setProperty for a property binding no directive takes,
   * which under this renderer is most of an element's: the element
   * directives that only declare attributes match no element (see
   * lynx-elements/declaration-only.ts). So it reads the value as their
   * inputs did.
   */
  setProperty(el: BaseLynxElement, name: string, value: any): void {
    el.setProperty(name, templateAttributeValue(el.tagName, name, value));
  }
  /**
   * Angular calls setValue for text nodes created via createText(). In the
   * browser DOM this sets node.nodeValue. In Lynx, raw-text elements store
   * their content in the 'text' attribute.
   *
   * It's also handed a `<text>`: for a `<text>` whose only child is an
   * interpolation (`<text>{{ value }}</text>`, `<text>Total: {{ n }}</text>`),
   * the build plugin takes out the text node and points the interpolation at
   * the `<text>` (its lone-texts.ts), which Angular's interpolation writes as
   * it would its text node. The `<text>` draws the text itself, with no text
   * node or LynxElement for it (#1013, #1027).
   */
  setValue(node: BaseLynxElement, value: string): void {
    if (node.tagName === 'text') {
      setLoneText(node, collapseWhitespace(value));
      return;
    }
    node.setAttribute('text', collapseWhitespace(value));
  }
  /**
   * Adds a listener to an element, or to a global target: Angular passes the
   * document stand-in for a `document:` host listener, its `body` for
   * `body:`, and its `defaultView` for `window:` (see global-events), and a
   * library can name one, as `renderer.listen('document', …)`, which
   * Angular's DOM renderer resolves the same way. In the web preview, code
   * can also pass a DOM object of its own.
   */
  listen(
    target: BaseLynxElement | GlobalTargetName | ListenTarget,
    eventName: string,
    callback: (event: any) => boolean | void,
    options?: ListenerOptions,
  ): () => void {
    const resolved =
      typeof target === 'string'
        ? globalTarget(target, eventName)
        : (target as ListenTarget);
    const remove = resolved.addEventListener(eventName, callback, options);
    // A Lynx element returns the function that removes its listener; the
    // document, the window and DOM objects return nothing.
    return typeof remove === 'function'
      ? (remove as () => void)
      : () => resolved.removeEventListener!(eventName, callback, options);
  }
}

type GlobalTargetName = 'window' | 'document' | 'body';

/** What `listen()` needs of a target: an EventTarget's two methods. */
type ListenTarget = {
  addEventListener(
    name: string,
    callback: (event: any) => unknown,
    options?: ListenerOptions,
  ): unknown;
  removeEventListener?(
    name: string,
    callback: (event: any) => unknown,
    options?: ListenerOptions,
  ): void;
};

/**
 * The object a global target's name stands for, as Angular's DOM renderer
 * finds it (`getGlobalEventTarget`), with the same error for any other.
 */
const globalTarget = (name: string, eventName: string): ListenTarget => {
  const document = globalEvents().document;
  const target =
    name === 'window'
      ? document.defaultView
      : name === 'document'
        ? document
        : name === 'body'
          ? document.body
          : null;
  if (!target) {
    throw new Error(`Unsupported event target ${name} for event ${eventName}`);
  }
  return target as ListenTarget;
};
