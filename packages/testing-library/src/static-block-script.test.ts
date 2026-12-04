/**
 * A main-thread script's writes to an element of a static block, which the
 * build plugin builds with Lynx's element calls alone (no LynxElement for each
 * element), reached as a script reaches one: through `event.target`, or its
 * own querySelector(). On the web, an attribute a script sets stays on the
 * element.
 *
 * An element that's taken out and put back gets a new native element, built
 * from what its LynxElement kept (its #recreateSubtree): projected content in
 * an `@if` toggled off and on is the commonest case. A script's write to a
 * block's element went straight to native, with no LynxElement to keep it,
 * and was lost there (issue #1204).
 *
 * In a file of their own: the testing environment numbers elements from 0
 * again for each test, and the runtime's wrappers for an earlier test's
 * elements can answer a lookup by the same number (issue #1200).
 */

import {
  Component,
  Directive,
  ElementRef,
  Renderer2,
  inject,
  signal,
} from '@angular/core';
import { LYNX_ELEMENTS, MainThreadElement } from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitForUpdate } from './index.js';

const shown = signal(true);

/**
 * Shows what's projected into it only while `shown` is true: Angular keeps
 * the projected elements while it's false, and puts the same ones back.
 */
@Component({
  selector: 'test-toggled-slot',
  imports: [LYNX_ELEMENTS],
  template: `
    <view class="slot">
      @if (shown()) {
        <ng-content />
      }
    </view>
  `,
})
class ToggledSlot {
  readonly shown = shown;
}

/**
 * Gives its element a static block, as the build plugin does to a subtree
 * with nothing in it for Angular: a card holding a title. These specs compile
 * just in time, which the plugin's pass doesn't run on.
 */
@Directive({ selector: '[testStaticBlock]' })
class StaticBlock {
  constructor() {
    inject(Renderer2).setAttribute(
      inject(ElementRef).nativeElement,
      'ng-lynx-static',
      [
        ['view', 'card', '', [], [['text', 'title', '', [], ['Title']]]],
      ] as never,
    );
  }
}

@Component({
  selector: 'test-projected-static-block',
  imports: [LYNX_ELEMENTS, ToggledSlot, StaticBlock],
  template: `
    <test-toggled-slot>
      <view class="block" testStaticBlock></view>
    </test-toggled-slot>
  `,
})
class ProjectedStaticBlock {}

/**
 * Takes the projected content away, then puts it back.
 */
const toggle = async (): Promise<void> => {
  shown.set(false);
  await waitForUpdate();
  shown.set(true);
  await waitForUpdate();
};

/**
 * What a script's `event.target` is for a touch on the block's card: the
 * testing environment's native elements are the DOM's.
 */
const scriptOnCard = (container: Element): MainThreadElement =>
  new MainThreadElement(container.querySelector('.card') as never);

beforeEach(() => {
  shown.set(true);
  // test-toggled-slot and test-projected-static-block are no Lynx elements:
  // each falls back to a view, with a warning.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a main-thread script's write to a static block's element", () => {
  it('keeps the attribute when the element is taken out and put back', async () => {
    const { container } = await render(ProjectedStaticBlock);
    scriptOnCard(container).setAttribute('accessibility-label', 'Tapped');
    await waitForUpdate();
    expect(
      container.querySelector('.card')!.getAttribute('accessibility-label'),
    ).toBe('Tapped');

    await toggle();

    const card = container.querySelector('.block > .card');
    expect(card!.getAttribute('accessibility-label')).toBe('Tapped');
    // With the rest of the block.
    expect(card!.textContent).toBe('Title');
  });

  it('keeps the styles', async () => {
    const { container } = await render(ProjectedStaticBlock);
    scriptOnCard(container).setStyleProperties({
      opacity: '0.5',
      transform: 'translateX(10px)',
    });
    await waitForUpdate();

    await toggle();

    const style = container.querySelector('.card')!.getAttribute('style');
    expect(style).toContain('opacity: 0.5');
    expect(style).toContain('translateX(10px)');
  });

  it("keeps a class, beside the block's own", async () => {
    const { container } = await render(ProjectedStaticBlock);
    scriptOnCard(container).setAttribute('class', 'card pressed');
    await waitForUpdate();

    await toggle();

    expect(container.querySelector('.card')!.getAttribute('class')).toBe(
      'card pressed',
    );
  });

  it('keeps a write to an element the script found with its own querySelector()', async () => {
    const { container } = await render(ProjectedStaticBlock);
    const block = new MainThreadElement(
      container.querySelector('.block') as never,
    );
    block.querySelector('.title')!.setAttribute('accessibility-label', 'Hi');
    await waitForUpdate();

    await toggle();

    expect(
      container.querySelector('.title')!.getAttribute('accessibility-label'),
    ).toBe('Hi');
  });

  it('keeps the text it sets on a text', async () => {
    const { container } = await render(ProjectedStaticBlock);
    new MainThreadElement(
      container.querySelector('.title') as never,
    ).setAttribute('text', 'Updated');
    await waitForUpdate();
    expect(container.querySelector('.title')!.textContent).toBe('Updated');

    await toggle();

    expect(container.querySelector('.title')!.textContent).toBe('Updated');
  });
});
