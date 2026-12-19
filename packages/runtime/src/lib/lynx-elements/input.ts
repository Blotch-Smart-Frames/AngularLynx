import {
  Directive,
  ElementRef,
  inject,
  type SimpleChanges,
} from '@angular/core';
import type { BaseLynxElement } from '../lynx-element/types';
import { booleanInput, LynxElementBase } from './base';

/**
 * The switches of a field that are on while the attribute is there: the web
 * preview's `<x-input>` and `<x-textarea>` read `disabled="false"` as
 * disabled, as the DOM does.
 */
const FIELD_SWITCHES = ['disabled', 'readonly'] as const;

/**
 * The field switches as inputs that also take a static attribute, as
 * Angular's own boolean inputs do with `booleanAttribute`: `<input readonly>`
 * or `<input disabled="false">` would otherwise fail a strict template, the
 * string not being a boolean. A bare one is true and `"false"` is false, so
 * ngOnChanges takes `disabled="false"` away (see applyFieldChanges), where
 * the renderer had set the string; a bound boolean or `undefined` reaches it
 * as it did before. They aren't in base.ts's OWN_TRANSFORMS, as the field's
 * directive reads them itself, and an HTML `<button disabled>` (a `<text>`)
 * keeps the string a `[disabled]` selector matches, as on the web (see
 * attribute-selectors.ts). Written out rather
 * than mapped from FIELD_SWITCHES: Angular's compiler reads a directive's
 * `inputs` without running the code.
 */
const FIELD_SWITCH_INPUTS = [
  { name: 'readonly', transform: booleanInput },
  { name: 'disabled', transform: booleanInput },
] as const;

/**
 * The keyboard's true/false settings both fields take, written bare for
 * true or spelled out (`ios-auto-correct="false"`), as `android-incognito`
 * is. base.ts's OWN_TRANSFORMS has them for both fields, so the renderer
 * sets a static one as its boolean.
 */
const KEYBOARD_SWITCH_INPUTS = [
  { name: 'show-soft-input-on-focus', transform: booleanInput },
  { name: 'ios-auto-correct', transform: booleanInput },
  { name: 'ios-spell-check', transform: booleanInput },
  { name: 'android-fullscreen-mode', transform: booleanInput },
] as const;

/**
 * The `maxlength` of a field with no limit: the largest `int`, the limit
 * XElement's Android field starts with. iOS's starts with a larger one, and
 * takes this as its `int` prop.
 */
const NO_LENGTH_LIMIT = 2_147_483_647;

/**
 * Whether a `maxlength` means no limit: none bound, or a negative one.
 */
const isNoLengthLimit = (value: unknown): boolean =>
  value == null || Number(value) < 0;

/**
 * Applies a field's `maxlength` when it means no limit, and takes it out of
 * `changes`.
 *
 * Taking the attribute away resets the native prop, which neither platform
 * reads as no limit: iOS's field sets its limit to the reset's 0 and then
 * refuses every character, typed or set as its value, and Android's keeps the
 * limit it had. A field bound to a limit it doesn't have, as `[maxlength]`
 * bound to an optional input is, showed nothing at all on iOS. So a field
 * that never had a limit sends nothing, keeping the platform's own, and one
 * whose limit is taken away gets {@link NO_LENGTH_LIMIT}. A negative limit is
 * no limit too: Android's field refuses everything under one.
 */
const applyNoLengthLimit = (
  field: BaseLynxElement,
  changes: SimpleChanges,
): void => {
  const maxlength = changes['maxlength'];
  if (!maxlength || !isNoLengthLimit(maxlength.currentValue)) return;
  delete changes['maxlength'];
  if (maxlength.firstChange) return;
  field.setAttribute('maxlength', NO_LENGTH_LIMIT);
};

/**
 * The `autocomplete` tokens the shells' `<input>` reads, as the web spells
 * them: what the field holds, for the phone's password manager and its
 * keyboard. `on` leaves it to the platform to guess, and `off` keeps
 * autofill away (Android only: iOS has no setting for that).
 */
export type LynxAutocomplete =
  | 'on'
  | 'off'
  | 'username'
  | 'email'
  | 'current-password'
  | 'new-password'
  | 'one-time-code';

/**
 * Every {@link LynxAutocomplete} token, for the development warning. The
 * shells keep their own copies of the list (`InputUI.kt`, `InputUI.swift`).
 */
const AUTOCOMPLETE_TOKENS: ReadonlySet<string> = new Set<LynxAutocomplete>([
  'on',
  'off',
  'username',
  'email',
  'current-password',
  'new-password',
  'one-time-code',
]);

/**
 * Angular's flag for a development build. The build plugin defines it as
 * `false` in a production build, which drops the warning below; elsewhere,
 * as in unit tests, it's undefined, which counts as development, as it does
 * for Angular.
 */
