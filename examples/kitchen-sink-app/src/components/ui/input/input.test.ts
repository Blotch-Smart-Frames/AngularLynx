import { Component, type Provider, signal } from '@angular/core';
import {
  FormField,
  form,
  maxLength,
  readonly,
  required,
} from '@angular/forms/signals';
import { LynxTheme } from '@blotch/angular-lynx';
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
} from '@blotch/dolan/testing/lynx-main-thread';
import { ICON_DARK_COLORS, ICON_LIGHT_COLORS } from '../icon/icon-theme';
import { UiInput } from './input';

@Component({
  imports: [UiInput],
  template: `
    <ui-input
      [(value)]="email"
      [label]="label()"
      placeholder="you@example.com"
      type="email"
      [helperText]="helperText()"
      [error]="error()"
      [disabled]="disabled()"
      class="w-full"
      (changed)="changes.push($event)"
      (focused)="events.push('focused')"
      (blurred)="events.push('blurred')"
      (touch)="events.push('touch')"
    />
  `,
})
class InputHost {
  readonly email = signal('');
  readonly label = signal('');
  readonly helperText = signal('');
  readonly error = signal('');
  readonly disabled = signal(false);
  readonly changes: string[] = [];
  readonly events: string[] = [];
}

const renderInput = async (providers: Provider[] = []) => {
  const result = await render(InputHost, { providers });
  return {
    ...result,
    host: result.componentRef.instance as InputHost,
    field: () => result.container.querySelector('input')!,
    // The field's column: its host.
    column: () => result.container.querySelector('.flex-col')!,
    wrapper: () => result.container.querySelector('.bg-muted')!,
    // The layer that draws the focus ring around the field.
    ring: () => result.container.querySelector('.absolute') as HTMLElement,
  };
};

/** `__ElementAnimate`'s first argument for starting an animation. */
const START = 0;
/** `__ElementAnimate`'s first argument for canceling an animation. */
const CANCEL = 3;

