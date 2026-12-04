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
import { render, waitForUpdate } from './index.js';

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
 * The first test's wrapper for the block's `<text>`, kept so it can't be
 * collected before the second test looks its id up, as a wrapper that
 * something still holds (a test's own variable, an Angular view) isn't.
 */
let earlier: Wrapper | undefined;

const findFolded = async () => {
  const result = await render(Host);
  const host = result.componentRef.location.nativeElement as Queryable;
  const block = host.querySelector('#block') as Queryable;
  const folded = block.querySelector('.folded') as Wrapper;
  return { ...result, folded };
};

describe('an element found in a test after one whose element had its id', () => {
  it('finds the first test its own element', async () => {
    const { container, folded } = await findFolded();
    earlier = folded;
    expect(container.querySelector('.folded')).toBe(folded.element);
  });

  it('finds the second test its own element, not the first test’s', async () => {
    const { container, componentRef, folded } = await findFolded();
    expect(earlier).toBeDefined();
    expect(folded).not.toBe(earlier);
    expect(container.querySelector('.folded')).toBe(folded.element);

    // What's written through it shows on the screen.
    componentRef.instance.addClass(folded, 'found');
    await waitForUpdate();
    expect(container.querySelector('.folded')!.getAttribute('class')).toBe(
      'folded found',
    );
  });
});
