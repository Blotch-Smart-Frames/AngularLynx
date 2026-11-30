/**
 * Lynx's `<input>` and `<textarea>` under each of Angular's forms APIs, as an
 * app renders them: the value, touched on blur, focus from the form, number
 * fields and the constraints a form declares. The UI components' own specs
 * cover theirs, under `ng test`: these compile just in time, where Angular
 * doesn't register a component's `value` model as one (see
 * render-inputs.test.ts).
 */

import { Component, signal } from '@angular/core';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  FormField,
  disabled,
  form,
  max,
  maxLength,
  min,
  readonly,
  required,
} from '@angular/forms/signals';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitForUpdate } from './index.js';

/**
 * A field the test renders, by its placeholder.
 */
const field = (placeholder: string): HTMLInputElement =>
  screen.getByPlaceholderText(placeholder) as HTMLInputElement;

/**
 * Types `value` into a field, as a keyboard does.
 */
const type = async (placeholder: string, value: string): Promise<void> => {
  fireEvent.input(field(placeholder), { detail: { value } });
  await waitForUpdate();
};

describe('Signal Forms', () => {
  @Component({
    selector: 'profile-form',
    imports: [LYNX_ELEMENTS, FormField],
    template: `
      <view>
        <input placeholder="Name" [formField]="profile.name" />
        <input type="number" placeholder="Age" [formField]="profile.age" />
        <input type="digit" placeholder="Code" [formField]="profile.code" />
        <textarea placeholder="Bio" [formField]="profile.bio"></textarea>
      </view>
    `,
  })
  class ProfileForm {
    readonly model = signal({
      name: '',
      age: null as number | null,
      code: '',
      bio: '',
    });
    readonly locked = signal(false);
    readonly profile = form(this.model, (p) => {
      required(p.name);
      maxLength(p.name, 12);
      min(p.age, 18);
      max(p.age, 120);
      maxLength(p.bio, 280);
      readonly(p.bio, () => this.locked());
      disabled(p.code, () => this.locked());
    });
  }

  it('gives the text to the form, and the form shows its value', async () => {
    const { componentRef } = await render(ProfileForm);
    const { model } = componentRef.instance;

    await type('Name', 'Ada');
    expect(model().name).toBe('Ada');

    model.update((m) => ({ ...m, bio: 'Leeds' }));
    await waitForUpdate();
    expect(field('Bio').value).toBe('Leeds');
  });

  it('marks a field touched when it loses focus', async () => {
    const { componentRef } = await render(ProfileForm);
    const { profile } = componentRef.instance;

    expect(profile.name().touched()).toBe(false);
    fireEvent.blur(field('Name'));
    await waitForUpdate();

    expect(profile.name().touched()).toBe(true);
  });

  it("focuses a field from the form: the field's own, and the form's first", async () => {
    const { componentRef } = await render(ProfileForm);
    const { profile } = componentRef.instance;

    profile.bio().focusBoundControl();
    expect(document.activeElement).toBe(field('Bio'));

    // The form's first bound field, which takes comparing where they are.
    profile().focusBoundControl();
    expect(document.activeElement).toBe(field('Name'));
  });

  it('gives a number field numbers, and null while empty', async () => {
    const { componentRef } = await render(ProfileForm);
    const { model, profile } = componentRef.instance;

    await type('Age', '42');
    expect(model().age).toBe(42);
    expect(profile.age().valid()).toBe(true);

    await type('Age', '12');
    expect(
      profile
        .age()
        .errors()
        .map((e) => e.kind),
    ).toEqual(['min']);

    await type('Age', '');
    expect(model().age).toBeNull();
  });

  it('keeps a number field bound to a string giving strings', async () => {
    const { componentRef } = await render(ProfileForm);

    await type('Code', '0042');

    expect(componentRef.instance.model().code).toBe('0042');
  });

  it("puts a parse error on a number field whose text isn't a number", async () => {
    const { componentRef } = await render(ProfileForm);
    const { model, profile } = componentRef.instance;
    await type('Age', '30');

    await type('Age', '3o');

    expect(model().age).toBe(30);
    expect(
      profile
        .age()
        .errors()
        .map((e) => e.kind),
    ).toEqual(['parse']);

    await type('Age', '31');
    expect(model().age).toBe(31);
    expect(profile.age().errors()).toEqual([]);
  });

  it("shows a number from the form in the field's text", async () => {
    const { componentRef } = await render(ProfileForm);

    componentRef.instance.model.update((m) => ({ ...m, age: 64 }));
    await waitForUpdate();

    expect(field('Age').value).toBe('64');
  });

  it("sets the form's maxLength as the field's maxlength", async () => {
    await render(ProfileForm);

    expect(field('Name').getAttribute('maxlength')).toBe('12');
    expect(field('Bio').getAttribute('maxlength')).toBe('280');
    expect(field('Age').hasAttribute('maxlength')).toBe(false);
  });

  it('makes a field read-only and disabled as the form says', async () => {
    const { componentRef } = await render(ProfileForm);
    // Neither attribute, not even `disabled="false"`, which the web
    // preview's field would read as disabled.
    expect(field('Bio').hasAttribute('readonly')).toBe(false);
    expect(field('Code').hasAttribute('disabled')).toBe(false);

    componentRef.instance.locked.set(true);
    await waitForUpdate();

    expect(field('Bio').getAttribute('readonly')).toBe('true');
    expect(field('Code').hasAttribute('disabled')).toBe(true);

    componentRef.instance.locked.set(false);
    await waitForUpdate();

    expect(field('Bio').hasAttribute('readonly')).toBe(false);
    expect(field('Code').hasAttribute('disabled')).toBe(false);
  });
});