describe('UiInput', () => {
  // Watched per test: the testing library resets the main thread after each.
  let animate: MockInstance<LynxMainThread['__ElementAnimate']>;
  beforeEach(() => {
    animate = vi.spyOn(lynxMainThread(), '__ElementAnimate');
  });
  afterEach(() => animate.mockRestore());

  it('renders a native input with its placeholder and type, and no label', async () => {
    const { field, column, queryByText } = await renderInput();
    expect(field().getAttribute('placeholder')).toBe('you@example.com');
    expect(field().getAttribute('type')).toBe('email');
    expect(column().classList).toContain('w-full');
    expect(queryByText('you@example.com')).toBeNull();
  });

  // Angular gives a component's host every static attribute written on it
  // (issue #181): the class styled the column twice, and the placeholder made
  // a second match for getByPlaceholderText.
  it('puts its class and placeholder on one element each', async () => {
    const { container, field, getAllByPlaceholderText } = await renderInput();
    expect(container.querySelectorAll('.w-full')).toHaveLength(1);
    expect(getAllByPlaceholderText('you@example.com')).toEqual([field()]);
  });

  it('shows its label', async () => {
    const { host, getByText } = await renderInput();
    host.label.set('Email');
    await waitForUpdate();
    // A phone's body size, in medium weight, as ui-label's is.
    expect(getByText('Email').classList).toContain('text-base');
    expect(getByText('Email').classList).toContain('font-medium');
  });

  it("draws the placeholder in the theme's muted foreground, on every platform", async () => {
    // jsdom drops a style it doesn't know, such as -x-placeholder-color:
    // watch what reaches Lynx's inline style API instead.
    const addInlineStyle = vi.spyOn(lynxMainThread(), '__AddInlineStyle');
    const { field } = await renderInput();
    // Neither can read a CSS variable, so the color is the token's value.
    // The web preview reads the attribute, and iOS only the style.
    expect(field().getAttribute('placeholder-color')).toBe(
      ICON_LIGHT_COLORS['muted-foreground'],
    );
    expect(addInlineStyle).toHaveBeenCalledWith(
      field(),
      '-x-placeholder-color',
      ICON_LIGHT_COLORS['muted-foreground'],
    );
    addInlineStyle.mockRestore();
  });

  it("draws the placeholder in the dark theme's muted foreground in a dark app", async () => {
    const { field } = await renderInput([
      { provide: LynxTheme, useValue: { appearance: () => 'dark' } },
    ]);
    expect(field().getAttribute('placeholder-color')).toBe(
      ICON_DARK_COLORS['muted-foreground'],
    );
  });

  // Issue #180: the label sat beside the field, so screen readers read the
  // placeholder, or nothing once the field held text.
  it('names the native field after its label, for screen readers', async () => {
    const { host, field, getByRole, getByText } = await renderInput();
    // A screen reader reaches the field with or without a label.
    expect(field().getAttribute('accessibility-element')).toBe('true');
    expect(field().hasAttribute('accessibility-label')).toBe(false);

    host.label.set('Email');
    await waitForUpdate();
    expect(getByRole('textbox', { name: 'Email' })).toBe(field());
    // The label the field reads isn't a second stop of its own.
    expect(
      getByText('Email').getAttribute('accessibility-elements-hidden'),
    ).toBe('true');
  });

  it('takes its name from accessibility-label when shown without a label', async () => {
    @Component({
      imports: [UiInput],
      template: `
        <ui-input
          [label]="label()"
          accessibility-label="Street"
          placeholder="Add a street"
        />
      `,
    })
    class UnlabeledHost {
      readonly label = signal('');
    }

    const {
      componentRef,
      container,
      getAllByAccessibilityLabel,
      getByText,
      queryByText,
    } = await render(UnlabeledHost);
    const field = container.querySelector('input')!;
    // Only the native field is named: the host drops its copy.
    expect(getAllByAccessibilityLabel('Street')).toEqual([field]);
    expect(queryByText('Street')).toBeNull();

    // A label wins, and is shown.
    (componentRef.instance as UnlabeledHost).label.set('Address');
    await waitForUpdate();
    expect(field.getAttribute('accessibility-label')).toBe('Address');
    expect(getByText('Address')).toBeTruthy();
  });

  it('gives its field no autocomplete when none is set', async () => {
    const setAttribute = vi.spyOn(lynxMainThread(), '__SetAttribute');
    const { field } = await renderInput();
    expect(field().hasAttribute('autocomplete')).toBe(false);
    expect(setAttribute).not.toHaveBeenCalledWith(
      field(),
      'autocomplete',
      expect.anything(),
    );
    setAttribute.mockRestore();
  });

  // #1536 gave <input> autocomplete, for the phone's password manager, but
  // a <ui-input> had no way to pass it on.
  it("tells the phone's password manager what its field holds", async () => {
    @Component({
      imports: [UiInput],
      template: `
        <ui-input label="Email" autocomplete="username" />
        <ui-input
          label="Password"
          type="password"
          [autocomplete]="password()"
        />
      `,
    })
    class SignInHost {
      readonly password = signal<string | undefined>('current-password');
    }

    const { componentRef, container, getByAccessibilityLabel, getByRole } =
      await render(SignInHost);
    const host = componentRef.instance as SignInHost;
    const username = getByRole('textbox', { name: 'Email' });
    // A password field has no ARIA role.
    const password = getByAccessibilityLabel('Password');
    expect(username.getAttribute('autocomplete')).toBe('username');
    expect(password.getAttribute('autocomplete')).toBe('current-password');
    // Only the native fields carry it: the hosts drop their copy.
    expect(container.querySelectorAll('[autocomplete]')).toHaveLength(2);

    host.password.set('new-password');
    await waitForUpdate();
    expect(password.getAttribute('autocomplete')).toBe('new-password');

    host.password.set(undefined);
    await waitForUpdate();
    expect(password.hasAttribute('autocomplete')).toBe(false);
  });

  it('gives its field no autocapitalize when none is set', async () => {
    const setAttribute = vi.spyOn(lynxMainThread(), '__SetAttribute');
    const { field } = await renderInput();
    expect(field().hasAttribute('autocapitalize')).toBe(false);
    expect(setAttribute).not.toHaveBeenCalledWith(
      field(),
      'autocapitalize',
      expect.anything(),
    );
    setAttribute.mockRestore();
  });

  // #1550 gave <input> autocapitalize, so a username or a shown password
  // can open its keyboard in lowercase; a <ui-input> passes it on.
  it("chooses how its field's keyboard capitalizes", async () => {
    @Component({
      imports: [UiInput],
      template: `
        <ui-input label="Username" autocapitalize="none" />
        <ui-input label="Name" [autocapitalize]="name()" />
      `,
    })
    class CapsHost {
      readonly name = signal<string | undefined>('words');
    }

    const { componentRef, container, getByRole } = await render(CapsHost);
    const host = componentRef.instance as CapsHost;
    const username = getByRole('textbox', { name: 'Username' });
    const name = getByRole('textbox', { name: 'Name' });
    expect(username.getAttribute('autocapitalize')).toBe('none');
    expect(name.getAttribute('autocapitalize')).toBe('words');
    // Only the native fields carry it: the hosts drop their copy.
    expect(container.querySelectorAll('[autocapitalize]')).toHaveLength(2);

    host.name.set('characters');
    await waitForUpdate();
    expect(name.getAttribute('autocapitalize')).toBe('characters');

    host.name.set(undefined);
    await waitForUpdate();
    expect(name.hasAttribute('autocapitalize')).toBe(false);
  });

  it('updates `value` and emits `changed` as the user types', async () => {
    const { host, field } = await renderInput();
    // Lynx puts the typed text in the event's detail, not on its target.
    fireEvent.input(field(), { detail: { value: 'jane@' } });
    fireEvent.input(field(), { detail: { value: 'jane@example.com' } });
    expect(host.email()).toBe('jane@example.com');
    expect(host.changes).toEqual(['jane@', 'jane@example.com']);
  });

  it("dims and ignores typing while it's disabled", async () => {
    const { host, field, wrapper } = await renderInput();
    host.disabled.set(true);
    await waitForUpdate();
    expect(wrapper().classList).toContain('opacity-50');

    fireEvent.input(field(), { detail: { value: 'blocked' } });
    expect(host.email()).toBe('');
    expect(host.changes).toEqual([]);
  });

  it('disables the native input only while disabled', async () => {
    // Lynx treats any `disabled` value, even false, as disabled, so the
    // attribute has to go rather than be set to false.
    const setAttribute = vi.spyOn(lynxMainThread(), '__SetAttribute');
    const { host, field } = await renderInput();
    expect(setAttribute).not.toHaveBeenCalledWith(
      field(),
      'disabled',
      expect.anything(),
    );

    host.disabled.set(true);
    await waitForUpdate();
    expect(setAttribute).toHaveBeenLastCalledWith(field(), 'disabled', 'true');
    setAttribute.mockRestore();
  });

  it('shows a focus ring while focused, and emits `focused`, `blurred` and `touch`', async () => {
    const { host, field, ring } = await renderInput();
    expect(ring().style.getPropertyValue('opacity')).toBe('0');

    fireEvent.focus(field());
    await waitForUpdate();
    expect(ring().style.getPropertyValue('opacity')).toBe('1');
    expect(ring().style.getPropertyValue('box-shadow')).toContain(
      'var(--ring)',
    );

    fireEvent.blur(field());
    await waitForUpdate();
    expect(ring().style.getPropertyValue('opacity')).toBe('0');
    expect(host.events).toEqual(['focused', 'blurred', 'touch']);
  });

  it('shows its helper text', async () => {
    const { host, getByText } = await renderInput();
    host.helperText.set("We'll never share it.");
    await waitForUpdate();
    expect(getByText("We'll never share it.").classList).toContain(
      'text-muted-foreground',
    );
    expect(getByText("We'll never share it.").classList).toContain('text-sm');
  });

  it('shows an error in place of the helper text, with a destructive ring', async () => {
    const { host, ring, getByText, queryByText } = await renderInput();
    host.helperText.set("We'll never share it.");
    host.error.set('Enter a valid email');
    await waitForUpdate();
    expect(getByText('Enter a valid email').classList).toContain(
      'text-destructive',
    );
    expect(queryByText("We'll never share it.")).toBeNull();
    // An invalid field keeps its ring even when it isn't focused: one thin
    // ring, as the message under the field says what's wrong.
    expect(ring().style.getPropertyValue('opacity')).toBe('1');
    expect(ring().style.getPropertyValue('box-shadow')).toBe(
      '0 0 0 1.5px var(--destructive)',
    );
  });

  it('shakes when an error appears, but not when it only changes', async () => {
    const { host, column } = await renderInput();
    const shakes = () =>
      animate.mock.calls.filter(([, [action]]) => action === START);
    expect(shakes()).toEqual([]);

    host.error.set('Required');
    await waitForUpdate();
    expect(animate).toHaveBeenCalledWith(column(), [
      START,
      expect.any(String),
      expect.arrayContaining([{ transform: 'translateX(-4px)' }]),
      expect.anything(),
    ]);
    expect(shakes()).toHaveLength(1);

    host.error.set('Enter a valid email');
    await waitForUpdate();
    expect(shakes()).toHaveLength(1);

    // Once fixed, the next error shakes again, replacing the last shake.
    host.error.set('');
    await waitForUpdate();
    host.error.set('Required');
    await waitForUpdate();
    expect(shakes()).toHaveLength(2);
    expect(animate).toHaveBeenCalledWith(column(), [
      CANCEL,
      expect.any(String),
    ]);
  });

  // Issue #180: without `touch`, a field's error could only show once
  // submit() marked every field touched.
  it('marks a Signal Forms field touched when it loses focus', async () => {
    @Component({
      imports: [FormField, UiInput],
      template: `<ui-input label="Email" [formField]="signIn.email" />`,
    })
    class SignalHost {
      readonly model = signal({ email: '' });
      readonly signIn = form(this.model);
    }
    const { componentRef, getByRole } = await render(SignalHost);
    const host = componentRef.instance as SignalHost;
    const email = getByRole('textbox', { name: 'Email' });

    fireEvent.focus(email);
    fireEvent.input(email, { detail: { value: 'jane@example.com' } });
    expect(host.model().email).toBe('jane@example.com');
    expect(host.signIn.email().touched()).toBe(false);

    fireEvent.blur(email);
    expect(host.signIn.email().touched()).toBe(true);
  });

  // Issue #339: a field the form already held a value for rendered empty.
  it("shows a Signal Forms field's value from its first render", async () => {
    @Component({
      imports: [FormField, UiInput],
      template: `<ui-input label="Name" [formField]="settings.name" />`,
    })
    class SettingsHost {
      readonly model = signal({ name: 'Clock' });
      readonly settings = form(this.model);
    }
    const { getByRole } = await render(SettingsHost);
    const name = getByRole('textbox', { name: 'Name' }) as HTMLInputElement;

    expect(name.value).toBe('Clock');
  });

  it('makes the wrapper a stacking context so the field scrolls with it', async () => {
    // On Lynx a z-indexed element inside a scroll-view only follows the scroll
    // when an ancestor inside the scroll content is a stacking context. Without
    // z-0 on the wrapper, the native field (and its placeholder) stays fixed on
    // screen while the page scrolls.
    const { wrapper } = await renderInput();
    expect(wrapper().classList).toContain('z-0');
  });

  it('is 48px tall, a touch target on Android and iOS alike', async () => {
    const { wrapper } = await renderInput();
    expect(wrapper().classList).toContain('h-12');
  });

  it("has the fields' shared shape, and body-size text", async () => {
    // ui-select, ui-multi-select and ui-date-picker draw the same box, so a
    // form's controls line up.
    const { wrapper, field, ring } = await renderInput();
    for (const name of ['rounded-lg', 'bg-muted', 'px-4']) {
      expect(wrapper().classList).toContain(name);
    }
    // The ring follows the field's corners.
    expect(ring().classList).toContain('rounded-lg');
    expect(field().classList).toContain('text-base');
  });
});

