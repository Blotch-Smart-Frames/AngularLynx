import { DestroyRef, ElementRef as NgElementRef, inject } from '@angular/core';
import { afterFrame } from '../animation/after-frame';
import { LynxElement } from '../lynx-element';
import { writePendingClasses } from '../lynx-element/class-writes';
import { MainThreadElement } from '../main-thread/main-thread-element';
import type { ElementRef } from '../types/lynx';
import { recentActivation } from './activation';
import {
  REQUEST_FOCUS,
  focusRequestCount,
  lastFocusRequest,
  watchFocusRequests,
} from './focus-requests';
import { isLeftScreen } from './left-screens';

/**
 * What a modal tells of its opening and closing, so a screen reader goes back
 * where it was (see {@link injectReturnFocus}).
 */
export type ReturnFocus = {
  /**
   * Call it as the modal starts to open. `presenter` is the control that
   * opens it, for a modal that knows; otherwise it's the one the user
   * activated last, up to 5 seconds before.
   */
  opened(presenter?: object | null): void;
  /**
   * Call it as the modal hides, in the same turn as the change that hides
   * it: the reader moves once that's on the screen.
   */
  closed(): void;
};

/** The elements a screen reader stops on without being told to. */
const STOPS = new Set(['text', 'image', 'input', 'textarea']);

/**
 * An attribute is `true` from a binding, and `'true'` written in a template.
 */
const reads = (element: ElementRef, name: string, value: boolean): boolean =>
  String(__GetAttributeByName(element, name)) === String(value);

const tagOf = (element: ElementRef): string => __GetTag(element).toLowerCase();

const isHidden = (element: ElementRef): boolean =>
  reads(element, 'accessibility-elements-hidden', true) ||
  (tagOf(element) === 'overlay' && reads(element, 'visible', false)) ||
  // The testing library's environment has no computed styles of Lynx's.
  (typeof __GetComputedStyleByKey === 'function' &&
    (__GetComputedStyleByKey(element, 'display') === 'none' ||
      __GetComputedStyleByKey(element, 'visibility') === 'hidden'));

const isStop = (element: ElementRef): boolean =>
  reads(element, 'accessibility-element', true) ||
  (STOPS.has(tagOf(element)) &&
    !reads(element, 'accessibility-element', false));

/**
 * `element` and the elements above it, up to the page.
 */
const upFrom = (element: ElementRef): ElementRef[] => {
  const path: ElementRef[] = [];
  for (let el: ElementRef | null = element; el; el = __GetParent(el)) {
    path.push(el);
  }
  return path;
};

const isWithin = (host: LynxElement, element: ElementRef): boolean => {
  // By id: an element can have more than one native reference.
  const id = host.uniqueId;
  return upFrom(element).some((el) => __GetElementUniqueID(el) === id);
};

/**
 * Whether the user can get to `element`: it's on the page, nothing hides it,
 * and it isn't going. A page that's leaving stays on the screen until its
 * animation ends, though Angular has destroyed it, or the router left it.
 */
const isShowing = (element: ElementRef): boolean => {
  const page = __GetElementUniqueID(__GetPageElement());
  for (const el of upFrom(element)) {
    if (isHidden(el)) return false;
    const id = __GetElementUniqueID(el);
    if (id === page) return true;
    const wrapper = LynxElement.byUniqueId(id);
    if (wrapper && (wrapper.isDestroyed || isLeftScreen(wrapper))) return false;
  }
  return false;
};

/**
 * The first element in `root`, itself included, that a reader stops on.
 */
const firstStop = (root: ElementRef): ElementRef | undefined => {
  if (isHidden(root)) return undefined;
  if (isStop(root)) return root;
  for (const child of __GetChildren(root)) {
    const stop = firstStop(child);
    if (stop) return stop;
  }
  return undefined;
};

/**
 * The element a reader stops on for `element`. A control's tap is often
 * handled beside its stop: `ui-button`'s host listens, and the `<text>` in it
 * is what TalkBack and VoiceOver focus. Android refuses any other element.
 */
const stopFor = (element: ElementRef): ElementRef | undefined =>
  firstStop(element) ?? upFrom(element).find(isStop);

/**
 * The first element on screen that matches, as a covered page may have one.
 */
const findShowing = (selector: string): ElementRef | undefined => {
  writePendingClasses();
  return __QuerySelectorAll(__GetPageElement(), selector, {}).find(isShowing);
};

/** The modals that are open, or closing, in the order they opened. */
const modals: ModalFocus[] = [];

