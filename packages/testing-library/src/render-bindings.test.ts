/**
 * render()'s and renderDirective()'s `bindings`: Angular's outputBinding(),
 * twoWayBinding() and inputBinding(), as TestBed.createComponent(),
 * TestBed.createDirective() and createComponent() take them.
 *
 * These specs compile just in time under plain Vitest, where Angular doesn't
 * register input(), model() or output() as inputs and outputs, so the
 * components here declare theirs in `inputs` and `outputs` metadata, with
 * EventEmitters (see render-inputs.test.ts). Under `ng test`, which compiles
 * ahead of time, the same bindings reach output() and model().
 */

import {
  Component,
  Directive,
  ErrorHandler,
  EventEmitter,
  type OnInit,
  inputBinding,
  outputBinding,
  signal,
  twoWayBinding,
} from '@angular/core';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, renderDirective, waitForUpdate } from './index.js';

/**
 * Says it's ready in ngOnInit, during the first change detection, and picks
 * its label when tapped.
 */
@Component({
  selector: 'test-picker',
  inputs: ['label'],
  outputs: ['ready', 'picked'],
  template: `<view (bindtap)="picked.emit(label)"
    ><text>{{ label }}</text></view
  >`,
})
class Picker implements OnInit {
  label = 'none';
  readonly ready = new EventEmitter<string>();
  readonly picked = new EventEmitter<string>();

  ngOnInit(): void {
    this.ready.emit(this.label);
  }
}

/**
 * A value bound two ways, as a `model()` is: `value` and `valueChange`.
 */
@Component({
  selector: 'test-counter',
  inputs: ['value'],
  outputs: ['valueChange'],
  template: `<view (bindtap)="increment()"
    ><text>Count {{ value }}</text></view
  >`,
})
class Counter {
  value = 0;
  readonly valueChange = new EventEmitter<number>();

  increment(): void {
    this.value += 1;
    this.valueChange.emit(this.value);
  }
}

@Directive({
  selector: '[appPress]',
  outputs: ['pressed'],
  host: { '(bindtap)': 'pressed.emit(count = count + 1)' },
})
class Press {
  count = 0;
  readonly pressed = new EventEmitter<number>();
}

describe('render() with bindings', () => {
  it('hears an output the component emits in its first change detection, which subscribing after render() misses', async () => {
    const ready: string[] = [];
    const { componentRef } = await render(Picker, {
      inputs: { label: 'Tea' },
      bindings: [outputBinding<string>('ready', (label) => ready.push(label))],
    });

    expect(ready).toEqual(['Tea']);
    // The same output, subscribed after render() resolves, hears nothing.
    const late: string[] = [];
    componentRef.instance.ready.subscribe((label) => late.push(label));
    expect(late).toEqual([]);
  });

  it('hears an output the component emits later', async () => {
    const picked: string[] = [];
    const { getByText } = await render(Picker, {
      inputs: { label: 'Coffee' },
      bindings: [
        outputBinding<string>('picked', (label) => picked.push(label)),
      ],
    });

    fireEvent.tap(getByText('Coffee').parentElement!);
    expect(picked).toEqual(['Coffee']);
  });

  it('binds a value two ways to a signal', async () => {
    const count = signal(2);
    const { getByText } = await render(Counter, {
      bindings: [twoWayBinding('value', count)],
    });
    expect(getByText('Count 2')).toBeTruthy();

    // The component's change reaches the signal...
    fireEvent.tap(getByText('Count 2').parentElement!);
    expect(count()).toBe(3);
    await waitForUpdate();
    expect(getByText('Count 3')).toBeTruthy();

    // ...and the signal's reaches the component.
    count.set(10);
    await waitForUpdate();
    expect(getByText('Count 10')).toBeTruthy();
  });

  it('takes an inputBinding() next to inputs', async () => {
    const label = signal('Juice');
    const { getByText } = await render(Picker, {
      bindings: [inputBinding('label', label)],
    });
    expect(getByText('Juice')).toBeTruthy();

    label.set('Water');
    await waitForUpdate();
    expect(getByText('Water')).toBeTruthy();
  });

  it('keeps componentRef.setInput() with only output bindings, as Angular does', async () => {
    const { componentRef, getByText } = await render(Picker, {
      bindings: [outputBinding('picked', () => {})],
    });

    componentRef.setInput('label', 'Milk');
    await waitForUpdate();
    expect(getByText('Milk')).toBeTruthy();
  });

  it("fails with Angular's error for an output the component doesn't have", async () => {
    await expect(
      render(Picker, { bindings: [outputBinding('chosen', () => {})] }),
    ).rejects.toThrowError(
      'Picker does not have an output with a public name of "chosen".',
    );
  });

  it("hands an input binding's missing input to the ErrorHandler, as it can't check its name", async () => {
    const errors: unknown[] = [];
    await render(Picker, {
      providers: [
        {
          provide: ErrorHandler,
          useValue: { handleError: (error: unknown) => errors.push(error) },
        },
      ],
      bindings: [inputBinding('title', () => 'Tea')],
    });

    expect(String(errors[0])).toContain(
      'Picker does not have an input with a public name of "title".',
    );
  });

  it("lets rerender() give another component its own bindings, without the last one's", async () => {
    const ready: string[] = [];
    const counted = signal(5);
    const { rerender } = await render(Picker, {
      bindings: [outputBinding<string>('ready', (label) => ready.push(label))],
    });

    const { getByText } = await rerender(Counter, {
      bindings: [twoWayBinding('value', counted)],
    });
    expect(getByText('Count 5')).toBeTruthy();
    expect(ready).toEqual(['none']);
  });
});

describe('renderDirective() with bindings', () => {
  it("hears the directive's output", async () => {
    const pressed: number[] = [];
    const { container } = await renderDirective(Press, {
      tagName: 'view',
      bindings: [
        outputBinding<number>('pressed', (count) => pressed.push(count)),
      ],
    });

    fireEvent.tap(container.firstElementChild!);
    fireEvent.tap(container.firstElementChild!);
    expect(pressed).toEqual([1, 2]);
  });
});