describe('UiInput in a form', () => {
  @Component({
    imports: [FormField, UiInput],
    template: `
      <ui-input label="Name" [formField]="profile.name" />
      <ui-input label="Email" [formField]="profile.second" />
    `,
  })
  class SignalHost {
    readonly locked = signal(false);
    readonly model = signal({ name: '', second: '' });
    readonly profile = form(this.model, (p) => {
      required(p.name);
      maxLength(p.name, 20);
      readonly(p.second, () => this.locked());
    });
  }

  it("focuses its field for the form's focusBoundControl()", async () => {
    const { componentRef, getByRole } = await render(SignalHost);
    const host = componentRef.instance as SignalHost;

    host.profile.second().focusBoundControl();
    expect(document.activeElement).toBe(
      getByRole('textbox', { name: 'Email' }),
    );

    // The form's first field, which takes comparing where they are.
    host.profile().focusBoundControl();
    expect(document.activeElement).toBe(getByRole('textbox', { name: 'Name' }));
  });

  it("sets the form's maxLength() as its field's maxlength", async () => {
    const { getByRole } = await render(SignalHost);

    expect(
      getByRole('textbox', { name: 'Name' }).getAttribute('maxlength'),
    ).toBe('20');
    expect(
      getByRole('textbox', { name: 'Email' }).hasAttribute('maxlength'),
    ).toBe(false);
  });

  it("makes its field read-only as the form's readonly() says", async () => {
    const { componentRef, getByRole } = await render(SignalHost);
    const host = componentRef.instance as SignalHost;
    const field = getByRole('textbox', { name: 'Email' });
    expect(field.hasAttribute('readonly')).toBe(false);

    host.locked.set(true);
    await waitForUpdate();
    expect(field.getAttribute('readonly')).toBe('true');

    host.locked.set(false);
    await waitForUpdate();
    expect(field.hasAttribute('readonly')).toBe(false);
  });
});
