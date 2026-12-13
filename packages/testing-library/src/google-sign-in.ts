/** What `LynxGoogleSignIn` calls, named as the shells name their module. */
const MODULE = 'AngularLynxGoogleSignIn';

/**
 * The account the person's next sign-ins return, for
 * {@link setGoogleSignInResult}. Anything left out takes a test value:
 * `user` is `test-google-user`, `idToken` is `test-id-token` and `email` is
 * `test@example.com`. The name and photo are returned only when given, as
 * Google leaves them out for an account without them.
 */
export type FakeGoogleSignInResult = {
  readonly user?: string;
  readonly idToken?: string;
  readonly email?: string;
  readonly name?: string;
  readonly givenName?: string;
  readonly familyName?: string;
  readonly photoUrl?: string;
};

/** A sign-in the app opened, as {@link googleSignInRequests} lists it. */
export type GoogleSignInRequest = {
  readonly nonce?: string;
};

type Done = (answer: Record<string, unknown>) => void;

type Outcome =
  | { readonly result: FakeGoogleSignInResult }
  | { readonly error: 'canceled' | 'failed'; readonly message?: string };

type FakeGoogleSignInModule = {
  /**
   * Set by {@link setGoogleSignInAvailable}: the methods then fail as a
   * missing module's do, while the requests stay for the test.
   */
  unavailable: boolean;
  outcome: Outcome;
  signedIn: boolean;
  readonly requests: GoogleSignInRequest[];
  available(done: Done): void;
  signIn(request: GoogleSignInRequest, done: Done): void;
  signOut(done: Done): void;
};

type BackgroundGlobals = { NativeModules?: Record<string, unknown> };

/**
 * Gives the environment's background thread an `AngularLynxGoogleSignIn`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `googleSignIn` have. It stands for a person who closes Google's chooser
 * until a spec says how they sign in ({@link setGoogleSignInResult}).
 * `LynxGoogleSignIn` reaches it through the background thread, as it
 * reaches the shells' module, so specs see the runtime's own behavior.
 *
 * It runs each time the environment injects the background thread's
 * globals: when it's created, and on the reset after each test, so each
 * test starts with the module there, no sign-ins and nobody signed in.
 */
export const installGoogleSignInModule = (
  threadGlobals: BackgroundGlobals,
): void => {
  /**
   * Fails a call as the runtime's relay does for a host without the module,
   * which `LynxGoogleSignIn` reads as no native sign-in.
   */
  const refuse = (method: string): never => {
    throw new Error(`NativeModules: ${MODULE}.${method} is not available`);
  };
  const module: FakeGoogleSignInModule = {
    unavailable: false,
    outcome: { error: 'canceled' },
    signedIn: false,
    requests: [],
    available(done) {
      if (this.unavailable) refuse('available');
      done({ available: true });
    },
    signIn(request, done) {
      if (this.unavailable) refuse('signIn');
      this.requests.push(request);
      const outcome = this.outcome;
      if ('error' in outcome) {
        done({
          error: outcome.error,
          ...(outcome.message !== undefined && { message: outcome.message }),
        });
        return;
      }
      const { result } = outcome;
      const user = result.user ?? 'test-google-user';
      const idToken = result.idToken ?? 'test-id-token';
      const email = result.email ?? 'test@example.com';
      // LynxGoogleSignIn rejects an account without these with `failed`, so
      // the app isn't signed in after one (isSignedInWithGoogle()).
      if (user && idToken && email) this.signedIn = true;
      done({
        user,
        idToken,
        email,
        ...(result.name !== undefined && { name: result.name }),
        ...(result.givenName !== undefined && { givenName: result.givenName }),
        ...(result.familyName !== undefined && {
          familyName: result.familyName,
        }),
        ...(result.photoUrl !== undefined && { photoUrl: result.photoUrl }),
      });
    },
    signOut(done) {
      if (this.unavailable) refuse('signOut');
      this.signedIn = false;
      done({});
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module. The setup installs it on every reset, and nothing takes
 * it away.
 */
const fakeModule = (name: string): FakeGoogleSignInModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const globals = (globalThis as any).lynxTestingEnv?.backgroundThread
    .globalThis as BackgroundGlobals | undefined;
  if (!globals) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return (globals.NativeModules as Record<string, unknown>)[
    MODULE
  ] as FakeGoogleSignInModule;
};

/**
 * The fake module when the environment has one, for the readers.
 */
const installedModule = (): FakeGoogleSignInModule | undefined =>
  (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeGoogleSignInModule | undefined;

/**
 * Has the person sign in with `result` from now on in this test: each
 * `LynxGoogleSignIn.signIn()` resolves with it, and the person is signed in
 * ({@link isSignedInWithGoogle}) until the app calls `signOut()`. Until a
 * spec calls this or {@link setGoogleSignInError}, the person closes the
 * chooser, and `signIn()` rejects with `canceled`. The answer reaches the
 * app through the background thread, as on a phone: wait for it with
 * `waitForUpdate()`.
 *
 * @example
 * ```ts
 * setGoogleSignInResult({ email: 'ada@example.com', name: 'Ada Lovelace' });
 * await render(SignInScreen);
 * fireEvent.tap(screen.getByText('Sign in with Google'));
 * await waitForUpdate();
 * expect(screen.getByText('Signed in as Ada Lovelace')).toBeInTheDocument();
 * ```
 */
export const setGoogleSignInResult = (
  result: FakeGoogleSignInResult = {},
): void => {
  fakeModule('setGoogleSignInResult').outcome = { result };
};

/**
 * Has the next sign-ins in this test end without an account:
 * `LynxGoogleSignIn.signIn()` rejects with a `GoogleSignInError` of `code`,
 * `canceled` for a person who closes the chooser (the default) or `failed`.
 */
export const setGoogleSignInError = (
  code: 'canceled' | 'failed',
  message?: string,
): void => {
  fakeModule('setGoogleSignInError').outcome = {
    error: code,
    ...(message !== undefined && { message }),
  };
};

/**
 * Takes the native sign-in away for the rest of this test, or puts it back,
 * so a spec can check what the app offers where there's none (the web
 * preview, an app without `googleSignIn`): `isAvailable()` is false, and
 * `signIn()` and `signOut()` reject with `unsupported`. The sign-ins
 * {@link googleSignInRequests} lists stay as they were.
 */
export const setGoogleSignInAvailable = (available: boolean): void => {
  fakeModule('setGoogleSignInAvailable').unavailable = !available;
};

/**
 * The sign-ins the app opened in this test, with the nonce each asked for,
 * oldest first.
 */
export const googleSignInRequests = (): readonly GoogleSignInRequest[] => [
  ...(installedModule()?.requests ?? []),
];

/**
 * Whether the person is signed in with Google: true after a sign-in that
 * resolved, until the app calls `LynxGoogleSignIn.signOut()`.
 */
export const isSignedInWithGoogle = (): boolean =>
  installedModule()?.signedIn ?? false;