declare const ngDevMode: unknown;

/**
 * The field name in an `autocomplete` token list, as the web reads it: the
 * last token, whatever its case, before a trailing `webauthn`. The tokens
 * before it (a `section-*`, `shipping` or `billing`, `home` or `work`) have
 * nothing to set on iOS and Android, so they're skipped, as the shells skip
 * them.
 */
const autocompleteFieldName = (value: string): string => {
  // HTML splits token lists on ASCII whitespace only, which `\s` isn't.
  const tokens = value
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean);
  if (tokens.at(-1) === 'webauthn') tokens.pop();
  return tokens.at(-1) ?? '';
};

/**
 * Warns, in development, about an `autocomplete` field name the app builds
 * don't read: the shells ignore it, so the field would quietly get no hint.
 * It's still set, for the web preview's browser, which may know it.
 */
const warnUnknownAutocomplete = (changes: SimpleChanges): void => {
  if (typeof ngDevMode !== 'undefined' && !ngDevMode) return;
  const token: unknown = changes['autocomplete']?.currentValue;
  if (
    typeof token !== 'string' ||
    AUTOCOMPLETE_TOKENS.has(autocompleteFieldName(token))
  ) {
    return;
  }
  console.warn(
    `<input autocomplete="${token}">: the app builds read only ${[
      ...AUTOCOMPLETE_TOKENS,
    ].join(', ')}, so the field gets no autofill hint on iOS and Android.`,
  );
};

/**
 * The `autocapitalize` values the shells' `<input>` and `<textarea>` read, as
 * the web spells them: how the keyboard capitalizes. `none` and `off` give no capitals,
 * `sentences` and `on` capitalize each sentence's first letter, `words`
 * each word's, and `characters` every letter.
 */
export type LynxAutocapitalize =
  | 'none'
  | 'off'
  | 'sentences'
  | 'on'
  | 'words'
  | 'characters';

/**
 * Every {@link LynxAutocapitalize} value, for the development warning. The
 * shells keep their own copies of the list (`InputUI.kt`, `InputUI.swift`),
 * which their `<textarea>` shares.
 */
const AUTOCAPITALIZE_VALUES: ReadonlySet<string> = new Set<LynxAutocapitalize>([
  'none',
  'off',
  'sentences',
  'on',
  'words',
  'characters',
]);

/**
 * Warns, in development, about an `autocapitalize` value the app builds
 * don't read: the shells leave the field to the platform's capitalization,
 * so it would quietly not do what was asked. The web matches the keywords
 * ASCII case-insensitively, untrimmed, as the shells do; an empty value is
 * the platform's capitalization on the web too, so it isn't warned about.
 */
const warnUnknownAutocapitalize = (
  tag: 'input' | 'textarea',
  changes: SimpleChanges,
): void => {
  if (typeof ngDevMode !== 'undefined' && !ngDevMode) return;
  const value: unknown = changes['autocapitalize']?.currentValue;
  if (
    typeof value !== 'string' ||
    value === '' ||
    AUTOCAPITALIZE_VALUES.has(value.toLowerCase())
  ) {
    return;
  }
  console.warn(
    `<${tag} autocapitalize="${value}">: the app builds read only ${[
      ...AUTOCAPITALIZE_VALUES,
    ].join(
      ', ',
    )}, so the field keeps the platform's capitalization on iOS and Android.`,
  );
};

/**
 * Applies the changes of a field's inputs that aren't plain attributes, and
 * returns the rest for LynxElementBase to set. `value` is the field's text,
 * set as a property. `disabled` or `readonly` turned off takes the attribute
 * away rather than setting it to `false`: Signal Forms hands both to every
 * bound field as it's created (its CVA path sets them on each directive input
 * of that name), so a field that's neither would have been disabled and
 * read-only in the web preview. A `maxlength` of no limit isn't taken away
 * either (see applyNoLengthLimit).
 */
const applyFieldChanges = (
  field: BaseLynxElement,
  changes: SimpleChanges,
): SimpleChanges => {
  const { value, ...rest } = changes;
  if (value) field.setProperty('value', value.currentValue);
  for (const name of FIELD_SWITCHES) {
    if (rest[name]?.currentValue === false) {
      field.removeAttribute(name);
      delete rest[name];
    }
  }
  applyNoLengthLimit(field, rest);
  return rest;
};

/**
 * Single-line text input field.
 */
@Directive({
  selector: 'input',
  inputs: [
    'type',
    'placeholder',
    'value',
    'maxlength',
    ...FIELD_SWITCH_INPUTS,
    'confirm-type',
    'input-filter',
    ...KEYBOARD_SWITCH_INPUTS,
    { name: 'android-incognito', transform: booleanInput },
    'autocomplete',
    'autocapitalize',
    'default-value',
  ],
})
export class LynxInput extends LynxElementBase {
  // Injected separately from LynxElementBase.#el because ES private fields
  // are scoped to the declaring class — the subclass cannot access the parent's
  // #el directly. Both fields resolve to the same LynxElement instance at runtime.
  readonly #el: BaseLynxElement = inject(ElementRef).nativeElement;

