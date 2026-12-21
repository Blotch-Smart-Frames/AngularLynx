/** The fixture server's origin, set at build time (see lynx.config.mts). */
declare const FIXTURE_ORIGIN: string;

/**
 * A benchmark screen the app opens on instead of the tabs, such as
 * `mount?kind=view&count=1500`, or empty; set at build time (see
 * lynx.config.mts). A launch can name another (app/data/bench-screen.ts).
 */
declare const BENCH_SCREEN: string;
