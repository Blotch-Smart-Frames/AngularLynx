/**
 * The attribute the build plugin binds on a `<text>` whose only child is an
 * interpolation, `<text>{{ value }}</text>`, in place of Angular's text node
 * (its lone-texts.ts, which has a copy that a test keeps the same). Its
 * value is the text: the renderer draws it as the `<text>`'s own `text`
 * attribute where a lone run would be (see LynxElement's setLoneText), so
 * the text costs neither an Angular text node nor a LynxElement (#1013).
 */
export const LONE_TEXT_ATTRIBUTE = 'ng-lynx-text';
