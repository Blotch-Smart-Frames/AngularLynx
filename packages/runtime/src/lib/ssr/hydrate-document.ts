import { LynxElement } from '../lynx-element';
import { LynxDocument, type LynxDocumentBase } from '../lynx-document';
import { globalEvents } from '../global-events';
import { hostElementOf } from '../lynx-document/host-elements';
import { listenForKeyboard } from '../keyboard/keyboard';
import { INLINE_FLOW_TAGS, WEB_TEXT_TAGS } from '../lynx-document/web-tags';
import { ANONYMOUS_TEXT_CLASS } from '../lynx-element/text-flow';
import { followColorScheme } from '../lynx-document/page-color-scheme';
import { markPlatform } from '../lynx-document/page-platform';
import { followSafeAreaInsets } from '../lynx-document/page-safe-area';
import { setPageElementRef } from '../lynx-document/page-ref';
import type { ElementRef } from '../types/lynx';
import { staticBlockOwner } from '../static-blocks/owner';
import {
  type StaticBlock,
  staticBlockSize,
} from '../static-blocks/static-block';

/**
 * Hydration-aware document that reconnects Angular's element tree to
 * pre-existing native elements (created by the Lynx engine from a snapshot)
 * instead of creating new ones. Once the hydration queue is exhausted,
 * falls through to a normal LynxDocument for subsequent dynamic mutations.
 */
export class LynxHydrateDocument implements LynxDocumentBase {
  readonly #queue: ElementRef[];
  #cursor = 0;
  /** The element the snapshot gave out last (see buildStaticBlock). */
  #last: LynxElement | null = null;
  #fallback: LynxDocument | null = null;
  #page: LynxElement | null = null;
  readonly #pageElementRef: ElementRef;

  constructor(pageElementRef: ElementRef, elementQueue: ElementRef[]) {
    this.#pageElementRef = pageElementRef;
    this.#queue = elementQueue;
  }

  #isHydrating(): boolean {
    // A <q>'s quotation marks are in the snapshot too, taken by its wrapper
    // (see LynxElement.markQuote), and Angular never asks for them: they're
    // skipped here, before every element is taken. So a closing mark left at
    // the end of the snapshot doesn't keep hydration going, which would give
    // the next element made the mark.
    while (
      this.#cursor < this.#queue.length &&
      LynxElement.isQuoteMark(this.#queue[this.#cursor]!)
    ) {
      this.#cursor++;
    }
    return this.#cursor < this.#queue.length;
  }

