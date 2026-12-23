// The colors the benchmark's probe watches for (benchmarks/harness/probe):
// a native view's background set to one of them is a change the harness
// times. Nothing else in the app uses them.
export const SENTINEL_A = '#fe0102';
export const SENTINEL_B = '#0201fe';

/** The busy screen's moving box, which the probe follows frame by frame. */
export const SENTINEL_MOVER = '#01fe02';

/**
 * The row marker: a 1px strip down each row of the Pokédex on a `pokedex`
 * launch, which the probe looks for to tell a drawn row from a blank one
 * (benchmarks/SPEC.md, "Blank"). Near enough to white not to show.
 */
export const SENTINEL_ROW = '#fefefd';

/**
 * The busy screen's handler work: `ms` milliseconds of the JavaScript thread
 * doing nothing else, as a handler that parses, sorts or formats a lot would.
 */
export const spin = (ms: number): void => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Busy on purpose.
  }
};

let busySlices = false;

/**
 * The busy Pokédex's load (benchmarks/SPEC.md, "Busy Pokédex"): from now
 * until the process ends, slices of `ms` milliseconds of the thread doing
 * nothing else, each started by a timer, so whatever was waiting runs
 * between two (a row the list asks for, a response, an event). Here that's
 * Lynx's main thread, where AngularLynx runs the whole app. Once per process.
 * `now` runs the first slice before returning, for a launch busy from the
 * start; otherwise it waits for the thread's next turn.
 */
export const startBusy = (ms: number, now = false): void => {
  if (busySlices || ms <= 0) return;
  busySlices = true;
  const slice = (): void => {
    spin(ms);
    setTimeout(slice, 0);
  };
  if (now) slice();
  else setTimeout(slice, 0);
};
