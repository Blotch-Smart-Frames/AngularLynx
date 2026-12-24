// The benchmark serves recorded PokeAPI responses and sprites from a local
// fixture server (benchmarks/fixtures/server.mjs), so network time stays out
// of "fully drawn". Its origin is fixed when the app is built (see
// lynx.config.mts): localhost reaches the Mac from the iOS Simulator, and a
// phone build passes the Mac's LAN address.
export const API = `${FIXTURE_ORIGIN}/api/v2`;
export const SPRITE_BASE = `${FIXTURE_ORIGIN}/sprites/pokemon`;

/** How many Pokémon a page of the list holds, as in the original. */
export const PAGE_SIZE = 50;

/**
 * How long a request may take before it's given up and made again
 * (retryTwice), as the original's axios client has it. HttpClient waits for
 * good unless a request says otherwise, so one lost response would leave the
 * list on its spinner, or at the end of its loaded rows (#1673).
 *
 * It's given as HttpClient's own `timeout` option rather than RxJS's
 * timeout(), whose scheduled action and subscriptions, made for every
 * request, came to about 4% of the JavaScript the engine thread runs for a
 * scrolled row (#856).
 */
export const TIMEOUT_MS = 10_000;
