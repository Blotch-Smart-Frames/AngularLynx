import { base64ToBytes } from '../network/base64';
import { installBlob } from '../network/index';
import { checkWhole, type DataAnswer, number, text } from './personal-data';

/** How large an image to ask a module for, and how good. */
export type JpegOptions = {
  readonly maxDimension?: number;
  readonly quality?: number;
};

/** An image a module sent. */
export type Jpeg = {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
};

/**
 * What to ask a module for, with `maxDimension` for an app that doesn't say.
 * Throws a `RangeError` for options out of range.
 */
export const jpegOptions = (
  options: JpegOptions,
  defaultMaxDimension: number,
): Required<JpegOptions> => {
  const { maxDimension = defaultMaxDimension, quality = 0.85 } = options;
  checkWhole('maxDimension', maxDimension, 1);
  if (!(quality >= 0 && quality <= 1)) {
    throw new RangeError(`quality has to be from 0 to 1, not ${quality}.`);
  }
  return { maxDimension, quality };
};

/**
 * The JPEG in a module's answer, or `null` for an answer without one.
 */
export const jpegFromNative = (answer: DataAnswer): Jpeg | null => {
  const base64 = text(answer['base64']);
  if (base64 === undefined) return null;
  // Not every app's main thread has a Blob (network/enable.ts), and an app
  // that shows the image needn't name it, so this brings it. It's only
  // installed where it's missing.
  installBlob(globalThis as unknown as Record<string, unknown>);
  return {
    blob: new Blob([base64ToBytes(base64)], { type: 'image/jpeg' }),
    width: number(answer['width']),
    height: number(answer['height']),
  };
};
