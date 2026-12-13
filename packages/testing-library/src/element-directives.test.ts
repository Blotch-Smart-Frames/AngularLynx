/**
 * The element directives in LYNX_ELEMENTS (`<view>`, `<text>`, `<image>`…)
 * give the template checker each element's attributes. Under the Lynx
 * renderer, the ones that only do that match no element (#444): Angular
 * hands their bindings to the renderer, which sets them as the directives
 * did, without making a directive for every element of a screen.
 */

import { Component, Directive, inject, signal, type Type } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxImage,
  LynxInput,
  LynxText,
  LynxView,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { render, waitForUpdate } from './index.js';

const ELEMENT_DIRECTIVES: readonly Type<unknown>[] = [
  LynxView,
  LynxText,
  LynxImage,
  LynxInput,
];

/** Each probe made, in the order Angular made them. */
const probes: Probe[] = [];

/**
 * Finds the element directives Angular made for the element it's on, as a
 * directive of an app's own would inject one.
 */
@Directive({ selector: '[probe]' })
class Probe {
  readonly found = ELEMENT_DIRECTIVES.filter((type) =>
    inject(type, { optional: true, self: true }),
  );

  constructor() {
    probes.push(this);
  }
}

@Component({
  selector: 'profile-card',
  imports: [LYNX_ELEMENTS, Probe],
  template: `
    <view
      probe
      class="card"
      flatten="false"
      ignore-focus
      pan-intercept-scope="5"
    >
      <text probe class="name" [accessibility-label]="label()">Ada</text>
      <image probe class="avatar" mode="aspectFill" [src]="avatar()" />
      <input probe class="field" value="Lovelace" />
    </view>
  `,
})
class ProfileCard {
  readonly label = signal<string | undefined>('Ada Lovelace');
  readonly avatar = signal('https://example.com/a.png');
}

/** Each Announce made. */
const announcers: Announce[] = [];

/**
 * A directive of an app's own that takes the element's
 * `accessibility-label` as its input.
 */
@Directive({ selector: '[announce]', inputs: ['accessibility-label'] })
class Announce {
  declare 'accessibility-label'?: string;

  constructor() {
    announcers.push(this);
  }
}

@Component({
  selector: 'announced-card',
  imports: [LYNX_ELEMENTS, Announce],
  template: `<view
    announce
    class="card"
    [accessibility-label]="label()"
  ></view>`,
})
class AnnouncedCard {
  readonly label = signal('New message');
}

/**
 * Fields with their true/false attributes written as a static attribute, as
 * HTML writes them, beside a `<button>` (a `<text>`) that has `disabled` too.
 */
@Component({
  selector: 'field-switches',
  imports: [LYNX_ELEMENTS],
  template: `
    <input class="locked" readonly disabled ios-auto-correct="false" />
    <input class="open" readonly="false" disabled="false" />
    <textarea class="note" bounces="false" show-soft-input-on-focus></textarea>
    <input class="bound" [disabled]="off" [ios-spell-check]="off" />
    <button class="send" disabled="false">Send</button>
  `,
})
class FieldSwitches {
  readonly off = false;
}

/**
 * Other elements' true/false attributes written as a static attribute (#1385),
 * on elements whose directives only declare them, and so match no element.
 */
@Component({
  selector: 'element-switches',
  imports: [LYNX_ELEMENTS],
  template: `
    <scroll-view class="scroller" bounces enable-scroll="false"></scroll-view>
    <list class="list" sticky scroll-bar-enable="false"></list>
    <video class="clip" muted loop="false"></video>
    <text class="label" text-selection include-font-padding="false">Hi</text>
    <scroll-view class="bound" [bounces]="off"></scroll-view>
  `,
})
class ElementSwitches {
  readonly off = false;
}

