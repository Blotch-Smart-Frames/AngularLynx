/**
 * The ARIA attributes a LynxElement turns into Lynx's accessibility
 * attributes on iOS and Android, so `aria-label`, `role="button"` and the
 * rest, which a web developer writes and Angular Aria and the CDK set, reach
 * VoiceOver and TalkBack. Lynx reads none of them itself
 * (`LynxUI.m`'s and `LynxBaseUI.java`'s props in Lynx 4.1).
 *
 * | ARIA                       | Lynx                                          |
 * | -------------------------- | --------------------------------------------- |
 * | `aria-label`               | `accessibility-label`                         |
 * | `aria-labelledby`          | `accessibility-label`: the text of the        |
 * |                            | elements it names (see LynxElement's          |
 * |                            | commitPendingLabels)                          |
 * | `aria-hidden="true"`       | `accessibility-elements-hidden`               |
 * | `aria-modal="true"`        | `accessibility-exclusive-focus`               |
 * | `aria-valuetext`           | `accessibility-value`                         |
 * | `aria-checked`,            | `accessibility-value`: a state word           |
 * | `aria-pressed`,            | ("Checked", "On", "Pressed", "Expanded"…),    |
 * | `aria-expanded`            | and `aria-pressed` the `selected` trait (iOS) |
 * | `aria-valuenow`, `-min`,   | `accessibility-value`: a percentage of the    |
 * | `-max`                     | range, or the number                          |
 * | `aria-invalid="true"`      | `accessibility-value`: "Invalid", after the   |
 * |                            | other states                                  |
 * | `aria-busy="true"`         | `accessibility-value`: "Busy", after the      |
 * |                            | other states                                  |
 * | `aria-selected`            | the `selected` trait (iOS), a state word      |
 * |                            | (Android)                                     |
 * | `aria-disabled`            | the `disabled` trait (iOS), a state word      |
 * |                            | (Android)                                     |
 * | `role`                     | traits, `accessibility-element`, and on       |
 * |                            | Android `accessibility-heading` or a role     |
 * |                            | description                                   |
 *
 * Lynx 4.1 has no checked, pressed, expanded, invalid, busy or range state
 * on either platform, no toggle-button trait, and on Android no selected or
 * disabled state either, so those are text, in the words of aria-words.ts, which an
 * app can translate, joined with ", ". An `aria-valuetext` replaces them
 * all, and the app's own Lynx attribute wins over ARIA (see LynxElement's
 * #applyAria).
 *
 * The rest of ARIA has no equivalent in Lynx 4.1, and does nothing:
 * `aria-live`, `aria-describedby`, `aria-current`, `aria-controls` and the
 * other relationship attributes, and the container roles (`listbox`,
 * `menu`, `dialog`…).
 */
import type { StaticBlock } from '../static-blocks/static-block';
import type { AccessibilityWords } from './aria-words';

/** The ARIA attributes the runtime maps, which setAttribute treats apart. */
export const ARIA_ATTRIBUTES: ReadonlySet<string> = new Set([
  'role',
  'aria-label',
  'aria-hidden',
  'aria-disabled',
  'aria-selected',
  'aria-valuetext',
  'aria-checked',
  'aria-pressed',
  'aria-expanded',
  'aria-busy',
  'aria-invalid',
  'aria-valuenow',
  'aria-valuemin',
  'aria-valuemax',
  'aria-modal',
  'aria-labelledby',
]);

/**
 * The key, among an element's ARIA sources, of the text its
 * `aria-labelledby` names, which LynxElement resolves (see its
 * commitPendingLabels). It's no attribute's name, as it has a space in it,
 * so no attribute can set it.
 */
export const LABELED_BY_TEXT = 'aria-labelledby text';

