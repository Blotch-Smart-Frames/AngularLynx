/**
 * Text as an Android string resource. Besides XML's own characters, a
 * resource reads `'` and `"` as quoting, a backslash as an escape, and a
 * leading `@` or `?` as a reference to another resource. A `<string>` that
 * holds it also needs `formatted="false"`: the resource compiler reads two `%` as format
 * specifiers and fails the build on text such as "50% of your goal and 100%
 * of yesterday's", and the shells show these strings without formatting.
 */
export const stringResource = (text: string): string =>
  text
    .replace(/[\\'"]/g, '\\$&')
    .replace(/^[@?]/, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