class ModalFocus implements ReturnFocus {
  readonly #host: LynxElement;
  readonly #target: () => string | null | undefined;
  #opener: WeakRef<LynxElement> | undefined;
  /** The modal the opener is in, for when that one has closed too. */
  #beneath: ModalFocus | undefined;
  /** How many times the reader had been sent somewhere as it opened. */
  #requests = 0;
  #unwatch: (() => void) | undefined;
  #cancel: (() => void) | undefined;

  constructor(host: LynxElement, target: () => string | null | undefined) {
    this.#host = host;
    this.#target = target;
  }

  opened(presenter?: object | null): void {
    const opener =
      recentActivation() ??
      (presenter instanceof LynxElement ? presenter : undefined);
    // Opened again by a control inside it, as from a button that closed it:
    // the reader still came from where it first did.
    if (!opener || !isWithin(this.#host, opener.element)) {
      this.#opener = opener && new WeakRef(opener);
      this.#beneath =
        opener &&
        modals
          .filter(
            (modal) => modal !== this && isWithin(modal.#host, opener.element),
          )
          .at(-1);
    }
    this.#forget();
    modals.push(this);
    this.#unwatch = watchFocusRequests();
    this.#requests = focusRequestCount();
  }

  closed(): void {
    if (!modals.includes(this) || this.#cancel) return;
    // Until then the modal's window may still be up and its exclusive focus
    // on, and a reader sent elsewhere doesn't go. Both end in the flush this
    // waits for, and native runs a UI method after what the flush changed.
    this.#cancel = afterFrame(() => {
      const target = this.#destination();
      this.#forget();
      // With no screen reader on, Android answers that there's none.
      if (target) {
        new MainThreadElement(target).invoke(REQUEST_FOCUS).catch(() => {});
      }
    });
  }

  /**
   * Ends this opening: nothing waits, and it's no longer an open modal.
   */
  #forget(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#unwatch?.();
    this.#unwatch = undefined;
    const index = modals.indexOf(this);
    if (index >= 0) modals.splice(index, 1);
  }

  #destination(): ElementRef | undefined {
    if (this.#appMovedReader()) return undefined;
    // A modal open over an element keeps the reader from it.
    const top = modals
      .filter((modal) => modal !== this && !modal.#cancel)
      .at(-1);
    const found = [this.#named(), this.#openerShowing()].find(
      (element) => element && (!top || isWithin(top.#host, element)),
    );
    return found && stopFor(found);
  }

  #named(): ElementRef | undefined {
    const selector = this.#target();
    return selector ? findShowing(selector) : undefined;
  }

  /**
   * Whether the reader was last sent somewhere outside this modal that's
   * still there: by the app, or by a modal that opened since.
   */
  #appMovedReader(): boolean {
    const request = lastFocusRequest();
    return (
      !!request &&
      request.order > this.#requests &&
      !isWithin(this.#host, request.element) &&
      isShowing(request.element)
    );
  }

  /**
   * The opener, if it's there to go back to. One in a modal that has closed
   * since (a dialog whose button opened the next) isn't, and the reader goes
   * to what opened that one.
   */
  #openerShowing(): ElementRef | undefined {
    const opener = this.#opener?.deref()?.element;
    if (opener && isShowing(opener)) return opener;
    return this.#beneath && this.#beneath.#openerShowing();
  }
}

/**
 * Sends a screen reader back where it was once a modal closes: to the element
 * that matches `target`, if it gives a selector and one is on the screen, and
 * otherwise to the control that opened the modal. `@blotch/ui`'s dialogs and
 * sheets have it built in, as their `returnFocus` input. Use it in a modal
 * of your own.
 *
 * Call it where you can call `inject()`, in the component or directive the
 * modal's content is in. Destroying that counts as closing it.
 *
 * It leaves the reader alone when the control is gone, or on a screen the
 * app has left, when the app has moved the reader itself with
 * `LynxAccessibility.requestFocus()`, and when another modal has opened. With
 * no screen reader on, it does nothing: it's not the keyboard's focus.
 *
 * @usageNotes
 * ```ts
 * readonly returnFocus = input<string>();
 * readonly #focus = injectReturnFocus(this.returnFocus);
 *
 * show(): void {
 *   this.#focus.opened();
 *   this.visible.set(true);
 * }
 *
 * hide(): void {
 *   this.visible.set(false);
 *   this.#focus.closed();
 * }
 * ```
 */
export const injectReturnFocus = (
  target: () => string | null | undefined = () => undefined,
): ReturnFocus => {
  const host: unknown = inject(NgElementRef).nativeElement;
  // A server render and another renderer's elements have no reader to move.
  if (!(host instanceof LynxElement)) return { opened() {}, closed() {} };
  const focus = new ModalFocus(host, target);
  inject(DestroyRef).onDestroy(() => focus.closed());
  return focus;
};