  /**
   * Lazily create the fallback document for post-hydration mutations.
   * Reuses the same page element so Angular's root stays consistent.
   */
  #getFallback(): LynxDocument {
    if (!this.#fallback) {
      this.#fallback = new LynxDocument();
      // Backfill the fallback's page reference without calling __CreatePage
      // again — the page already exists from the snapshot.
      this.#fallback.page = this.#page!;
    }
    return this.#fallback;
  }

  #nextElement(): LynxElement {
    // Callers (createElement/createText/createComment) already gate on
    // #isHydrating() before reaching here, so the queue is guaranteed to have
    // an entry. The defensive re-check has been folded into a single throw
    // path (ignored) rather than a two-branch if to keep the coverage report
    // clean while still failing loudly on a future caller that forgets the
    // guard.
    /* v8 ignore next 4 */
    if (this.#cursor >= this.#queue.length) {
      throw new Error(
        'Hydration queue exhausted during initial render — snapshot/template mismatch',
      );
    }
    let ref = this.#queue[this.#cursor++]!;
    // Loose text that the server render drew in an anonymous <text> (see
    // LynxElement's #regroup) has the <text> just before it in the snapshot.
    // Angular never asks for it, so it's taken here, and marked for what it
    // is. It's always followed by what it holds. (A <q>'s quotation marks
    // were skipped already, by #isHydrating.)
    while (
      __GetClasses(ref).includes(ANONYMOUS_TEXT_CLASS) &&
      this.#cursor < this.#queue.length
    ) {
      new LynxElement(ref).markAnonymousText();
      ref = this.#queue[this.#cursor++]!;
    }
    this.#last = new LynxElement(ref);
    return this.#last;
  }

  createRootElement(): LynxElement {
    // Every later call gets the same page, as LynxDocument's does: a second
    // wrapper would attach the global events and follow the insets and the
    // color scheme a second time.
    if (this.#page) return this.#page;
    // Reuse the page element the engine reconstructed from the snapshot
    // instead of calling __CreatePage which would create a duplicate.
    const page = new LynxElement(this.#pageElementRef);
    page.tagName = 'page';
    page.isRootPageElement = true;
    this.#page = page;
    // As LynxDocument does: the elements under it are the app's, and an
    // animation timing that reads the page's variables reads them by its
    // classes, such as `dark` (see LynxElement.animationTiming).
    LynxElement.usePage(page);
    // Every element made after hydration (a static block's, a recreated
    // one's) names the page's id, as LynxDocument.createRootElement makes
    // sure for a page it creates (see getPageId).
    setPageElementRef(this.#pageElementRef);
    // The document and window hear the screen's events from the page.
    globalEvents().attach(
      page,
      (id) =>
        // A static block's element has no wrapper: its touches are its owner's.
        LynxElement.byUniqueId(id) ?? staticBlockOwner(id),
    );
    // As LynxDocument does: env(safe-area-inset-*) reads the shell's insets.
    followSafeAreaInsets(page);
    // And `page.dark` follows the device's appearance.
    followColorScheme(page);
    // And `page.platform-*` names the platform.
    markPlatform(page);
    return page;
  }

  createElement(tag: string, value?: string): LynxElement {
    if (!this.#isHydrating()) {
      return this.#getFallback().createElement(tag, value) as LynxElement;
    }

    // Return the next pre-existing element from the queue. Angular calls
    // createElement in the same deterministic order as the original render,
    // so the queue order matches.
    if (tag === 'page') {
      return this.#page!;
    }
    const el = this.#nextElement();
    // The snapshot holds the element the host registered (registerHostElement),
    // or the one an HTML tag renders as, so the wrapper takes its tag too.
    el.tagName = hostElementOf(tag);
    // As LynxDocument does: a field from the snapshot tells LynxKeyboard how
    // tall the keyboard is too.
    if (el.tagName === 'input' || el.tagName === 'textarea') {
      listenForKeyboard(el);
    }
    // An overlay's children are in the full-size view the runtime gives it
    // (see LynxElement's #overlayContent), which the snapshot has as the
    // overlay's one child, right after it. Angular never asks for it, so
    // it's taken here, and the overlay puts its children in it.
    if (el.tagName === 'overlay' && __FirstElement(el.element)) {
      el.hydrateOverlayContent(this.#queue[this.#cursor++]!);
    }
    // As LynxDocument does: an HTML text tag inherits text styles, and an
    // inline one shares a line with the text beside it.
    if (el.tagName === 'text' && WEB_TEXT_TAGS.has(tag)) {
      el.markWebText(INLINE_FLOW_TAGS.has(tag));
      // And a <q> takes the quotation marks the server render drew, its
      // first and last children, which are always there.
      if (tag === 'q') {
        el.markQuote([__FirstElement(el.element)!, __LastElement(el.element)!]);
      }
    }
    return el;
  }

  createText(value: string): LynxElement {
    if (!this.#isHydrating()) {
      return this.#getFallback().createText(value);
    }
    const el = this.#nextElement();
    el.tagName = 'raw-text';
    // Seed the same recreation/normalization cache a freshly-created raw-text
    // gets (see LynxDocument.createText). Without this, #rawText stays
    // undefined; if this element is later touched by the flush-time whitespace
    // pass (e.g. a sibling run inside the same <text> changes), it would read
    // back '' and blank this correctly-hydrated text.
    el.setInitialText(value);
    return el;
  }

  createComment(): LynxElement {
    if (!this.#isHydrating()) {
      return this.#getFallback().createComment();
    }
    const el = this.#nextElement();
    el.tagName = 'comment';
    el.hydrateAnchor();
    return el;
  }

  appendChild(newChild: LynxElement): void {
    // During hydration: no-op — the tree structure is already correct
    // in the native layer from the snapshot reconstruction.
    if (this.#isHydrating()) return;
    // The optional-chaining transform generates a synthetic branch that v8's
    // provider counts inconsistently; the two-branch behavior (page set vs
    // not) is exercised by the "delegates to page" and "before createRoot"
    // tests. Ignore the synthetic branch here.
    /* v8 ignore next */
    this.#page?.appendChild(newChild);
  }

  buildStaticBlock(root: LynxElement, block: StaticBlock, scope: string): void {
    // The server render built the block's elements, which come right after
    // the root in the snapshot: Angular never asks for them, so they're
    // taken here. Angular sets the block's attribute as it creates the root,
    // before it creates anything else.
    if (root === this.#last && this.#isHydrating()) {
      this.#cursor += staticBlockSize(block);
      root.setStaticBlock(block, scope, false);
      return;
    }
    root.setStaticBlock(block, scope);
  }
}
