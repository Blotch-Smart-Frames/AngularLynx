/**
 * The attribute the build plugin binds on a `<text>` whose only child is an
 * interpolation, `<text>{{ value }}</text>`, in place of Angular's text node
 * (its lone-texts.ts, which has a copy that a test keeps the same). Its
 * value is the text: the renderer draws it as the `<text>`'s own `text`
 * attribute where a lone run would be (see LynxElement's setLoneText), so
 * the text costs neither an Angular text node nor a LynxElement (#1013).
 */
export const LONE_TEXT_ATTRIBUTE = 'ng-lynx-text';

/**
 * The same attribute for an interpolation with whitespace before its value
 * (`<text> {{ value }}</text>`), after it, or both. The whitespace is one
 * space once collapsed, and a lone text loses it, but a `<text>` that goes
 * in another text keeps it between its run and the runs beside it, as
 * Angular's text node would have (`A<text> {{ v }} </text>C` is "A B C").
 * Named rather than sent with the value, so the binding still compares the
 * value alone and builds no string on each change detection pass.
 */
export const LONE_TEXT_SPACE_BEFORE_ATTRIBUTE = 'ng-lynx-text-space-before';
export const LONE_TEXT_SPACE_AFTER_ATTRIBUTE = 'ng-lynx-text-space-after';
export const LONE_TEXT_SPACES_ATTRIBUTE = 'ng-lynx-text-spaces';

/**
 * The spaces a lone text attribute's text had around it, or null for any
 * other attribute: `[before, after]`.
 */
export const loneTextEdges = (
  name: string,
): readonly [string, string] | null => {
  // Every attribute the renderer sets comes through here: one comparison
  // for the rest.
  if (!name.startsWith(LONE_TEXT_ATTRIBUTE)) return null;
  switch (name) {
    case LONE_TEXT_ATTRIBUTE:
      return NO_SPACES;
    case LONE_TEXT_SPACE_BEFORE_ATTRIBUTE:
      return SPACE_BEFORE;
    case LONE_TEXT_SPACE_AFTER_ATTRIBUTE:
      return SPACE_AFTER;
    case LONE_TEXT_SPACES_ATTRIBUTE:
      return SPACES_AROUND;
    default:
      return null;
  }
};

const NO_SPACES = ['', ''] as const;
const SPACE_BEFORE = [' ', ''] as const;
const SPACE_AFTER = ['', ' '] as const;
const SPACES_AROUND = [' ', ' '] as const;
