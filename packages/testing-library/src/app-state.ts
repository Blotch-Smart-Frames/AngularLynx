import { setGlobalProp } from './global-props.js';

/**
 * Where the app is, as the runtime's `LynxAppState.state` reports it. Kept
 * here rather than imported, so the library's types don't reach into the
 * runtime's.
 */
export type AppState = 'active' | 'inactive' | 'background';

/**
 * The global prop the shells send the state in (see the runtime's
 * app-state.ts).
 */
const APP_STATE_PROP = 'appState';

/**
 * Sends the app to the background, or brings it back, as the person does by
 * leaving the app and coming back to it, so a spec can check what the app
 * does on its return. `LynxAppState.state()` becomes `state`, and
 * `LynxAppState.active()` is `true` only for `'active'`.
 *
 * It reaches the app as it does on a phone, as a change to the host's global
 * props: change detection runs on its own, so wait for it with
 * `waitForUpdate()`. Wait between two states too: an `effect()` runs once
 * for both otherwise, and never sees the app leave. Each test starts `active`.
 *
 * @example
 * ```ts
 * await render(Schedule);
 * setAppState('background');
 * await waitForUpdate();
 * vi.setSystemTime(new Date('2026-01-02T09:00'));
 * setAppState('active');
 * await waitForUpdate();
 * expect(screen.getByText('Today: 2 January')).toBeInTheDocument();
 * ```
 *
 * @param state - `'background'` when the app leaves the screen, `'inactive'`
 *   while it's on screen but not taking touches (Control Center pulled over
 *   it, or a call coming in), and `'active'` when it's back.
 */
export const setAppState = (state: AppState): void =>
  setGlobalProp(APP_STATE_PROP, state, 'setAppState');