  override ngOnChanges(changes: SimpleChanges): void {
    // A field's text isn't an attribute in Lynx: XElement's LynxUIBaseInput
    // registers no prop for "value" on Android or iOS, so __SetAttribute
    // would do nothing. Set as the DOM property, it reaches the field
    // whether native has made its UI yet or not (see LynxElement's
    // setProperty).
    warnUnknownAutocomplete(changes);
    warnUnknownAutocapitalize('input', changes);
    const rest = applyFieldChanges(this.#el, changes);
    if (Object.keys(rest).length) super.ngOnChanges(rest);
  }

  /**
   * What the field holds, for the phone's password manager and keyboard,
   * with the web's `autocomplete` tokens:
   *
   * - `username` and `current-password` on a sign-in screen: the saved
   *   sign-in is offered, and filling one fills both. Give an email address
   *   used to sign in `username` too (with `type="email"` for its keyboard),
   *   as on the web.
   * - `new-password` on a sign-up or change-password screen: a strong
   *   password is offered, and saved with the username.
   * - `one-time-code`: a code from a text message (or, on iOS, an email) is
   *   offered above the keyboard.
   * - `email`: an email address that isn't a sign-in, such as a contact's.
   * - `off`: no autofill (Android only: iOS has no such setting).
   *
   * Android sets the view's autofill hints (`setAutofillHints`) and
   * `importantForAutofill`; iOS sets the text field's `textContentType`.
   * App builds only (`ng build --platform`): it comes from the shells'
   * `<input>` (`InputUI`), so Lynx Explorer and apps that embed Lynx
   * themselves ignore it. The web preview passes it to its `<input>`.
   *
   * Any other string compiles, as Angular's DOM schema lets it, such as
   * `given-name` or `tel` for the web preview: the field gets
   * no hint on iOS and Android, and a warning in development. `string & {}`
   * keeps the tokens above in an editor's completion.
   */
  declare autocomplete?: LynxAutocomplete | (string & {});
  /**
   * How the keyboard capitalizes what's typed, with the web's values:
   *
   * - `none` or `off`: no capitals, for a username, a code, or a password a
   *   Show button turns into text.
   * - `sentences` or `on`: the first letter of each sentence.
   * - `words`: the first letter of each word, for a name.
   * - `characters`: every letter, for a license plate or a booking code.
   *
   * An `email` or `password` field stays in lowercase whatever it says, as
   * Safari keeps one. With none, an empty one or a value the app builds
   * don't read, the platform chooses: iOS capitalizes sentences (in an app
   * build, not in an `email` or `password` field), and Android doesn't
   * capitalize.
   *
   * iOS sets the text field's `autocapitalizationType`, and Android adds a
   * `TYPE_TEXT_FLAG_CAP_*` flag to a text field's input type (not a
   * `number`, `digit` or `tel` one). App builds only (`ng build
   * --platform`): it comes from the shells' `<input>` (`InputUI`), so Lynx
   * Explorer and apps that embed Lynx themselves ignore it. The web
   * preview's `<x-input>` doesn't hand it to its `<input>` yet.
   *
   * Any other string compiles, as Angular's DOM schema lets it, and warns
   * in development. `string & {}` keeps the values above in an editor's
   * completion.
   */
  declare autocapitalize?: LynxAutocapitalize | (string & {});
  /**
   * Keyboard type shown when this input gains focus.
   */
  declare type?: 'text' | 'number' | 'digit' | 'password' | 'tel' | 'email';
  /**
   * Greyed-out hint text shown when the field is empty.
   */
  declare placeholder?: string;
  /**
   * The text the field shows, from its first render, as the DOM's `value`
   * property. Changing it doesn't move the caret when the field has the
   * text already, such as a model bound back to it.
   */
  declare value?: string;
  /**
   * The most characters the field takes: the keyboard stops there. `null`,
   * `undefined` or a negative number for no limit.
   */
  declare maxlength?: number | null;
  /**
   * Whether the field is read-only.
   */
  declare readonly?: boolean;
  /**
   * Whether the field and keyboard are disabled.
   */
  declare disabled?: boolean;
  /**
   * Label for the soft-keyboard confirm button. @default 'done'
   */
  declare 'confirm-type'?: 'search' | 'send' | 'go' | 'done' | 'next';
  /**
   * Input character whitelist — a regular expression pattern string.
   */
  declare 'input-filter'?: string;
  /**
   * Whether tapping the field shows the soft keyboard. @default true
   */
  declare 'show-soft-input-on-focus'?: boolean;
  /**
   * Enable auto-correction on iOS.
   */
  declare 'ios-auto-correct'?: boolean;
  /**
   * Enable spell-checking on iOS.
   */
  declare 'ios-spell-check'?: boolean;
  /**
   * Enter full-screen editing mode on Android.
   */
  declare 'android-fullscreen-mode'?: boolean;
  /**
   * Ask Android's keyboard not to learn what's typed
   * (`IME_FLAG_NO_PERSONALIZED_LEARNING`), for a password shown as text or
   * an address. iOS's counterparts are `ios-auto-correct` and
   * `ios-spell-check`.
   *
   * Android app builds only (`ng build --platform android`): it comes from
   * the shell's `InputUI.kt`, so Lynx Explorer and apps that embed Lynx
   * themselves ignore it. Write it bare, `<input android-incognito />`, or
   * bind it.
   */
  declare 'android-incognito'?: boolean;
  /**
   * Initial content. Applied on first render only and doesn't fire `bindinput`.
   * Prefer `value` (or a form control) when the text must stay in sync.
   */
  declare 'default-value'?: string;
}

/**
 * Multi-line text input field.
 */
@Directive({
  selector: 'textarea',
  inputs: [
    'type',
    'placeholder',
    'value',
    'maxlength',
    'maxlines',
    'line-spacing',
    ...FIELD_SWITCH_INPUTS,
    'confirm-type',
    'input-filter',
    // The scrolling elements take these too, with the same transform (see
    // base.ts's OWN_TRANSFORMS, #1385).
    { name: 'bounces', transform: booleanInput },
    { name: 'enable-scroll-bar', transform: booleanInput },
    ...KEYBOARD_SWITCH_INPUTS,
    'autocapitalize',
    'default-value',
  ],
})
export class LynxTextarea extends LynxElementBase {
  // Same reason as LynxInput.#el — ES private field scoping requires a
  // separate injection even though both resolve to the same element instance.
  readonly #el: BaseLynxElement = inject(ElementRef).nativeElement;

