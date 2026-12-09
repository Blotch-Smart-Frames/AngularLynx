/**
 * LynxKeyboard in a rendered screen (issue #1284): a footer pinned to the
 * bottom edge rises by the keyboard's height, which any `<input>` or
 * `<textarea>` reports with no handler of its own, and settles back when the
 * keyboard hides or the field that had it is removed.
 */

import { Component, computed, inject, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxKeyboard } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, waitForUpdate } from './index.js';

@Component({
  selector: 'test-composer',
  imports: [LYNX_ELEMENTS],
  template: `
    <view class="footer" [style.padding-bottom]="footerPadding()">
      @if (writing()) {
        <input class="message" placeholder="Message" />
      }
      <textarea class="notes"></textarea>
      <view class="done" (bindtap)="writing.set(false)"><text>Done</text></view>
    </view>
  `,
})
class Composer {
  readonly #keyboard = inject(LynxKeyboard);
  readonly writing = signal(true);
  readonly footerPadding = computed(() => {
    const height = this.#keyboard.height();
    return height > 0 ? `${height + 8}px` : '8px';
  });
}

/**
 * A field alone: nothing in its app injects LynxKeyboard.
 */
@Component({
  selector: 'test-bare-field',
  imports: [LYNX_ELEMENTS],
  template: `<input class="bare" />`,
})
class BareField {}

const keyboard = (field: Element, height: number) =>
  fireEvent.keyboardheightchange(field, { detail: { height } });

describe('LynxKeyboard', () => {
  // These two run in order: the first leaves the keyboard up, in an app
  // that never injects LynxKeyboard, and the app's teardown after it puts
  // the height back.
  it('leaves the keyboard up at the end of a spec', async () => {
    const { container } = await render(BareField);
    const field = container.querySelector('.bare')!;
    keyboard(field, 336);
    await waitForUpdate();
    expect(field).not.toBeNull();
  });

  it("starts at 0 after the last spec's app is torn down", async () => {
    const { container } = await render(Composer);
    expect(container.querySelector('.footer')).toHaveStyle({
      paddingBottom: '8px',
    });
  });

  it("lifts a footer by an input's keyboard, and back when it hides", async () => {
    const { container } = await render(Composer);
    const footer = container.querySelector('.footer')!;
    const message = container.querySelector('.message')!;

    keyboard(message, 336);
    await waitForUpdate();
    expect(footer).toHaveStyle({ paddingBottom: '344px' });

    keyboard(message, 0);
    await waitForUpdate();
    expect(footer).toHaveStyle({ paddingBottom: '8px' });
  });

  it("follows a textarea's keyboard too", async () => {
    const { container } = await render(Composer);

    keyboard(container.querySelector('.notes')!, 300);
    await waitForUpdate();
    expect(container.querySelector('.footer')).toHaveStyle({
      paddingBottom: '308px',
    });
    keyboard(container.querySelector('.notes')!, 0);
  });

  it('settles back when the field with the keyboard is removed', async () => {
    const { container } = await render(Composer);

    keyboard(container.querySelector('.message')!, 336);
    await waitForUpdate();
    fireEvent.tap(container.querySelector('.done')!);
    await waitForUpdate();

    expect(container.querySelector('.message')).toBeNull();
    expect(container.querySelector('.footer')).toHaveStyle({
      paddingBottom: '8px',
    });
  });
});
