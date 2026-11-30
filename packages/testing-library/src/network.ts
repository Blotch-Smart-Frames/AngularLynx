import { setGlobalProp } from './global-props.js';

/**
 * The global prop the shells send the connection in (see the runtime's
 * `LynxNetwork`).
 */
const ONLINE_PROP = 'online';

/**
 * Takes the phone offline, or brings it back online, so a spec can check what
 * the app shows without a connection and what it does once it's back.
 * `LynxNetwork.online()` becomes `online`.
 *
 * It reaches the app as it does on a phone, as a change to the host's global
 * props: change detection runs on its own, so wait for it with
 * `waitForUpdate()`. Wait between two changes too: an `effect()` runs once
 * for both otherwise, and never sees the phone go offline. Each test starts
 * online.
 *
 * It changes only what `LynxNetwork` reports: requests go on as the spec's
 * fakes answer them.
 *
 * @example
 * ```ts
 * await render(Orders);
 * setOnline(false);
 * await waitForUpdate();
 * expect(screen.getByText('An internet connection is required')).toBeTruthy();
 * ```
 *
 * @param online - `false` to take the phone offline, `true` to bring it back.
 */
export const setOnline = (online: boolean): void =>
  setGlobalProp(ONLINE_PROP, online, 'setOnline');
