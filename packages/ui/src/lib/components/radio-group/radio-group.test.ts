import { Component, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { FormField, form, required } from '@angular/forms/signals';
import {
  fireEvent,
  render,
  waitForUpdate,
} from '@blotch/angular-lynx-testing-library';
import {
  type MockInstance,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  type LynxMainThread,
  lynxMainThread,
} from '../../../test-utils/lynx-main-thread';
import { UiRadioGroup, UiRadioGroupItem } from './radio-group';

@Component({
  imports: [UiRadioGroup, UiRadioGroupItem],
  template: `
    <ui-radio-group
      [(value)]="value"
      [disabled]="disabled()"
      class="mt-2"
      (changed)="changes.push($event)"
    >
      <ui-radio-group-item value="a" class="pl-1">Apple</ui-radio-group-item>
      <ui-radio-group-item value="b">Banana</ui-radio-group-item>
    </ui-radio-group>
  `,
})
class RadioGroupHost {
  readonly value = signal('a');
  readonly disabled = signal(false);
  readonly changes: string[] = [];
}

const renderGroup = async () => {
  const result = await render(RadioGroupHost);
  /**
   * An item's row, which takes the tap: its label's parent.
   */
  const item = (label: string) => result.getByText(label).parentElement!;
  /**
   * An item's ring, the row's first child.
   */
  const ring = (label: string) => item(label).firstElementChild!;
  /**
   * An item's dot, inside its ring.
   */
  const dot = (label: string) => ring(label).firstElementChild!;
  return {
    ...result,
    host: result.componentRef.instance as RadioGroupHost,
    item,
    ring,
    dot,
  };
};

/** `__ElementAnimate`'s first argument for starting an animation. */
const START = 0;
/** `__ElementAnimate`'s first argument for canceling one. */
const CANCEL = 3;

describe('UiRadioGroup', () => {
  // Watched per test: the testing library resets the main thread after each.
  let animate: MockInstance<LynxMainThread['__ElementAnimate']>;
  beforeEach(() => {
    animate = vi.spyOn(lynxMainThread(), '__ElementAnimate');
  });
  afterEach(() => animate.mockRestore());

  it('renders each item with its label and class', async () => {
    const { container, item, getByText } = await renderGroup();
    const group = container.querySelector('.flex-col')!;
    expect(group.classList).toContain('mt-2');
    // The items are 44px rows already, so they sit close, as a list's do.
    expect(group.classList).toContain('gap-1');
    expect(item('Apple').classList).toContain('pl-1');
    expect(item('Banana').classList).toContain('min-h-11');
    expect(getByText('Banana').classList).toContain('text-base');
  });

  it('gives each row a full touch target, wider than it looks', async () => {
    // The row is 44px tall: Lynx's hit-slop takes touches 2px around it, to
    // Android's 48dp.
    const { item } = await renderGroup();
    expect(item('Apple').getAttribute('hit-slop')).toBe('2px');
    expect(item('Banana').getAttribute('hit-slop')).toBe('2px');
  });

  it('rings the selected item in the primary, and the others in the muted foreground', async () => {
    const { host, ring } = await renderGroup();
    // In px, as ui-checkbox's box is, and the same size beside it.
    for (const name of ['h-[22px]', 'w-[22px]', 'border-[1.5px]']) {
      expect(ring('Apple').classList).toContain(name);
    }
    expect(ring('Apple').classList).toContain('border-primary');
    // The primary's weight is kept for the selected one.
    expect(ring('Banana').classList).toContain('border-muted-foreground');
    expect(ring('Banana').classList).not.toContain('border-primary');

    host.value.set('b');
    await waitForUpdate();
    expect(ring('Banana').classList).toContain('border-primary');
    expect(ring('Apple').classList).toContain('border-muted-foreground');
  });

  // A class on a component lands on its host too (issue #181): the group and
  // each item are their hosts, so each class applies once.
  it('puts each class on one element', async () => {
    const { container, item } = await renderGroup();
    expect(container.querySelectorAll('.mt-2')).toHaveLength(1);
    expect([...container.querySelectorAll('.pl-1')]).toEqual([item('Apple')]);
  });

  it('shows the dot of the selected item only', async () => {
    const { dot } = await renderGroup();
    expect(dot('Apple').getAttribute('style')).toContain('opacity: 1');
    expect(dot('Banana').getAttribute('style')).toContain('opacity: 0');
  });

  it('selects the tapped item, updating the value and emitting `changed`', async () => {
    const { host, item, dot } = await renderGroup();
    fireEvent.tap(item('Banana'));
    await waitForUpdate();
    expect(host.value()).toBe('b');
    expect(host.changes).toEqual(['b']);
    expect(dot('Banana').getAttribute('style')).toContain('opacity: 1');
    expect(dot('Apple').getAttribute('style')).toContain('opacity: 0');
  });

  it("doesn't animate the dot on mount, then pops it in and out as the selection changes", async () => {
    const { host, dot } = await renderGroup();
    // A pre-selected item shows its dot without animating it in.
    expect(animate).not.toHaveBeenCalled();

    host.value.set('b');
    await waitForUpdate();
    // The new selection's dot pops in from a smaller scale...
    expect(animate).toHaveBeenCalledWith(dot('Banana'), [
      START,
      expect.any(String),
      [
        { transform: 'scale(0.6)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1 },
      ],
      expect.objectContaining({ fill: 'forwards' }),
    ]);
    // ...and the old one pops out.
    expect(animate).toHaveBeenCalledWith(dot('Apple'), [
      START,
      expect.any(String),
      [
        { transform: 'scale(1)', opacity: 1 },
        { transform: 'scale(0.8)', opacity: 0 },
      ],
      expect.objectContaining({ fill: 'forwards' }),
    ]);

    // Selecting it again cuts its pop-out short.
    host.value.set('a');
    await waitForUpdate();
    expect(animate).toHaveBeenCalledWith(dot('Apple'), [
      CANCEL,
      expect.any(String),
    ]);
  });

  it('ignores taps while disabled, and dims its items', async () => {
    const { host, item } = await renderGroup();
    host.disabled.set(true);
    await waitForUpdate();
    expect(item('Apple').classList).toContain('opacity-50');

    fireEvent.tap(item('Banana'));
    await waitForUpdate();
    expect(host.value()).toBe('a');
    expect(host.changes).toEqual([]);
  });

  it("can't be selected through its own select() while disabled", async () => {
    // An item checks the group first, but select() is public: a caller that
    // goes straight to the group gets the same rule.
    const { componentRef } = await render(UiRadioGroup);
    componentRef.setInput('disabled', true);
    await waitForUpdate();
    const group = componentRef.instance as UiRadioGroup;
    const changed = vi.fn();
    group.changed.subscribe(changed);

    group.select('b');
    expect(group.value()).toBe('');
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('UiRadioGroup in a form', () => {
  it('gives Signal Forms the chosen value, and is touched once an item is chosen', async () => {
    @Component({
      imports: [FormField, UiRadioGroup, UiRadioGroupItem],
      template: `
        <ui-radio-group [formField]="order.size">
          <ui-radio-group-item value="s">Small</ui-radio-group-item>
          <ui-radio-group-item value="l">Large</ui-radio-group-item>
        </ui-radio-group>
      `,
    })
    class SignalHost {
      readonly model = signal({ size: '' });
      readonly order = form(this.model, (o) => required(o.size));
    }
    const { componentRef, getByText } = await render(SignalHost);
    const host = componentRef.instance as SignalHost;
    expect(host.order.size().touched()).toBe(false);

    fireEvent.tap(getByText('Large').parentElement!);
    await waitForUpdate();

    expect(host.model().size).toBe('l');
    expect(host.order.size().touched()).toBe(true);
    expect(host.order.size().valid()).toBe(true);
  });

  it('marks a reactive form control touched once an item is chosen', async () => {
    @Component({
      imports: [ReactiveFormsModule, UiRadioGroup, UiRadioGroupItem],
      template: `
        <ui-radio-group [formControl]="size">
          <ui-radio-group-item value="s">Small</ui-radio-group-item>
        </ui-radio-group>
      `,
    })
    class ReactiveHost {
      readonly size = new FormControl('', { nonNullable: true });
    }
    const { componentRef, getByText } = await render(ReactiveHost);
    const host = componentRef.instance as ReactiveHost;

    fireEvent.tap(getByText('Small').parentElement!);
    await waitForUpdate();

    expect(host.size.value).toBe('s');
    expect(host.size.touched).toBe(true);
  });
});