/** What accessibilityFromAria needs besides the ARIA attributes. */
export type AriaContext = {
  /**
   * Whether this is Android, which drops the `selected` and `disabled`
   * traits, so their states are given as text.
   */
  readonly android: boolean;
  /**
   * Whether the element is a text field, an `<input>` or a `<textarea>`,
   * whose value iOS reads as the text in it (see accessibilityFromAria).
   */
  readonly textField: boolean;
  /** The words of the states and roles given as text (see aria-words.ts). */
  readonly words: AccessibilityWords;
};

/**
 * The Lynx attributes an ARIA attribute can give (beside
 * `accessibility-traits`, which the element merges on its own; see
 * LynxElement.setAccessibilityTrait).
 */
export const ARIA_TARGETS = [
  'accessibility-label',
  'accessibility-element',
  'accessibility-elements-hidden',
  'accessibility-value',
  'accessibility-heading',
  'accessibility-role-description',
  'accessibility-exclusive-focus',
] as const;

/** One of ARIA_TARGETS. */
export type AriaTarget = (typeof ARIA_TARGETS)[number];

/**
 * What a role gives. `traits` is iOS's (`LynxConverter
 * toAccessibilityTraits:`); Android reads only `button` and `image` of them
 * (`LynxAccessibilityHelper.LynxAccessibilityTraits`), and the rest as no
 * trait. `roleDescription` is Android's (`CustomAccessibilityDelegateCompat`
 * turns `switch`, `checkbox` and `progressbar` into those widgets' class
 * names, and reads any other string as typed), and iOS ignores it: a widget's
 * name stays as it is, and a word, `roleWord`, is the app's to translate.
 * `heading` is Android's `accessibility-heading`, which iOS ignores for the
 * `header` trait. `range` says that `aria-valuenow` is a percentage of the
 * range, as a browser gives a progress bar's, a meter's and a slider's.
 */
type Role = {
  readonly traits?: string;
  readonly element?: boolean;
  readonly heading?: boolean;
  readonly roleDescription?: 'switch' | 'checkbox' | 'progressbar';
  readonly roleWord?: RoleWord;
  readonly range?: boolean;
};

/** The words of aria-words.ts that name a role. */
type RoleWord = keyof Pick<
  AccessibilityWords,
  | 'tab'
  | 'radioButton'
  | 'menuItem'
  | 'option'
  | 'slider'
  | 'spinButton'
  | 'comboBox'
  | 'textField'
>;

/**
 * The roles Lynx has an equivalent for. A switch and a checkbox are buttons
 * to VoiceOver, as UIKit's UISwitch is, and the matching widget to TalkBack.
 * `none` and `presentation` take an element out of the screen reader's
 * stops, leaving its children, as they leave an element's children on the
 * web.
 *
 * The roles of a control that iOS has no trait for are buttons there when a
 * tap is what works them (a tab, a radio button, a menu item, an option),
 * and only a stop otherwise: a slider's or spin button's value is its
 * `aria-valuenow` (the `adjustable` trait would promise a swipe that Lynx
 * has no increment or decrement for), and a combo box or text box may be an
 * `<input>`, which a button trait would make a button. TalkBack is given a
 * name for each, as a role description.
 */
