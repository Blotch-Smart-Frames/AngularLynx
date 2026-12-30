/**
 * The Android tap results, apart from android-data.ts because only the
 * Benchmarks page shows them, and they're half of the phone's results.
 */

import { readTaps, type TapBench } from './data';

const files = import.meta.webpackContext(
  '../../../../../benchmarks/results/android-pixel-9',
  { recursive: false, regExp: /^\.\/(tap|update|busy|first-tap)-.*\.csv$/ },
);

/** Every tap of one tap benchmark, or for the first tap, every launch. */
export const androidTaps = (bench: TapBench) =>
  files
    .keys()
    .filter((file) => file.startsWith(`./${bench}-`))
    .flatMap((file) => readTaps(files(file) as string));