describe('element directives under the Lynx renderer', () => {
  it('makes no directive for an element whose directive only declares its attributes', async () => {
    probes.length = 0;
    await render(ProfileCard);

    expect(probes.map((probe) => probe.found)).toEqual([
      [],
      [],
      [],
      // A field's directive shows its value as its text, so it's still made.
      [LynxInput],
    ]);
  });

  it('sets static attributes as the directives read them', async () => {
    const { container } = await render(ProfileCard);
    const view = container.querySelector('.card')!;

    expect(view.getAttribute('flatten')).toBe('false');
    // A bare attribute is true, as the directive's input reads it.
    expect(view.getAttribute('ignore-focus')).toBe('true');
    expect(view.getAttribute('pan-intercept-scope')).toBe('5');
    expect(container.querySelector('.avatar')!.getAttribute('mode')).toBe(
      'aspectFill',
    );
  });

  // Issue #1383: a field's true/false attributes read as Angular's boolean
  // inputs read them, and a bound one as it always was.
  it("sets a field's true/false attributes written bare or as false", async () => {
    const { container } = await render(FieldSwitches);
    const locked = container.querySelector('.locked')!;
    const open = container.querySelector('.open')!;
    const note = container.querySelector('.note')!;
    const bound = container.querySelector('.bound')!;

    expect(locked.getAttribute('readonly')).toBe('true');
    expect(locked.getAttribute('disabled')).toBe('true');
    expect(locked.getAttribute('ios-auto-correct')).toBe('false');
    // A field that's neither has neither attribute, as a bound false gives.
    expect(open.hasAttribute('readonly')).toBe(false);
    expect(open.hasAttribute('disabled')).toBe(false);
    expect(note.getAttribute('bounces')).toBe('false');
    expect(note.getAttribute('show-soft-input-on-focus')).toBe('true');
    expect(bound.hasAttribute('disabled')).toBe(false);
    expect(bound.getAttribute('ios-spell-check')).toBe('false');
    // Not a field: its `disabled` stays as written, as on the web.
    expect(container.querySelector('.send')!.getAttribute('disabled')).toBe(
      'false',
    );
  });

  // Issue #1385: the renderer reads another element's true/false attributes
  // as its directive's input does, a bare one as true where Lynx was handed
  // `""`, which iOS and Android read as false.
  it("sets other elements' true/false attributes written bare or as false", async () => {
    const { container } = await render(ElementSwitches);
    const attribute = (selector: string, name: string): string | null =>
      container.querySelector(selector)!.getAttribute(name);

    expect(attribute('.scroller', 'bounces')).toBe('true');
    expect(attribute('.scroller', 'enable-scroll')).toBe('false');
    expect(attribute('.list', 'sticky')).toBe('true');
    expect(attribute('.list', 'scroll-bar-enable')).toBe('false');
    expect(attribute('.clip', 'muted')).toBe('true');
    expect(attribute('.clip', 'loop')).toBe('false');
    expect(attribute('.label', 'text-selection')).toBe('true');
    expect(attribute('.label', 'include-font-padding')).toBe('false');
    expect(attribute('.bound', 'bounces')).toBe('false');
  });

  it('sets bound attributes, follows them, and removes one bound to undefined', async () => {
    const { container, componentRef } = await render(ProfileCard);
    const text = container.querySelector('.name')!;
    const image = container.querySelector('.avatar')!;

    expect(text.getAttribute('accessibility-label')).toBe('Ada Lovelace');
    expect(image.getAttribute('src')).toBe('https://example.com/a.png');

    componentRef.instance.label.set('Countess');
    componentRef.instance.avatar.set('https://example.com/b.png');
    await waitForUpdate();
    expect(text.getAttribute('accessibility-label')).toBe('Countess');
    expect(image.getAttribute('src')).toBe('https://example.com/b.png');

    componentRef.instance.label.set(undefined);
    await waitForUpdate();
    expect(text.hasAttribute('accessibility-label')).toBe(false);
  });

  // Angular gives a binding to the directives that declare it as an input,
  // and to the element only when none does (setPropertyAndInputs), as on the
  // web: `<div announce [id]="x">` doesn't set the div's id either. LynxView
  // no longer declares it alongside, so the element doesn't get it.
  it("gives a binding an app's own directive declares as an input to that directive alone", async () => {
    announcers.length = 0;
    const { container } = await render(AnnouncedCard);

    expect(announcers[0]['accessibility-label']).toBe('New message');
    expect(
      container.querySelector('.card')!.hasAttribute('accessibility-label'),
    ).toBe(false);
  });
});
