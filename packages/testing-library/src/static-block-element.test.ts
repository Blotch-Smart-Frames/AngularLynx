/**
 * An element of a static block, which the build plugin builds with Lynx's
 * element calls alone (no LynxElement for each element), as an app's
 * `querySelector()` finds it, taken out of the tree and put back. On the web,
 * a removed element keeps its content and can be appended anywhere again.
 *
 * Lynx destroys a removed element's painting node at the flush, so the
 * runtime puts a new native element back in its place, built from what its
 * LynxElement kept (its #recreateSubtree). A wrapper querySelector() made for
 * a block's element kept nothing: it came back as an empty `<view>`
 * (issue #1201).
 */

import {
  ApplicationRef,
  ChangeDetectorRef,
  Component,
  Directive,
  ElementRef,
  EnvironmentInjector,
  Renderer2,
  createComponent,
  inject,
} from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render, screen, waitForUpdate } from './index.js';

/**
 * Gives its element a static block, as the build plugin does to a subtree
 * with nothing in it for Angular. These specs compile just in time, which
 * the plugin's pass doesn't run on.
 */
@Directive({ selector: '[testStaticBlock]' })
class StaticBlock {
  constructor() {
    inject(Renderer2).setAttribute(
      inject(ElementRef).nativeElement,
      'ng-lynx-static',
      [
        [
          'view',
          'card',
          'padding: 4px',
          ['accessibility-label', 'Card'],
          [
            ['text', 'title', '', [], ['Title']],
            [
              'text',
              'body',
              '',
              [],
              ['Body ', ['text', 'em', '', [], ['bold']]],
            ],
          ],
        ],
        ['view', 'footer', '', [], []],
      ] as never,
    );
  }
}

@Component({
  selector: 'test-static-block-element-child',
  imports: [LYNX_ELEMENTS],
  template: `<text id="child">child</text>`,
})
class Child {}

@Component({
  selector: 'test-static-block-element',
  imports: [LYNX_ELEMENTS, StaticBlock],
  template: `
    <view id="block" testStaticBlock></view>
    <view id="elsewhere"></view>
  `,
})
class Host {
  readonly #renderer = inject(Renderer2);
  readonly #env = inject(EnvironmentInjector);
  readonly #appRef = inject(ApplicationRef);
  readonly #cdr = inject(ChangeDetectorRef);

  /**
   * Changes the tree with the renderer, as an event handler would, and asks
   * for change detection, whose end commits the removals (a removal waits
   * for it, so that a re-insert before then is a move).
   */
  change(fn: (renderer: Renderer2) => void): void {
    fn(this.#renderer);
    this.#cdr.markForCheck();
  }

  /**
   * Renders Child into `hostElement`, emptied first as on the web.
   */
  mount(hostElement: unknown): void {
    const ref = createComponent(Child, {
      environmentInjector: this.#env,
      hostElement: hostElement as Element,
    });
    this.#appRef.attachView(ref.hostView);
  }
}

type Queryable = { querySelector(selector: string): unknown };

const setUp = async () => {
  const result = await render(Host);
  const page = result.componentRef.location.nativeElement as Queryable;
  const block = page.querySelector('#block');
  const elsewhere = page.querySelector('#elsewhere');
  return { ...result, page, block, elsewhere };
};

/**
 * What the testing environment drew for the block's card.
 */
const expectCard = (card: Element | null): void => {
  expect(card).not.toBeNull();
  expect(card!.tagName.toLowerCase()).toBe('view');
  expect(card!.getAttribute('style')).toContain('padding');
  expect(card!.getAttribute('accessibility-label')).toBe('Card');
  const texts = [...card!.children];
  expect(texts.map((t) => t.getAttribute('class'))).toEqual(['title', 'body']);
  expect(card!.textContent).toBe('TitleBody bold');
};

describe("a static block's element", () => {
  it('keeps its content when it is taken out and put back', async () => {
    const { container, componentRef, block, elsewhere } = await setUp();
    const card = (block as Queryable).querySelector('.card');
    const before = container.querySelector('.card');
    expectCard(before);

    componentRef.instance.change((r) => r.removeChild(block, card));
    await waitForUpdate();
    expect(container.querySelector('.card')).toBeNull();

    componentRef.instance.change((r) => r.appendChild(elsewhere, card));
    await waitForUpdate();

    const after = container.querySelector('#elsewhere > .card');
    // A new native element: Lynx destroyed the old one at the flush.
    expect(after).not.toBe(before);
    expectCard(after);
    expect(screen.getByText('Title')).toBeTruthy();
  });

  it('keeps its content when it is put back in the same block', async () => {
    const { container, componentRef, block } = await setUp();
    const card = (block as Queryable).querySelector('.card');
    const footer = (block as Queryable).querySelector('.footer');

    componentRef.instance.change((r) => r.removeChild(block, card));
    await waitForUpdate();
    componentRef.instance.change((r) => r.insertBefore(block, card, footer));
    await waitForUpdate();

    const children = [...container.querySelector('#block')!.children];
    expect(children.map((c) => c.getAttribute('class'))).toEqual([
      'card',
      'footer',
    ]);
    expectCard(children[0]!);
  });

  it('keeps the content of an element inside it that was found too', async () => {
    const { container, componentRef, block, elsewhere } = await setUp();
    const body = (block as Queryable).querySelector('.body');
    const card = (block as Queryable).querySelector('.card');

    componentRef.instance.change((r) => r.removeChild(block, card));
    await waitForUpdate();
    componentRef.instance.change((r) => r.appendChild(elsewhere, card));
    await waitForUpdate();
    expectCard(container.querySelector('#elsewhere > .card'));

    // The element found before is the one drawn: what's written through it
    // shows.
    componentRef.instance.change((r) => r.addClass(body, 'highlighted'));
    await waitForUpdate();
    expect(
      container.querySelector('#elsewhere .body')!.getAttribute('class'),
    ).toBe('body highlighted');
  });

  it("keeps its content when the block's element is emptied for a component", async () => {
    const { container, componentRef, block, elsewhere } = await setUp();
    const card = (block as Queryable).querySelector('.card');
    const before = container.querySelector('.card');

    componentRef.instance.mount(block);
    await waitForUpdate();
    expect(container.querySelector('.card')).toBeNull();
    expect(
      [...container.querySelector('#block')!.children].map((c) => c.id),
    ).toEqual(['child']);

    componentRef.instance.change((r) => r.appendChild(elsewhere, card));
    await waitForUpdate();

    const after = container.querySelector('#elsewhere > .card');
    // A new native element, as for any removal: Lynx destroyed the one the
    // host held when it was emptied, though the testing environment keeps
    // what it drew.
    expect(after).not.toBe(before);
    expectCard(after);
  });
});
