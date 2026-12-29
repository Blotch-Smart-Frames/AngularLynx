const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i;

/**
 * A CSS color as a `#` and eight hex digits (red, green, blue, alpha), the
 * one form the shells' modules read, or undefined for text that isn't one. It
 * takes a hex color, or `rgb()` and `rgba()` with commas, which is how Lynx
 * itself writes them.
 */
export const hexColor = (color: string): string | undefined => {
  const hex = HEX_COLOR.exec(color.trim())?.[1];
  if (hex !== undefined) {
    const full =
      hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    return `#${full.padEnd(8, 'f').toUpperCase()}`;
  }
  const rgb = RGB_COLOR.exec(color.trim());
  if (!rgb) return undefined;
  const channels = rgb.slice(1, 4).map(Number);
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
  if (channels.some((channel) => channel > 255) || alpha > 1) return undefined;
  return `#${[...channels, Math.round(alpha * 255)]
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
};
