/**
 * `createComponent(Cmp, { hostElement })` on Lynx's element tree. On the
 * web, Angular renders the component into the element it's given. On Lynx
 * the renderer's selectRootElement() used to return the page whatever it was
 * given, so the component's template went under the page and the element
 * stayed empty (issue #1193).
 */

import {
  ApplicationRef,
  type ComponentRef,
  Component,
  Directive,
  ElementRef,
  EnvironmentInjector,
  createComponent,
  inject,
} from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render, screen, waitForUpdate } from './index.js';

@Component({
  selector: 'test-host-element-child',
  imports: [LYNX_ELEMENTS],
  template: `<text id="child">child</text>`,
})
class Child {}

/**
 * Hands its element to the component that mounts into it. A `viewChild()`
 * query would need the metadata ahead-of-time compilation adds, and these
 * specs compile just in time (see render()'s `componentRef`).
 */
@Directive({ selector: '[testMountHost]' })
class MountHost {
  constructor() {
    inject(Mounter).host = inject(ElementRef);
  }
}

/**
 * Mounts Child into its `#host` view, as a portal or a library that attaches
 * a component to an element it already has does.
 */
@Component({
  selector: 'test-host-element-mounter',
  imports: [LYNX_ELEMENTS, MountHost],
  template: `
    <view id="before"></view>
    <view id="host" testMountHost><text id="old">old</text></view>
    <view id="after"></view>
  `,
})
class Mounter {
  readonly #env = inject(EnvironmentInjector);
  readonly #appRef = inject(ApplicationRef);
  host: ElementRef | null = null;

  mount(): ComponentRef<Child> {
    const ref = createComponent(Child, {
      environmentInjector: this.#env,
      hostElement: this.host!.nativeElement,
    });
    this.#appRef.attachView(ref.hostView);
    return ref;
  }
}

const ids = (element: Element): string[] =>
  [...element.children].map((child) => child.id);

describe('createComponent() with a hostElement', () => {
  it('renders the component into the element it is given', async () => {
    const { container, componentRef } = await render(Mounter);

    const ref = componentRef.instance.mount();
    await waitForUpdate();

    const host = container.querySelector('#host')!;
    expect(screen.getByText('child').parentElement).toBe(host);
    expect(ref.location.nativeElement).toBe(
      componentRef.instance.host!.nativeElement,
    );
    // The root component renders into the page, which holds its elements
    // and nothing else.
    expect(ids(container)).toEqual(['before', 'host', 'after']);
  });

  // As on the web, where DomRenderer's selectRootElement() empties it.
  it('replaces what the element held', async () => {
    const { container, componentRef } = await render(Mounter);

    componentRef.instance.mount();
    await waitForUpdate();

    expect(screen.queryByText('old')).toBeNull();
    expect(ids(container.querySelector('#host')!)).toEqual(['child']);
  });

  // As on the web: the destroyed view is detached from the application, and
  // Angular takes a root view's nodes off the screen, its host among them.
  it('takes the component and its element away when destroyed', async () => {
    const { container, componentRef } = await render(Mounter);
    const ref = componentRef.instance.mount();
    await waitForUpdate();

    ref.destroy();
    await waitForUpdate();

    expect(screen.queryByText('child')).toBeNull();
    expect(ids(container)).toEqual(['before', 'after']);
  });
});
