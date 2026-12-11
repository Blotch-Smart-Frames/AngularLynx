import { devStats } from '../devtools/stats';
import { globalEvents } from '../global-events';
import { listenForKeyboard } from '../keyboard/keyboard';
import {
  listenForScrollsFromTheStart,
  LynxElement,
  type LynxListElement,
  scheduleSettleFlushForNewElement,
} from '../lynx-element';
import { ANDROID_BLUR_CAPTURE_TARGET, isAndroid } from './android-blur-capture';
import { followColorScheme } from './page-color-scheme';
import { markPlatform } from './page-platform';
import { followSafeAreaInsets } from './page-safe-area';
import {
  __pageElementRef,
  setPageElementRef,
  takePageHandOver,
} from './page-ref';

import { createNativeRefByTag } from './create-native-ref';
import { LynxVideoElement } from '../canvas/video-element';
import { canvasElementFor } from './canvas-element-factory';
import { hostElementOf } from './host-elements';
import { INLINE_FLOW_TAGS, WEB_TEXT_TAGS } from './web-tags';
import {
  createCommentElement,
  createImageElement,
  createPageElement,
  createTextElement,
  createViewElement,
} from './element-creators';
import { listElementFor } from './optional-elements';
import type { ElementRef } from '../types/lynx';
import type { LynxDocumentBase } from './types';
import type { StaticBlock } from '../static-blocks/static-block';
import { staticBlockOwner } from '../static-blocks/owner';

/**
 * The page a previous app rendered into, emptied, when a hot update
 * bootstraps the app again (see `handOverPageToNextApp`). A Lynx page has one
 * page element, and the engine shows the first one created: a second
 * `__CreatePage()` gives the new app a page that's never shown, while the old
 * app's elements, whose views are gone, stay on screen. Angular's
 * `ApplicationRef.destroy()` doesn't remove a root component's elements (in a
 * browser they also stay in the page), so they're removed here.
 *
 * @returns The page element, or `null` when no re-bootstrap handed one over.
 */
const takeOverPage = (): ElementRef | null => {
  const page = __pageElementRef;
  if (!takePageHandOver() || !page) return null;
  for (const child of __GetChildren(page) ?? []) {
    __RemoveElement(page, child);
  }
  return page;
};

/**
 * Main-thread document that creates native Lynx elements via PAPI functions.
 * Each createElement call wraps a PAPI call (__CreateView, __CreateText, etc.)
 * and returns a LynxElement wrapping the native ElementRef. The document owns
 * the root page element and tracks its unique ID for child element creation.
 */
export class LynxDocument implements LynxDocumentBase {
  page!: LynxElement;
  #pageId = 0;
  #pageElementRequested = false;

