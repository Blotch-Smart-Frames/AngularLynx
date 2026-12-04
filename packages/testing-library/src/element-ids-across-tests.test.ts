/**
 * The testing environment numbers its elements from 0 again for each test
 * (its reset after each test makes a new element tree), so a test's elements
 * have the ids an earlier test's had. The runtime finds an element's wrapper
 * by that id, and kept the earlier test's wrappers, weakly, until they were
 * collected. So `querySelector()` on an element with no wrapper of its own
 * (a static block's) could return the wrapper of the earlier test's element
 * with the same id, and what the test did through it went to that element,
 * which is no longer in any page (issue #1200). On a device ids aren't
 * reused within a page, so this only happened in tests.
 */

import {
  ChangeDetectorRef,
  Component,
  Directive,
  ElementRef,
  Renderer2,
  inject,
} from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { cleanup, render, waitForUpdate } from './index.js';

/**
 * Gives its element a static block, as the build plugin does to a subtree
 * with nothing in it for Angular: its elements get no wrapper until a query
 * reaches one. These specs compile just in time, which the plugin's pass
 * doesn't run on.
 */
@Directive({ selector: '[testStaticBlock]' })
class StaticBlock {
  constructor() {
    inject(Renderer2).setAttribute(
      inject(ElementRef).nativeElement,
      'ng-lynx-static',
      [['text', 'folded', '', [], ['Folded']]] as never,
    );
  }
}

@Component({
  selector: 'test-element-ids-across-tests',
  imports: [LYNX_ELEMENTS, StaticBlock],
  template: `<view id="block" testStaticBlock></view>`,
})
class Host {
  readonly #renderer = inject(Renderer2);
  readonly #cdr = inject(ChangeDetectorRef);

  /**
   * Adds a class with the renderer, as an event handler would, and asks for
   * change detection, whose end writes it.
   */
  addClass(element: unknown, name: string): void {
    this.#renderer.addClass(element, name);
    this.#cdr.markForCheck();
  }
}

type Queryable = { querySelector(selector: string): unknown };
type Wrapper = { element: unknown };

/**
 * The globals the setup file gives these specs: the Lynx environment, and
 * the hook its reset runs last.
 */
const testing = globalThis as typeof globalThis & {
  lynxTestingEnv: { reset(): void; switchToMainThread(): void };
  onResetLynxTestingEnv: (() => void) | undefined;
};

const env = () => testing.lynxTestingEnv;

const findFolded = async () => {
  const result = await render(Host);
  const host = result.componentRef.location.nativeElement as Queryable;
  const block = host.querySelector('#block') as Queryable;
  const folded = block.querySelector('.folded') as Wrapper;
  return { ...result, folded };
};

describe('an element found after a reset that reused its id', () => {
  it('is the new element, not the one the id named before the reset', async () => {
    // What the auto-cleanup does between two tests, in one test, so it
    // doesn't depend on another test having run. The first wrapper is kept,
    // so it can't be collected before the id is looked up again.
    const first = await findFolded();
    const earlier = first.folded;
    const earlierId = __GetElementUniqueID(earlier.element as never);
    cleanup();
    env().reset();

    const { container, componentRef, folded } = await findFolded();
    // The new tree gave the new element the old one's id.
    expect(__GetElementUniqueID(folded.element as never)).toBe(earlierId);
    expect(folded).not.toBe(earlier);
    expect(container.querySelector('.folded')).toBe(folded.element);

    // What's written through it shows on the screen.
    componentRef.instance.addClass(folded, 'found');
    await waitForUpdate();
    expect(container.querySelector('.folded')!.getAttribute('class')).toBe(
      'folded found',
    );
  });

  it('is the new element when the reset hook threw', async () => {
    const earlier = (await findFolded()).folded;
    cleanup();
    // The environment runs the hook last, once the new tree is made.
    const hook = testing.onResetLynxTestingEnv;
    testing.onResetLynxTestingEnv = () => {
      throw new Error('hook failed');
    };
    try {
      expect(() => env().reset()).toThrow('hook failed');
    } finally {
      testing.onResetLynxTestingEnv = hook;
    }
    // What the hook would have done.
    env().switchToMainThread();

    const { folded } = await findFolded();
    expect(folded).not.toBe(earlier);
  });
});