const ROLES: ReadonlyMap<string, Role> = new Map<string, Role>([
  ['button', { traits: 'button', element: true }],
  ['link', { traits: 'link', element: true }],
  ['img', { traits: 'image', element: true }],
  ['image', { traits: 'image', element: true }],
  ['heading', { traits: 'header', element: true, heading: true }],
  ['searchbox', { traits: 'search', element: true }],
  ['tablist', { traits: 'tabbar' }],
  ['switch', { traits: 'button', element: true, roleDescription: 'switch' }],
  [
    'checkbox',
    { traits: 'button', element: true, roleDescription: 'checkbox' },
  ],
  [
    'progressbar',
    { element: true, roleDescription: 'progressbar', range: true },
  ],
  ['meter', { element: true, roleDescription: 'progressbar', range: true }],
  [
    'menuitemcheckbox',
    { traits: 'button', element: true, roleDescription: 'checkbox' },
  ],
  ['tab', { traits: 'button', element: true, roleWord: 'tab' }],
  ['radio', { traits: 'button', element: true, roleWord: 'radioButton' }],
  [
    'menuitemradio',
    { traits: 'button', element: true, roleWord: 'radioButton' },
  ],
  ['menuitem', { traits: 'button', element: true, roleWord: 'menuItem' }],
  ['option', { traits: 'button', element: true, roleWord: 'option' }],
  ['slider', { element: true, roleWord: 'slider', range: true }],
  ['spinbutton', { element: true, roleWord: 'spinButton' }],
  ['combobox', { element: true, roleWord: 'comboBox' }],
  ['textbox', { element: true, roleWord: 'textField' }],
  ['none', { element: false }],
  ['presentation', { element: false }],
]);

/**
 * The role `value` names: the first of its tokens Lynx has an equivalent
 * for, as a browser takes the first role it knows from a list of fallbacks.
 */
const roleOf = (value: string | undefined): Role | undefined => {
  if (value === undefined) return undefined;
  for (const token of value.trim().toLowerCase().split(/\s+/)) {
    const role = ROLES.get(token);
    if (role) return role;
  }
  return undefined;
};

/**
 * An ARIA state's `true`: the string, as an attribute is.
 */
const isTrue = (value: string | undefined): boolean => value === 'true';

/**
 * Whether an `aria-invalid` says the value was refused. ARIA's other values,
 * `"grammar"` and `"spelling"`, are kinds of refusal, and it has a value it
 * doesn't know count as `"true"`; only `"false"`, the empty string and no
 * attribute say the value is fine. A phone's reader has no grammar or
 * spelling error to say, so all of them are the one word.
 */
const isInvalid = (value: string | undefined): boolean =>
  value !== undefined && value !== '' && value !== 'false';

/**
 * A number an ARIA attribute holds, or undefined for one that holds none,
 * as a browser ignores it.
 */
const numberOf = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
};

/**
 * The text a range's `aria-valuenow` gives: a percentage of the range
 * (which is 0 to 100 where `aria-valuemin` or `aria-valuemax` isn't set)
 * for the roles that have one, as a browser gives VoiceOver and TalkBack,
 * and otherwise the number.
 */
const rangeText = (
  aria: ReadonlyMap<string, string>,
  role: Role | undefined,
  words: AccessibilityWords,
): string | undefined => {
  const now = numberOf(aria.get('aria-valuenow'));
  if (now === undefined) return undefined;
  const min = numberOf(aria.get('aria-valuemin')) ?? 0;
  const max = numberOf(aria.get('aria-valuemax')) ?? 100;
  if (!role?.range || max <= min) return String(now);
  return words.percent(Math.round(((now - min) / (max - min)) * 100));
};

/**
 * The words the element's `aria-checked`, `aria-pressed`, `aria-expanded`,
 * `aria-valuenow`, `aria-invalid` and `aria-busy` say, in that order. A
 * switch is on or off, and has no mixed state (ARIA's `switch` has none).
 *
 * Invalid and busy come last, after what the control is, as they're what
 * changes when it's checked or while its action runs: a refused field reads
 * "Invalid", a button that is saving "Busy", a progress bar that is still
 * loading "40%, Busy". iOS has no invalid or busy trait and Android no busy
 * state, but both read `accessibility-value` (iOS's `accessibilityValue`,
 * Android's state description), as they do the other states' words.
 */