describe('reactive forms', () => {
  @Component({
    selector: 'order-form',
    imports: [LYNX_ELEMENTS, ReactiveFormsModule],
    template: `
      <input placeholder="Note" [formControl]="note" [maxLength]="20" />
      <input type="number" placeholder="Quantity" [formControl]="quantity" />
      <input type="number" placeholder="Legacy" [formControl]="legacy" />
    `,
  })
  class OrderForm {
    readonly note = new FormControl('', { nonNullable: true });
    readonly quantity = new FormControl<number | null>(null);
    readonly legacy = new FormControl('', { nonNullable: true });
  }

  it('gives the text and marks the control touched on blur', async () => {
    const { componentRef } = await render(OrderForm);
    const { note } = componentRef.instance;

    await type('Note', 'Leave at the door');
    fireEvent.blur(field('Note'));
    await waitForUpdate();

    expect(note.value).toBe('Leave at the door');
    expect(note.touched).toBe(true);
  });

  it('takes a [maxLength] binding as the field does on the web', async () => {
    await render(OrderForm);

    expect(field('Note').getAttribute('maxlength')).toBe('20');
  });

  it('gives a number control numbers, with a parse error for other text', async () => {
    const { componentRef } = await render(OrderForm);
    const { quantity } = componentRef.instance;

    await type('Quantity', '3');
    expect(quantity.value).toBe(3);

    await type('Quantity', 'three');
    expect(quantity.value).toBe(3);
    expect(quantity.errors).toEqual({ parse: { text: 'three' } });

    await type('Quantity', '');
    expect(quantity.value).toBeNull();
    expect(quantity.errors).toBeNull();
  });

  it('keeps a control that started as a string a string', async () => {
    const { componentRef } = await render(OrderForm);

    await type('Legacy', '5');

    expect(componentRef.instance.legacy.value).toBe('5');
  });
});

describe('template-driven forms', () => {
  @Component({
    selector: 'tip-form',
    imports: [LYNX_ELEMENTS, FormsModule],
    template: `
      <input
        type="number"
        placeholder="Tip"
        [(ngModel)]="tip"
        #tipModel="ngModel"
      />
      <text class="touched">{{ tipModel.touched }}</text>
    `,
  })
  class TipForm {
    readonly tip = signal<number | null>(null);
  }

  it('gives a number field numbers, and touches it on blur', async () => {
    const { componentRef, container } = await render(TipForm);
    await waitForUpdate();

    await type('Tip', '15');
    fireEvent.blur(field('Tip'));
    await waitForUpdate();

    expect(componentRef.instance.tip()).toBe(15);
    expect(container.querySelector('.touched')?.textContent).toBe('true');
  });
});
