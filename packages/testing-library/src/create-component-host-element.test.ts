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
  Renderer2,
  ViewEncapsulation,
  createComponent,
  forwardRef,
  inject,
  signal,
  ɵɵdefineComponent,
  ɵɵelementEnd,
  ɵɵelementStart,
  ɵɵtextInterpolate,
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
 * Mounts Child into the element its template marks with `testMountHost`
 * (its `#host`), as a portal or a library that attaches a component to an
 * element it already has does.
 */
abstract class MountsChild {
  readonly #env = inject(EnvironmentInjector);
  readonly #appRef = inject(ApplicationRef);
  host: ElementRef | null = null;

  mount(hostElement: unknown = this.host!.nativeElement): ComponentRef<Child> {
    const ref = createComponent(Child, {
      environmentInjector: this.#env,
      hostElement: hostElement as Element,
    });
    this.#appRef.attachView(ref.hostView);
    return ref;
  }
}

/**
 * Hands its element to the component that mounts into it. A `viewChild()`
 * query would need the metadata ahead-of-time compilation adds, and these
 * specs compile just in time (see render()'s `componentRef`).
 */
@Directive({ selector: '[testMountHost]' })
class MountHost {
  constructor() {
    inject(MountsChild).host = inject(ElementRef);
  }
}

/**
 * Gives its element a static block, as the build plugin does to a subtree
 * with nothing in it for Angular (`<view class="slot"><text>static</text>
 * </view>`): the block's elements are native's alone, with no LynxElement.
 * These specs compile just in time, which the plugin's pass doesn't run on.
 */
@Directive({ selector: '[testStaticBlock]' })
class StaticBlock {
  constructor() {
    inject(Renderer2).setAttribute(
      inject(ElementRef).nativeElement,
      'ng-lynx-static',
      [['view', 'inner', '', [], [['text', '', '', [], ['static']]]]] as never,
    );
  }
}

/**
 * Mounts into a `<view>` between two others. It provides itself as
 * MountsChild through forwardRef, as StaticMounter does: the decorator runs
 * before the class it provides is declared.
 */
@Component({
  selector: 'test-host-element-mounter',
  imports: [LYNX_ELEMENTS, MountHost],
  providers: [{ provide: MountsChild, useExisting: forwardRef(() => Mounter) }],
  template: `
    <view id="before"></view>
    <view id="host" testMountHost><text id="old">old</text></view>
    <view id="after"></view>
  `,
})
class Mounter extends MountsChild {}

@Component({
  selector: 'test-host-element-static-mounter',
  imports: [LYNX_ELEMENTS, MountHost, StaticBlock],
  providers: [
    { provide: MountsChild, useExisting: forwardRef(() => StaticMounter) },
  ],
  template: `
    <view id="host" testMountHost testStaticBlock></view>
    <view id="label" aria-labelledby="host"></view>
  `,
})
class StaticMounter extends MountsChild {}

/**
 * `<text class="lone">{{ label() }}</text>`, as the build plugin compiles it
 * (its lone-texts.ts): no text node, and the interpolation writes the
 * `<text>` itself, which draws it as its own `text` attribute (see
 * LynxElement.setLoneText). Written out, as the runtime's inline-text specs
 * write theirs: these specs compile just in time, which the plugin never sees.
 */
class LoneTextMounter extends MountsChild {
  readonly label = signal('old');
}
Object.assign(LoneTextMounter, {
  ɵfac: () => new LoneTextMounter(),
  ɵcmp: ɵɵdefineComponent({
    type: LoneTextMounter,
    selectors: [['test-host-element-lone-text-mounter']],
    decls: 1,
    vars: 1,
    consts: [[1, 'lone']],
    template: (rf: number, ctx: LoneTextMounter) => {
      if (rf & 1) {
        ɵɵelementStart(0, 'text', 0);
        ɵɵelementEnd();
      }
      if (rf & 2) ɵɵtextInterpolate(ctx.label());
    },
    encapsulation: ViewEncapsulation.None,
  }),
});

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

  // A placeholder with static content, which the build plugin makes a
  // static block, as `querySelector()` finds it.
  it("replaces a static block's elements", async () => {
    const { container, componentRef } = await render(StaticMounter);
    expect(screen.getByText('static')).toBeTruthy();

    componentRef.instance.mount();
    await waitForUpdate();

    expect(screen.queryByText('static')).toBeNull();
    expect(ids(container.querySelector('#host')!)).toEqual(['child']);
    // What an element it labels reads is the component's text alone.
    expect(
      container.querySelector('#label')!.getAttribute('accessibility-label'),
    ).toBe('child');
  });

  it('replaces what an element in a static block held', async () => {
    const { container, componentRef } = await render(StaticMounter);
    const host = componentRef.instance.host!.nativeElement as {
      querySelector(selector: string): unknown;
    };

    componentRef.instance.mount(host.querySelector('.inner'));
    await waitForUpdate();

    expect(screen.queryByText('static')).toBeNull();
    const inner = container.querySelector('.inner')!;
    expect(ids(inner)).toEqual(['child']);
  });

  it('replaces the text a <text> draws as its own attribute', async () => {
    const { container, componentRef } = await render(LoneTextMounter);
    expect(screen.getByText('old')).toBeTruthy();
    const page = componentRef.location.nativeElement as {
      querySelector(selector: string): unknown;
    };

    componentRef.instance.mount(page.querySelector('.lone'));
    await waitForUpdate();
    expect(screen.queryByText('old')).toBeNull();
    expect(container.querySelector('.lone #child')).not.toBeNull();

    // Its binding still writes the text, as Angular's goes on writing the
    // text node the web took out of the element: nothing shows it.
    componentRef.instance.label.set('new');
    await waitForUpdate();
    expect(screen.queryByText('new')).toBeNull();
  });
});
