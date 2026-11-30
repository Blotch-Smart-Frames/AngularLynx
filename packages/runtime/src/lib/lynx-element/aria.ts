/**
 * The ARIA attributes a LynxElement turns into Lynx's accessibility
 * attributes on iOS and Android, so `aria-label`, `role="button"` and the
 * rest, which a web developer writes and Angular Aria and the CDK set, reach
 * VoiceOver and TalkBack. Lynx reads none of them itself
 * (`LynxUI.m`'s and `LynxBaseUI.java`'s props in Lynx 4.1).
 *
 * Only what has the same meaning in Lynx is mapped:
 *
 * | ARIA                 | Lynx                                                |
 * | -------------------- | --------------------------------------------------- |
 * | `aria-label`         | `accessibility-label`                               |
 * | `aria-hidden="true"` | `accessibility-elements-hidden`                     |
 * | `aria-valuetext`     | `accessibility-value`                               |
 * | `aria-selected`      | the `selected` trait (iOS)                          |
 * | `aria-disabled`      | the `disabled` trait (iOS)                          |
 * | `role`               | traits, `accessibility-element`, and on Android     |
 * |                      | `accessibility-heading` or a role description       |
 *
 * An app's own Lynx attribute wins over the one an ARIA attribute gives
 * (see LynxElement's #applyAria). The rest of ARIA has no equivalent in
 * Lynx 4.1, and does nothing: `aria-checked`, `aria-expanded`, `aria-pressed`,
 * `aria-valuenow`, the relationship attributes and the other roles.
 */

/** The ARIA attributes the runtime maps, which setAttribute treats apart. */
export const ARIA_ATTRIBUTES: ReadonlySet<string> = new Set([
  'role',
  'aria-label',
  'aria-hidden',
  'aria-disabled',
  'aria-selected',
  'aria-valuetext',
]);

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
] as const;

/** One of ARIA_TARGETS. */
export type AriaTarget = (typeof ARIA_TARGETS)[number];

/**
 * What a role gives. `traits` is iOS's (`LynxConverter
 * toAccessibilityTraits:`); Android reads only `button` and `image` of them
 * (`LynxAccessibilityHelper.LynxAccessibilityTraits`), and the rest as no
 * trait. `roleDescription` is Android's (`CustomAccessibilityDelegateCompat`
 * turns `switch`, `checkbox` and `progressbar` into those widgets' class
 * names), and iOS ignores it. `heading` is Android's `accessibility-heading`,
 * which iOS ignores for the `header` trait.
 */
type Role = {
  readonly traits?: string;
  readonly element?: boolean;
  readonly heading?: boolean;
  readonly roleDescription?: string;
};

/**
 * The roles Lynx has an equivalent for. A switch and a checkbox are buttons
 * to VoiceOver, as UIKit's UISwitch is, and the matching widget to TalkBack.
 * `none` and `presentation` take an element out of the screen reader's
 * stops, leaving its children, as they leave an element's children on the
 * web.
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
  ['progressbar', { element: true, roleDescription: 'progressbar' }],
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
 * The Lynx attributes the element's ARIA attributes give, by name: only
 * those they set. `alt` is an `<img>`'s, which a screen reader reads when
 * there's no `aria-label`.
 */
export const accessibilityFromAria = (
  aria: ReadonlyMap<string, string>,
): Map<AriaTarget, unknown> => {
  const lynx = new Map<AriaTarget, unknown>();
  const label = aria.get('aria-label') ?? aria.get('alt');
  if (label !== undefined) lynx.set('accessibility-label', label);
  if (isTrue(aria.get('aria-hidden'))) {
    lynx.set('accessibility-elements-hidden', true);
  }
  const valueText = aria.get('aria-valuetext');
  if (valueText !== undefined) lynx.set('accessibility-value', valueText);
  const role = roleOf(aria.get('role'));
  if (role?.element !== undefined) {
    lynx.set('accessibility-element', role.element);
  }
  if (role?.heading) lynx.set('accessibility-heading', true);
  if (role?.roleDescription !== undefined) {
    lynx.set('accessibility-role-description', role.roleDescription);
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
 * The traits the element's ARIA states add to its own: `selected` and
 * `disabled`, which iOS reads (see withAddedTraits in lynx-element.ts).
 */
export const traitsFromAriaStates = (
  aria: ReadonlyMap<string, string>,
): string[] => [
  ...(isTrue(aria.get('aria-selected')) ? ['selected'] : []),
  ...(isTrue(aria.get('aria-disabled')) ? ['disabled'] : []),
];
