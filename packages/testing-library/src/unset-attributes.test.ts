/**
 * An attribute bound to `undefined` or `null` that the element never had, as
 * an optional input passed on to a Lynx element is when the app leaves it
 * out. Lynx gets nothing for it, as a browser does nothing to take away an
 * attribute that isn't there. Lynx hands a removal to the native setter as a
 * null, and Android's `confirm-type` reads that as `done`: Enter in the
 * `<textarea>` closed the keyboard instead of adding a line.
 */

import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitForUpdate } from './index.js';

type Optional = string | null | undefined;

const value = signal<Optional>(undefined);
const shown = signal(true);

/** The attribute writes native got: [name, value]. */
let writes: [string, unknown][] = [];

/**
 * The values native got for `name`, in order, on any element.
 */
const sent = (name: string): unknown[] =>
  writes
    .filter(([attribute]) => attribute === name)
    .map(([, sentTo]) => sentTo);

beforeEach(() => {
  value.set(undefined);
  shown.set(true);
  writes = [];
  // The thread's own globals, which render() copies onto globalThis: a spy on
  // globalThis would be written over.
  const { mainThread } = (globalThis as any).lynxTestingEnv;
  const native = mainThread.globalThis.__SetAttribute;
  vi.spyOn(mainThread.globalThis, '__SetAttribute').mockImplementation(
    (...args: unknown[]) => {
      writes.push([args[1] as string, args[2]]);
      native(...args);
    },
  );
  // The test components' own tags are no Lynx elements: each falls back to a
  // view, with a warning.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

@Component({
  selector: 'test-message-field',
  imports: [LYNX_ELEMENTS],
  template: `<textarea [confirm-type]="$any(value())"></textarea>`,
})
class MessageField {
  readonly value = value;
}

@Component({
  selector: 'test-host-binding',
  host: { '[attr.accessibility-hint]': 'value()' },
  template: '',
})
class HostBinding {
  readonly value = value;
}

@Component({
  selector: 'test-host-binding-page',
  imports: [HostBinding],
  template: `<test-host-binding />`,
})
class HostBindingPage {}

@Component({
  selector: 'test-static-then-bound',
  imports: [LYNX_ELEMENTS],
  template: `<input type="email" [type]="$any(value())" />`,
})
class StaticThenBound {
  readonly value = value;
}

@Component({
  selector: 'test-toggled-slot',
  imports: [LYNX_ELEMENTS],
  template: `
    <view>
      @if (shown()) {
        <ng-content />
      }
    </view>
  `,
})
class ToggledSlot {
  readonly shown = shown;
}

@Component({
  selector: 'test-projected-field',
  imports: [LYNX_ELEMENTS, ToggledSlot],
  template: `
    <test-toggled-slot>
      <textarea [confirm-type]="$any(value())"></textarea>
    </test-toggled-slot>
  `,
})
class ProjectedField {
  readonly value = value;
}

@Component({
  selector: 'test-defaults',
  imports: [LYNX_ELEMENTS],
  template: `<list [enable-async-list]="$any(value())"></list>`,
})
class Defaults {
  readonly value = value;
}

describe('an attribute bound to undefined or null', () => {
  it.each([undefined, null])(
    'sends a <textarea> no confirm-type while it has only been %s',
    async (unset) => {
      value.set(unset);
      await render(MessageField);
      value.set(unset === null ? undefined : null);
      await waitForUpdate();

      expect(sent('confirm-type')).toEqual([]);
    },
  );

  it('is taken away each time it was set', async () => {
    await render(MessageField);

    for (const next of ['send', undefined, null, 'go', undefined]) {
      value.set(next);
      await waitForUpdate();
    }

    expect(sent('confirm-type')).toEqual(['send', null, 'go', null]);
  });

  it('is left out of a host binding', async () => {
    await render(HostBindingPage);
    expect(sent('accessibility-hint')).toEqual([]);

    value.set('Opens the menu');
    await waitForUpdate();
    value.set(null);
    await waitForUpdate();
    expect(sent('accessibility-hint')).toEqual(['Opens the menu', null]);
  });

  it('takes away the static attribute of the same name', async () => {
    await render(StaticThenBound);

    expect(sent('type')).toEqual(['email', null]);
  });

  it('sends nothing to the element a removed one comes back as', async () => {
    value.set('send');
    await render(ProjectedField);
    shown.set(false);
    await waitForUpdate();
    writes = [];

    // Cleared in the change detection that puts the field back, and after.
    value.set(undefined);
    shown.set(true);
    await waitForUpdate();
    value.set(null);
    await waitForUpdate();

    expect(sent('confirm-type').filter((v) => v === null)).toEqual([]);
  });

  it('leaves a <list> the enable-async-list it needs to draw its items', async () => {
    await render(Defaults);

    expect(sent('enable-async-list')).toEqual([true]);
  });
});
