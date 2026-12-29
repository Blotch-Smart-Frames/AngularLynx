/**
 * Text as the inside of a Swift string literal.
 */
export const swiftString = (text: string): string =>
  text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
