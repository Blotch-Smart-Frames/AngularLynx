/** What `LynxWalletPasses` calls, named as the shells name their module. */
const MODULE = 'AngularLynxWalletPasses';

/** The wallet the phone has, for {@link setWallet}. */
export type FakeWallet = 'ios' | 'android' | 'none';

/**
 * How the fake wallet's sheet ends, for {@link setWalletPassOutcome}:
 * - `added`: the person adds the pass.
 * - `canceled`: the person closes the sheet.
 * - `invalid`: iOS can't read the file, or its signature is wrong. No sheet
 *   opens.
 * - `failed`: the wallet refuses the pass.
 */
export type FakeWalletPassOutcome = 'added' | 'canceled' | 'invalid' | 'failed';

/** A pass the app offered, as {@link offeredWalletPasses} lists it. */
export type FakeWalletPassOffer =
  | {
      readonly wallet: 'ios';
      /** The bytes of each `.pkpass` the app gave. */
      readonly files: readonly Uint8Array[];
    }
  | {
      readonly wallet: 'android';
      /** The signed token, without the link it may have come in. */
      readonly token: string;
    };

type Request =
  | { readonly files: readonly string[] }
  | { readonly token: string };
type Done = (answer: Record<string, unknown>) => void;

type FakeWalletPassesModule = {
  /** Set by {@link setWallet}. */
  wallet: FakeWallet;
  /** Set by {@link setWalletPassOutcome}. */
  outcome: FakeWalletPassOutcome;
  readonly offers: FakeWalletPassOffer[];
  availability(done: Done): void;
  add(request: Request, done: Done): void;
};

type BackgroundGlobals = { NativeModules?: Record<string, unknown> };

const toBytes = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/**
 * Gives the environment's background thread an `AngularLynxWalletPasses`
 * module, as the apps `ng build --platform` makes with angular.json's
 * `walletPasses` have. It stands for an iPhone whose owner closes the sheet,
 * until a spec says otherwise ({@link setWallet},
 * {@link setWalletPassOutcome}). `LynxWalletPasses` reaches it through the
 * background thread, as it reaches the shells' module, so specs see the
 * runtime's own checks.
 *
 * It runs each time the environment injects the background thread's globals,
 * once as it's created and again on every reset, so each test starts with an
 * empty wallet.
 */
export const installWalletPassesModule = (
  threadGlobals: BackgroundGlobals,
): void => {
  const module: FakeWalletPassesModule = {
    wallet: 'ios',
    outcome: 'canceled',
    offers: [],
    availability(done) {
      done(
        this.wallet === 'none'
          ? {}
          : { takes: this.wallet === 'ios' ? 'pkpass' : 'jwt' },
      );
    },
    add(request, done) {
      this.offers.push(
        'files' in request
          ? { wallet: 'ios', files: request.files.map(toBytes) }
          : { wallet: 'android', token: request.token },
      );
      const { outcome } = this;
      done(
        outcome === 'added' || outcome === 'canceled'
          ? { result: outcome }
          : { error: outcome, message: `The fake wallet says: ${outcome}.` },
      );
    },
  };
  threadGlobals.NativeModules = {
    ...threadGlobals.NativeModules,
    [MODULE]: module,
  };
};

/**
 * The fake module when the environment has one.
 */
const installedModule = (): FakeWalletPassesModule | undefined =>
  (globalThis as any).lynxTestingEnv?.backgroundThread.globalThis
    .NativeModules?.[MODULE] as FakeWalletPassesModule | undefined;

/**
 * The fake module. The setup installs it on every reset, and nothing takes
 * it away.
 */
const fakeModule = (name: string): FakeWalletPassesModule => {
  // Read through the environment rather than kept here: under `ng test`, the
  // setup file and the specs can load different copies of this module.
  const module = installedModule();
  if (!module) {
    throw new Error(
      `${name}() needs the testing library's environment, which its setup file installs.`,
    );
  }
  return module;
};

/**
 * Has the environment's main thread answer for the shells' module as an app
 * with `walletPasses` does: `lynx.module('AngularLynxWalletPasses')`'s
 * `button` says the platform's `<add-to-wallet-button>` is there, so the
 * runtime makes that element. Other modules answer as they did.
 *
 * It runs each time the environment injects the main thread's globals, which
 * give it a new `lynx`.
 */
export const answerAddToWalletButtonOnMainThread = (threadGlobals: {
  lynx?: { module?: (name: string) => unknown };
}): void => {
  const { lynx } = threadGlobals;
  if (!lynx) return;
  const otherModule = lynx.module;
  lynx.module = (name: string) =>
    name === MODULE
      ? {
          invoke: (method: string) =>
            method === 'button' ? { available: true } : undefined,
        }
      : otherModule?.(name);
};

/**
 * Sets the wallet the phone has in this test: `ios` as each test starts,
 * `android`, or `none` for a phone that can't add passes, where
 * `LynxWalletPasses.canAdd()` is false. It decides which of the app's two
 * sources `add()` calls. Set it before you render.
 *
 * @example
 * ```ts
 * setWallet('android');
 * await render(Ticket);
 * // The button shows once canAdd() has answered.
 * await vi.waitFor(() =>
 *   expect(document.querySelector('add-to-wallet-button')).not.toBeNull(),
 * );
 * ```
 */
export const setWallet = (wallet: FakeWallet): void => {
  fakeModule('setWallet').wallet = wallet;
};

/**
 * Sets how each pass the app offers ends from now on in this test. Until a
 * spec calls it, the person closes the sheet, and `LynxWalletPasses.add()`
 * resolves with `canceled`.
 *
 * @example
 * ```ts
 * setWalletPassOutcome('added');
 * fireEvent.tap(document.querySelector('add-to-wallet-button')!);
 * expect(await screen.findByText('In your wallet')).toBeInTheDocument();
 * ```
 */
export const setWalletPassOutcome = (outcome: FakeWalletPassOutcome): void => {
  fakeModule('setWalletPassOutcome').outcome = outcome;
};

/**
 * The passes the app has offered the person in this test, oldest first: what
 * it gave the wallet each time.
 *
 * @example
 * ```ts
 * setWallet('android');
 * // …the person taps the button
 * expect(offeredWalletPasses()).toEqual([
 *   { wallet: 'android', token: 'header.payload.signature' },
 * ]);
 * ```
 */
export const offeredWalletPasses = (): readonly FakeWalletPassOffer[] => [
  ...(installedModule()?.offers ?? []),
];