const stateTexts = (
  aria: ReadonlyMap<string, string>,
  role: Role | undefined,
  words: AccessibilityWords,
): string[] => {
  const texts: string[] = [];
  const checked = aria.get('aria-checked');
  if (role?.roleDescription === 'switch') {
    if (checked === 'true') texts.push(words.on);
    else if (checked === 'false' || checked === 'mixed') texts.push(words.off);
  } else if (checked === 'true') texts.push(words.checked);
  else if (checked === 'false') texts.push(words.unchecked);
  else if (checked === 'mixed') texts.push(words.partiallyChecked);
  const pressed = aria.get('aria-pressed');
  if (pressed === 'true') texts.push(words.pressed);
  else if (pressed === 'false') texts.push(words.notPressed);
  else if (pressed === 'mixed') texts.push(words.partiallyPressed);
  const expanded = aria.get('aria-expanded');
  if (expanded === 'true') texts.push(words.expanded);
  else if (expanded === 'false') texts.push(words.collapsed);
  const range = rangeText(aria, role, words);
  if (range !== undefined) texts.push(range);
  if (isInvalid(aria.get('aria-invalid'))) texts.push(words.invalid);
  if (isTrue(aria.get('aria-busy'))) texts.push(words.busy);
  return texts;
};

/**
 * The words of the element's states (see stateTexts). On Android, which
 * drops the `selected` and `disabled` traits, those states are words too,
 * after the others: a disabled checked checkbox is "Checked, Disabled".
 */
const statesOf = (
  aria: ReadonlyMap<string, string>,
  role: Role | undefined,
  { android, words }: AriaContext,
): string[] => {
  const texts = stateTexts(aria, role, words);
  if (android) {
    if (isTrue(aria.get('aria-selected'))) texts.push(words.selected);
    if (isTrue(aria.get('aria-disabled'))) texts.push(words.disabled);
  }
  return texts;
};

/**
 * The key, among a text field's ARIA sources, of the app's own
 * `accessibility-label`. On iOS a field's states follow its label, and the
 * app's own is its name ahead of ARIA's (see accessibilityFromAria). The
 * attribute's own name, as no ARIA attribute has it.
 */
export const OWN_LABEL = 'accessibility-label';

/** The parts of an element's label and value (see labelParts). */
type LabelParts = {
  /** Its name: the app's own label on a text field, or ARIA's. */
  readonly name: string | undefined;
  /** Its states' words, unless an `aria-valuetext` replaces them. */
  readonly states: readonly string[];
  /** Whether the states follow the name in the label (an iOS text field). */
  readonly statesInLabel: boolean;
};

const labelParts = (
  aria: ReadonlyMap<string, string>,
  role: Role | undefined,
  context: AriaContext,
): LabelParts => {
  const labeledBy = aria.get(LABELED_BY_TEXT) || undefined;
  const name =
    aria.get(OWN_LABEL) ??
    labeledBy ??
    aria.get('aria-label') ??
    aria.get('alt');
  const states =
    aria.get('aria-valuetext') === undefined
      ? statesOf(aria, role, context)
      : [];
  return {
    name,
    states,
    statesInLabel: context.textField && !context.android && states.length > 0,
  };
};

/**
 * The name an iOS text field's states follow in its label ("Email" of
 * "Email, Invalid"), or undefined when its label holds no states. The
 * testing library's role queries match it, as a browser's would the field's
 * name: a state isn't part of a name on the web.
 */
export const textFieldNameOf = (
  aria: ReadonlyMap<string, string>,
  context: AriaContext,
): string | undefined => {
  const { name, statesInLabel } = labelParts(
    aria,
    roleOf(aria.get('role')),
    context,
  );
  return statesInLabel ? name || aria.get('placeholder') || '' : undefined;
};

