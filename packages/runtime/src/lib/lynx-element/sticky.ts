/**
 * The `z-index` a sticky element gets when it sets none, so that what comes
 * after it draws on Android (issue #1291).
 *
 * Lynx moves a sticky element's view into the scroll view it sticks in
 * (`enableNewSticky`, which every bundle turns on), but still counts it among
 * its old parent's views when it works out where the next sibling's view
 * goes, so it asks for a place past the end. Android then throws
 * (`IndexOutOfBoundsException` in `UIGroup.onInsertChild`) and drops the view:
 * nothing after the sticky element in the same parent draws. Lynx's count
 * skips an element with a `z-index` other than 0 (`GetUIIndexForChildForFiber`
 * in Lynx core's element_container.cc), and puts its view in the nearest
 * stacking context, which the build makes every scroll view and list item on
 * native, so the element still sticks in its scroll view. `1` keeps it over
 * the scroll view's other content, where Lynx draws it anyway.
 *
 * The build plugin gives it to stylesheets (`stickyForLynx` in
 * `packages/rsbuild-plugin-angular-lynx/src/sticky.ts`, with a copy of this
 * value that a test there keeps the same, and the stacking contexts). This one
 * is for inline styles, which reach the runtime as they're written.
 */
export const STICKY_Z_INDEX = '1';

/** The declaration an inline sticky element gets (see STICKY_Z_INDEX). */
export const STICKY_STYLE = `z-index: ${STICKY_Z_INDEX}`;

/** A `position` value that makes the element sticky, `!important` or not. */
const STICKY = /^\s*sticky\s*(?:!\s*important\s*)?$/i;

/** Whether a `position` value makes the element sticky. */
export const isStickyPosition = (value: unknown): boolean =>
  typeof value === 'string' && STICKY.test(value);