  constructor() {}
  /**
   * The app's page, which every element goes under. The first call makes it
   * (Angular's bootstrap, through the renderer's `selectRootElement`), and
   * every later call returns it again.
   *
   * A Lynx page has one page element. Each `__CreatePage()` makes the new
   * page the engine's root (`PageElement`'s constructor calls the element
   * manager's `SetRoot`), so a second one took the root from the page the
   * app is drawn in: iOS couldn't make a view for it ("LynxCreateUIException:
   * page ui not found"), and what went into it never left the screen.
   * `LynxPortal` asks for the page each time it opens an overlay, and did
   * exactly that (#458).
   */
  createRootElement(): LynxElement {
    // Declared with `!`, so it's undefined until the first call.
    if (this.page) return this.page;
    const takenOver = takeOverPage();
    const pageElement = takenOver ?? __CreatePage('0', 0);
    this.page = new LynxElement(pageElement);
    // A page taken over from the app before keeps that app's classes, which
    // only native knows.
    if (!takenOver) this.page.markNew();
    this.page.tagName = 'page';
    // Prevent Angular from reparenting or removing the root page element
    // during normal component lifecycle (appendChild/remove calls).
    this.page.isRootPageElement = true;
    // What's in it is held by it, so the registry can hold it as it is.
    LynxElement.usePage(this.page);
    if (isAndroid()) {
      // What every blur-view blurs on Android (see create-blur-view-element).
      __SetID(pageElement, ANDROID_BLUR_CAPTURE_TARGET);
    }
    this.#pageId = __GetElementUniqueID(pageElement);
    setPageElementRef(pageElement);
    // The document and window hear the screen's events from the page.
    globalEvents().attach(
      this.page,
      (id) =>
        // A static block's element has no wrapper: its touches are its owner's.
        LynxElement.byUniqueId(id) ?? staticBlockOwner(id),
    );
    // Every env(safe-area-inset-*) reads the insets the shell sends from the
    // page's variables.
    followSafeAreaInsets(this.page);
    // `page.dark` holds a stylesheet's dark values: the page has the class
    // while the device, or the app's own choice, is dark.
    followColorScheme(this.page);
    // `page.platform-ios` and the like hold a stylesheet's per-platform values.
    markPlatform(this.page);
    return this.page;
  }
  createElement(name: string, value?: string): LynxElement | LynxListElement {
    // A component's host is a view, unless the component registered another
    // element for it (registerHostElement). An HTML tag is the Lynx element it
    // renders as: a `div` a view, a `span` a text (see web-tags.ts).
    const tag = hostElementOf(name);
    // `__PROFILE__` is a build-time `define`. In the test config it's `false`
    // (dead-code-eliminated), so the increment is unreachable from Vitest.
    /* v8 ignore next */
    if (__PROFILE__) devStats.elementCreated++;
    // Ensure content created outside a CD cycle (e.g. a lazy route component
    // built by RouterOutlet during navigation) still gets flushed — see
    // scheduleSettleFlush(). A no-op during normal in-cycle rendering.
    scheduleSettleFlushForNewElement();
    // A `<view>`, `<text>` or `<image>` written as itself, which is most of
    // what a screen makes (each row of a `@for`, say), skips the dozen tag
    // checks below, none of which takes it: it's one `__Create*` call and a
    // LynxElement. On PrimJS, which interprets every one of those checks and
    // calls, that and #rulesUnread's took 4-5% off screens of 15,000 views
    // or texts under `node --jitless` (benchmarks/harness/node-mount.mjs,
    // issue #444). A
    // component registered as one of them (registerHostElement) maps the
    // name to another tag, so it isn't `name` any more and takes the rest.
    if (tag === name) {
      const plain =
        tag === 'view'
          ? createViewElement(this.#pageId)
          : tag === 'text'
            ? createTextElement(this.#pageId)
            : tag === 'image'
              ? createImageElement(this.#pageId)
              : null;
      if (plain !== null) {
        const el = new LynxElement(plain);
        el.markNew();
        el.tagName = tag;
        return el;
      }
    }
    // 'list' returns a LynxListElement (a virtual-tree wrapper, not a raw ref)
    // and 'page' returns the singleton root — both are special and are never
    // recreated, so they are handled here rather than via the shared raw-ref
    // dispatch (createNativeRefByTag), which the recreation path also uses.
    // Without the list's code (see optional-elements.ts) a <list> is made as
    // the plain view an unknown tag is.
    const list = tag === 'list' ? listElementFor(this.#pageId) : null;
    if (list) {
      list.markNew();
      listenForScrollsFromTheStart(list);
      return list;
    }
    if (tag === 'page') {
      const result = createPageElement(this.page, this.#pageElementRequested);
      this.#pageElementRequested = result.pageElementRequested;
      return result.element;
    }
    const element = createNativeRefByTag(tag, this.#pageId, value);
    // A canvas has HTMLCanvasElement's API: width, height and getContext(),
    // in the apps the build gives the canvas (see canvas-element-factory.ts).
    // A video can be read as an image, as HTMLVideoElement can.
    const el =
      (tag === 'canvas' ? canvasElementFor(element) : null) ??
      (tag === 'video'
        ? new LynxVideoElement(element)
        : new LynxElement(element));
    // Its native element is new, with no classes: they can wait for the end
    // of the cycle (see LynxElement's #nativeClasses).
    el.markNew();
    el.tagName = tag;
    // raw-text bakes its text into the native element at creation, bypassing the
    // cached setter path — seed the recreation cache so a remounted raw-text can
    // be rebuilt via __CreateRawText with the same text.
    if (tag === 'raw-text') {
      el.setInitialText(value ?? '');
    }
    // Before any attribute is set: a blur-view with no attributes must still
    // set its (empty) material, or it inherits a parent blur-view's.
    if (tag === 'blur-view') {
      el.updateBlurMaterial();
    }
    if (tag === 'scroll-view') listenForScrollsFromTheStart(el);
    // Every field tells LynxKeyboard how tall the keyboard is.
    if (tag === 'input' || tag === 'textarea') listenForKeyboard(el);
    // A browser draws an `<img>` at the picture's own size until CSS gives it
    // another; a Lynx `<image>` with no size is 0 × 0. `auto-size` sizes it to
    // the picture once it loads, and does nothing once CSS sets a size.
    if (name === 'img') el.setAttribute('auto-size', true);
    // An HTML text tag takes its ancestors' text styles, and an inline one
    // shares a line with the text beside it (see LynxElement's #regroup).
    if (tag === 'text' && WEB_TEXT_TAGS.has(name)) {
      el.markWebText(INLINE_FLOW_TAGS.has(name));
      // And a <q> draws quotation marks around its text (see markQuote).
      if (name === 'q') el.markQuote();
    }
    return el;
  }
  createText(value: string): LynxElement {
    scheduleSettleFlushForNewElement();
    // Its native element waits for its parent: alone in a <text>, it's drawn
    // as the <text>'s `text` attribute and has none (see LynxElement's
    // #folded). Lynx for Web's <x-text> draws no `text` attribute, and a
    // server render's snapshot has a raw-text for each.
    if (!__WEB__ && !__ENABLE_SSR__) return LynxElement.rawText(value);
    const text = __CreateRawText(value);
    const lynxElement = new LynxElement(text);
    // Its native element is in no tree yet (see LynxElement's #unplaced).
    lynxElement.markUnplaced();
    lynxElement.tagName = 'raw-text';
    // Seed the recreation cache: the text is baked into the native ref at
    // creation and never flows through a cached setter, so without this a
    // remounted raw-text would rebuild empty (see LynxElement.setInitialText /
    // #recreateSubtree).
    lynxElement.setInitialText(value);
    return lynxElement;
  }
  createComment(): LynxElement {
    scheduleSettleFlushForNewElement();
    const element = createCommentElement(this.#pageId);
    const el = new LynxElement(element);
    el.markUnplaced();
    // tagName 'comment' is the SOLE marker LynxListElement.getUIChildren() uses
    // to skip these @for/@if insertion anchors. It deliberately does not go in a
    // WeakSet of element refs — hashing a native ref crashes the Lepus engine
    // (see getUIChildren). Keep this tag and that filter in sync.
    el.tagName = 'comment';
    return el;
  }
  appendChild(newChild: LynxElement): void {
    this.page.appendChild(newChild);
  }
  buildStaticBlock(root: LynxElement, block: StaticBlock, scope: string): void {
    root.setStaticBlock(block, scope);
  }
}