  override ngOnChanges(changes: SimpleChanges): void {
    // As LynxInput: LynxTextarea shares LynxUIBaseInput as its native base
    // class on both Android and iOS.
    warnUnknownAutocapitalize('textarea', changes);
    const rest = applyFieldChanges(this.#el, changes);
    if (Object.keys(rest).length) super.ngOnChanges(rest);
  }

  declare type?: 'text' | 'number' | 'digit' | 'tel' | 'email';
  /**
   * How the keyboard capitalizes what's typed, with the web's values, as
   * `<input>`'s `autocapitalize` does: `none` or `off`, `sentences` or `on`,
   * `words`, `characters`.
   *
   * An `email` field stays in lowercase whatever it says. With none, an empty
   * one or a value the app builds don't read, the platform chooses: iOS
   * capitalizes sentences, and Android doesn't capitalize. So a message or a
   * note that should start with a capital on Android asks for `sentences`.
   *
   * iOS sets the text view's `autocapitalizationType`, and Android adds a
   * `TYPE_TEXT_FLAG_CAP_*` flag to a text field's input type (not a
   * `number`, `digit` or `tel` one). App builds only (`ng build
   * --platform`): it comes from the shells' `<textarea>` (`TextAreaUI`), so
   * Lynx Explorer and apps that embed Lynx themselves ignore it. The web
   * preview's `<x-textarea>` doesn't hand it to its `<textarea>` yet.
   *
   * Any other string compiles, as Angular's DOM schema lets it, and warns
   * in development. `string & {}` keeps the values above in an editor's
   * completion.
   */
  declare autocapitalize?: LynxAutocapitalize | (string & {});
  declare placeholder?: string;
  declare value?: string;
  /**
   * The most characters the field takes. `null`, `undefined` or a negative
   * number for no limit.
   */
  declare maxlength?: number | null;
  /**
   * Maximum number of visible lines.
   */
  declare maxlines?: number;
  /**
   * Extra spacing between lines in px.
   */
  declare 'line-spacing'?: number;
  declare readonly?: boolean;
  declare disabled?: boolean;
  /**
   * Label for the soft-keyboard confirm button, which then fires
   * `bindconfirm`. With none set, Enter adds a new line.
   */
  declare 'confirm-type'?: 'search' | 'send' | 'go' | 'done' | 'next';
  declare 'input-filter'?: string;
  declare 'show-soft-input-on-focus'?: boolean;
  declare bounces?: boolean;
  declare 'enable-scroll-bar'?: boolean;
  declare 'ios-auto-correct'?: boolean;
  declare 'ios-spell-check'?: boolean;
  declare 'android-fullscreen-mode'?: boolean;
  /**
   * Initial content. Applied on first render only and doesn't fire `bindinput`.
   * Prefer `value` (or a form control) when the text must stay in sync.
   */
  declare 'default-value'?: string;
}