/**
 * The Lynx attributes the element's ARIA attributes give, by name: only
 * those they set. The label is the text the `aria-labelledby` names
 * (LABELED_BY_TEXT, unless it's empty), or else the `aria-label`, or else an
 * `<img>`'s `alt`, in the order a browser computes an accessible name.
 *
 * The value is the `aria-valuetext`, which replaces everything else, or the
 * words of the element's states, except on an iOS text field. There
 * `accessibilityValue` is the text in the field, which VoiceOver reads after
 * its label, and a value Lynx sets replaces it: a refused email field would
 * read "Email, Invalid" and no longer say what was typed. So its states'
 * words follow its label instead ("Email, Invalid", then the text), or its
 * placeholder, which VoiceOver reads for a field with no label. Android's
 * state description is read beside an `EditText`'s text, so a field there
 * keeps them in its value.
 *
 * A text field's label can be the app's own `accessibility-label` (OWN_LABEL),
 * as `@blotch/ui`'s input labels its field, which wins over ARIA's as the
 * app's own attributes do. Its states follow it too, or a field labeled that
 * way would never say them; LynxElement writes this label over the app's
 * while there are states, and the app's own again once they go.
 */
export const accessibilityFromAria = (
  aria: ReadonlyMap<string, string>,
  context: AriaContext,
): Map<AriaTarget, unknown> => {
  const lynx = new Map<AriaTarget, unknown>();
  const role = roleOf(aria.get('role'));
  const { name, states, statesInLabel } = labelParts(aria, role, context);
  const label = statesInLabel
    ? [name || aria.get('placeholder'), ...states]
        .filter((text) => text !== undefined && text !== '')
        .join(', ')
    : name;
  if (label !== undefined) lynx.set('accessibility-label', label);
  const value =
    aria.get('aria-valuetext') ??
    (states.length > 0 && !statesInLabel ? states.join(', ') : undefined);
  if (value !== undefined) lynx.set('accessibility-value', value);
  if (isTrue(aria.get('aria-hidden'))) {
    lynx.set('accessibility-elements-hidden', true);
  }
  if (isTrue(aria.get('aria-modal'))) {
    lynx.set('accessibility-exclusive-focus', true);
  }
  if (role?.element !== undefined) {
    lynx.set('accessibility-element', role.element);
  }
  if (role?.heading) lynx.set('accessibility-heading', true);
  const roleDescription =
    role?.roleDescription ?? (role?.roleWord && context.words[role.roleWord]);
  if (roleDescription !== undefined) {
    lynx.set('accessibility-role-description', roleDescription);
  }
  return lynx;
};

/**
 * The traits the element's role gives, the ones it has when the app sets no
 * `accessibility-traits` of its own, or null.
 */
export const roleTraitsOf = (
  aria: ReadonlyMap<string, string>,
): string | null => roleOf(aria.get('role'))?.traits ?? null;

/**
 * The traits the element's ARIA states add to its own, which iOS reads (see
 * withAddedTraits in lynx-element.ts): `selected` for `aria-selected`, and
 * for `aria-pressed`, as iOS has no toggle-button trait that Lynx sets, and
 * `disabled`.
 */
export const traitsFromAriaStates = (
  aria: ReadonlyMap<string, string>,
): string[] => [
  ...(isTrue(aria.get('aria-selected')) || isTrue(aria.get('aria-pressed'))
    ? ['selected']
    : []),
  ...(isTrue(aria.get('aria-disabled')) ? ['disabled'] : []),
];

/**
 * The texts of a static block (see static-blocks/static-block.ts), for the
 * text an `aria-labelledby` names (see LynxElement's #textOf): those in a
 * `<text>` run on, and the others are separate words. A `<text>` with no
 * children draws its own `text` attribute (`<text text="…">`).
 */
export const staticBlockText = (block: StaticBlock, inText: boolean): string =>
  block
    .map((node) => {
      if (typeof node === 'string') return node;
      const [tag, , , attributes, children] = node;
      if (tag === 'text' && children.length === 0) {
        // Name-value pairs: a value is at an odd index, after its name.
        const text = attributes.find(
          (_, i) => i % 2 === 1 && attributes[i - 1] === 'text',
        );
        return text ?? '';
      }
      return staticBlockText(children, inText || tag === 'text');
    })
    .join(inText ? '' : ' ');
