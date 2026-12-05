/**
 * What `LynxTracking` calls, named as the shells name their module.
 */
const MODULE = 'AngularLynxTracking';

/**
 * Whether the app may track the person, as `LynxTracking`'s `status()`
 * reports it.
 */
export type FakeTrackingStatus =
  | 'authorized'
  | 'denied'
  | 'restricted'
  | 'notDetermined'
  | 'unsupported';

/** What the fake module remembers, in one test. */
type FakeTrackingState = {
  status: FakeTrackingStatus;
  /** What the person answers in the prompt. */
  answer: 'authorized' | 'denied';
  /** How many times the prompt has shown. */
  prompts: number;
  /** The phone's advertising ID, which the app reads once it may track. */
  advertisingId: string | null;
};

/**
 * The advertising ID the fake phone has until a spec sets another: Apple's
 * example of an IDFA, a made-up one.
 */
export const FAKE_ADVERTISING_ID = 'E621E1F8-C36C-495A-93FC-0C247A3E6E5F';

type FakeTrackingModule = {
  readonly state: FakeTrackingState;
  status(done: (result: object) => void): void;
  request(done: (result: object) => void): void;
  advertisingId(done: (result: object) => void): void;
};

/**
 * Gives the environment's background thread an `AngularLynxTracking` module,
 * as the apps `ng build --platform` makes with `permissions.tracking` have.
 * It starts where a fresh install on an iPhone does, `notDetermined`, and
 * the person allows tracking when the app asks. The phone's advertising ID
 * is {@link FAKE_ADVERTISING_ID}, which `advertisingId()` reads only while
 * the status is `authorized`, as on a phone. `LynxTracking` reaches it
 * through the background thread, as it reaches the shells' module.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each test
 * starts from a fresh install.
 */
export const installTrackingModule = (threadGlobals: {
  NativeModules?: Record<string, unknown>;
}): void => {
  const state: FakeTrackingState = {
    status: 'notDetermined',
    answer: 'authorized',
    prompts: 0,
    advertisingId: FAKE_ADVERTISING_ID,
  };
  const module: FakeTrackingModule = {
    state,
    status(done) {
      done({ status: state.status });
    },
    // iOS shows the prompt only to a person who hasn't answered, and answers
    // with the status after that.
    request(done) {
      if (state.status === 'notDetermined') {
        state.prompts++;
        state.status = state.answer;
      }
      done({ status: state.status });
    },
    // Until the person allows tracking, and after they opt out, the phone
    // gives zeros, which the shells answer as no ID.
    advertisingId(done) {
      done(
        state.status === 'authorized' && state.advertisingId !== null
          ? { id: state.advertisingId }
          : {},
      );
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

const fakeState = (): FakeTrackingState | undefined =>
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  (
    (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
      .NativeModules?.[MODULE] as FakeTrackingModule | undefined
  )?.state;

/**
 * Sets whether the app may track the person, as if they'd answered the
 * prompt or changed it in Settings: what `LynxTracking.status()` reads, and
 * what `requestPermission()` resolves with, without a prompt unless it's
 * `notDetermined`. Each test starts at `notDetermined`.
 *
 * `LynxTracking` reads the status when it's created, and again when the app
 * comes back to the foreground, so set it before `render()`, or follow it
 * with `setAppState('background')` and `setAppState('active')`, as a person
 * coming back from Settings would. Wait with `waitForUpdate()` after each:
 * the service watches the app's state with an `effect()`, which runs once
 * for two changes made together and never sees the app leave.
 *
 * @example
 * ```ts
 * setTrackingStatus('denied');
 * await render(AdBanner);
 * expect(screen.getByText('Ads that respect your choice')).toBeInTheDocument();
 * ```
 */
export const setTrackingStatus = (status: FakeTrackingStatus): void => {
  const state = fakeState();
  if (state) state.status = status;
};

/**
 * Sets what the person answers when `requestPermission()` shows the prompt:
 * `authorized` (the default) or `denied`. The prompt shows only while the
 * status is `notDetermined`.
 *
 * @example
 * ```ts
 * setTrackingAnswer('denied');
 * fireEvent.tap(screen.getByText('Continue'));
 * await waitForUpdate();
 * expect(trackingPrompts()).toBe(1);
 * ```
 */
export const setTrackingAnswer = (answer: 'authorized' | 'denied'): void => {
  const state = fakeState();
  if (state) state.answer = answer;
};

/**
 * How many times `requestPermission()` has shown the prompt in this test, so
 * a spec can check the app asks at the right moment, and only once.
 */
export const trackingPrompts = (): number => fakeState()?.prompts ?? 0;

/**
 * Sets the phone's advertising ID, which `LynxTracking.advertisingId()`
 * resolves with while the status is `authorized`, or `null` for a phone
 * that has none, as an Android phone without Google Play services. Each
 * test starts with {@link FAKE_ADVERTISING_ID}.
 *
 * @example
 * ```ts
 * setTrackingStatus('authorized');
 * setAdvertisingId('38400000-8cf0-11bd-b23e-10b96e40000d');
 * const { componentRef } = await render(InstallAttribution, {
 *   providers: [provideHttpClient(), provideHttpClientTesting()],
 * });
 * await waitForUpdate();
 * // render() starts an app of its own, so the controller is that app's,
 * // not TestBed's.
 * const http = componentRef.injector.get(HttpTestingController);
 * expect(http.expectOne('/attribution').request.body).toEqual({
 *   advertisingId: '38400000-8cf0-11bd-b23e-10b96e40000d',
 * });
 * ```
 */
export const setAdvertisingId = (id: string | null): void => {
  const state = fakeState();
  if (state) state.advertisingId = id;
};
