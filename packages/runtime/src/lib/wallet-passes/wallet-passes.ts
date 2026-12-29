import { Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';
import { bytesToBase64 } from '../network/base64';
import { pageWindow } from '../share/share';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `walletPasses` (`WalletPassesModule.swift` and
 * `WalletPassesModule.kt` in `packages/native/templates`).
 */
const WALLET_PASSES_MODULE = 'AngularLynxWalletPasses';

/**
 * How much the files of one `add()` may weigh together. A pass is a few
 * images and some text, well under a megabyte, so this only stops an answer
 * that isn't one: the bytes are turned into text on the thread that draws the
 * app, and a video's worth would freeze it.
 */
export const MAX_PASS_BYTES = 10_000_000;

/**
 * How long Google's token may be. Android hands it to Google Play services in
 * a call that, with everything else the app is sending, must stay under a
 * megabyte, at two bytes a character. Its passes are a few kilobytes.
 */
export const MAX_TOKEN_LENGTH = 200_000;

/**
 * The start of an "Add to Google Wallet" link, whose end is the token. The
 * samples Google gives for servers make the whole link.
 */
const GOOGLE_LINK = 'https://pay.google.com/gp/v/save/';

/** A signed JWT: three parts of base64url, with points between. */
const SIGNED_TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/;

/**
 * Where each phone's pass comes from. The app's server makes and signs both:
 * the keys that sign them must never be in the app.
 *
 * {@link LynxWalletPasses.add} calls only the one for the phone it runs on,
 * so the app needn't ask which that is, and its server makes only that one.
 */
export type WalletPassSources = {
  /**
   * Gives Apple Wallet's pass: a signed `.pkpass` file, or several, such as
   * a family's boarding passes.
   */
  readonly ios: () =>
    | Blob
    | readonly Blob[]
    | PromiseLike<Blob | readonly Blob[]>;
  /**
   * Gives Google Wallet's pass: a signed JWT, which can hold several, or the
   * "Add to Google Wallet" link that ends with one.
   */
  readonly android: () => string | PromiseLike<string>;
};

/**
 * How {@link LynxWalletPasses.add} ended:
 * - `added`: the wallet has the pass. On iOS that's true too when it had the
 *   pass already, and the person closed the sheet.
 * - `canceled`: the person closed the sheet, and the wallet doesn't have the
 *   pass, or not all of them. That isn't an error to show.
 *
 * Neither platform says whether it was there before. Android passes on what
 * Google's sheet answered, and Google doesn't say what that is for a pass
 * that was.
 */
export type WalletPassResult = 'added' | 'canceled';

/**
 * Why a pass wasn't offered:
 * - `unavailable`: no pass can be added here, as where
 *   {@link LynxWalletPasses.canAdd} is false.
 * - `busy`: another `add()` hasn't ended.
 * - `invalid`: what the server gave isn't a pass: a file iOS can't read or
 *   whose signature is wrong, text that isn't a signed token, or something
 *   far too big. No sheet opened.
 * - `failed`: the sheet couldn't open, or the wallet refused the pass. The
 *   message says why. On Android that includes a token Google can't use.
 */
export type WalletPassErrorCode = 'unavailable' | 'busy' | 'invalid' | 'failed';

/**
 * The error {@link LynxWalletPasses.add} rejects with. Its message is for
 * whoever makes the pass: don't log it in production, or show it to people.
 * On Android it can hold Google's own reason, which could quote what Google
 * read from the pass, such as a name or a card number. The code is safe to
 * log.
 */
export class WalletPassError extends Error {
  constructor(
    readonly code: WalletPassErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WalletPassError';
  }
}

const MESSAGES = {
  unavailable:
    "This host can't add passes to a wallet. Only the apps `ng build --platform` makes with angular.json's `walletPasses` can, on a phone with Apple Wallet or Google Wallet.",
  busy: 'Another add() is still open. Wait for it to end before starting the next.',
  failed: "The pass couldn't be added, and the phone didn't say why.",
} as const;

/**
 * The codes the shells send. A code a newer shell sends that this runtime
 * doesn't know reads as `failed`, so an app's `switch` on the code stays
 * complete.
 */
const NATIVE_ERROR_CODES: ReadonlySet<unknown> = new Set<WalletPassErrorCode>([
  'unavailable',
  // The shells have one sheet for the whole app, so another instance of this
  // service (one a component provides) can have it.
  'busy',
  'invalid',
  'failed',
]);

/** What the shells answer, before it's checked. */
type Answer = {
  readonly error?: unknown;
  readonly message?: unknown;
  /** From `availability`: which kind of pass the phone's wallet takes. */
  readonly takes?: unknown;
  /** From `add`: how the sheet closed. */
  readonly result?: unknown;
};

/**
 * Calls the shells' module. Rejects with a {@link WalletPassError}.
 */
const callModule = async (
  method: string,
  args: readonly unknown[],
): Promise<Answer> => {
  let answer: Answer | undefined;
  try {
    // The web preview has no shell to call.
    if (pageWindow()) throw new Error('no shell');
    // callNativeModuleAsync keeps the module's callback on the background
    // thread, where NativeModules lives, so nothing stays registered once
    // it answers.
    answer = (await callOnBackground(
      'callNativeModuleAsync',
      WALLET_PASSES_MODULE,
      method,
      [...args],
    )) as Answer | undefined;
  } catch {
    throw new WalletPassError('unavailable', MESSAGES.unavailable);
  }
  if (answer?.error !== undefined) {
    throw new WalletPassError(
      (NATIVE_ERROR_CODES.has(answer.error)
        ? answer.error
        : 'failed') as WalletPassErrorCode,
      typeof answer.message === 'string' ? answer.message : MESSAGES.failed,
    );
  }
  return answer ?? {};
};

/**
 * The files as base64, which is how bytes cross to the module. Rejects with
 * `invalid` for anything but Blobs of a pass's size: what's inside is for
 * iOS to check.
 */
const toFiles = async (
  given: Blob | readonly Blob[],
): Promise<readonly string[]> => {
  // A copy: the app can change its list while the files are read below, and
  // what's read must be what was measured.
  const blobs: readonly Blob[] = Array.isArray(given)
    ? [...given]
    : [given as Blob];
  if (
    blobs.length === 0 ||
    blobs.some((blob) => typeof blob?.arrayBuffer !== 'function')
  ) {
    throw new WalletPassError(
      'invalid',
      "ios() gave no .pkpass file. Return the server's answer as a Blob, or a list with at least one, such as from HttpClient with responseType: 'blob'.",
    );
  }
  const size = blobs.reduce((total, blob: Blob) => total + blob.size, 0);
  if (size > MAX_PASS_BYTES) {
    throw new WalletPassError(
      'invalid',
      `ios() gave ${size} bytes, over the ${MAX_PASS_BYTES} one add() takes. Check that the server answered with .pkpass files.`,
    );
  }
  const files: string[] = [];
  for (const blob of blobs) {
    files.push(bytesToBase64(new Uint8Array(await blob.arrayBuffer())));
  }
  return files;
};

/**
 * Google's token, taken out of its link if it came in one. The errors don't
 * quote it: it holds what's on the person's pass.
 */
const toToken = (given: string): string => {
  const token =
    typeof given === 'string' && given.startsWith(GOOGLE_LINK)
      ? given.slice(GOOGLE_LINK.length)
      : given;
  if (typeof token !== 'string' || !SIGNED_TOKEN.test(token)) {
    throw new WalletPassError(
      'invalid',
      "android() gave no signed token. Return the JWT the server signed for Google Wallet, or the link that ends with it, as a string on its own: not the JSON it's in.",
    );
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new WalletPassError(
      'invalid',
      `android() gave a token of ${token.length} characters, over the ${MAX_TOKEN_LENGTH} Android can pass on. Make the pass's class on the server first, and put only its ID in the token.`,
    );
  }
  return token;
};

/**
 * Offers the person a pass for their phone's wallet: a ticket, a boarding
 * pass, a loyalty or gift card. Apple Wallet on iOS, and Google Wallet on
 * Android.
 *
 * The app's server makes and signs each platform's own kind of pass, and
 * {@link add} fetches the one for this phone and shows the platform's sheet
 * for it. {@link canAdd} says whether the phone can add passes at all, and
 * `<add-to-wallet-button>` is the button both companies ask apps to use.
 *
 * The native module is in an app only when angular.json's build options set
 * `"walletPasses": true`. Without it, and in Lynx Explorer and the web
 * preview, {@link canAdd} is false and {@link add} rejects with
 * `unavailable`. The testing library's `setWallet()` and
 * `setWalletPassOutcome()` steer a fake wallet.
 *
 * To take a payment with Apple Pay or Google Pay is something else, though
 * the cards for it are in the same wallets.
 *
 * @usageNotes
 * ```typescript
 * export class Ticket {
 *   readonly #wallet = inject(LynxWalletPasses);
 *   readonly #http = inject(HttpClient);
 *   readonly added = signal(false);
 *
 *   async add(id: string) {
 *     const url = `https://api.example.com/tickets/${id}`;
 *     const result = await this.#wallet.add({
 *       ios: () =>
 *         firstValueFrom(
 *           this.#http.get(`${url}/apple.pkpass`, { responseType: 'blob' }),
 *         ),
 *       android: () =>
 *         firstValueFrom(
 *           this.#http.get(`${url}/google.jwt`, { responseType: 'text' }),
 *         ),
 *     });
 *     this.added.set(result === 'added');
 *   }
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxWalletPasses {
  /** Whether an `add()` is open: the platforms show one sheet at a time. */
  #adding = false;

  /**
   * Whether passes can be added on this phone. Never rejects. Show
   * `<add-to-wallet-button>` only where it's true.
   */
  async canAdd(): Promise<boolean> {
    return (await this.#takes()) !== undefined;
  }

  /**
   * Fetches this phone's pass from `sources` and shows the platform's sheet
   * for it, where the person adds it or doesn't.
   *
   * Resolves once the sheet has closed (see {@link WalletPassResult}).
   * Rejects with what the source threw, such as when the server couldn't be
   * reached, or with a {@link WalletPassError}. Nothing shows while the pass
   * is being fetched, so say that the app is working.
   */
  async add(sources: WalletPassSources): Promise<WalletPassResult> {
    // Both, whichever phone this is, so a missing one is found on the first.
    if (
      typeof sources?.ios !== 'function' ||
      typeof sources.android !== 'function'
    ) {
      throw new TypeError(
        'add() needs two functions, ios and android, which each give the pass for that platform. Only one is called.',
      );
    }
    if (this.#adding) throw new WalletPassError('busy', MESSAGES.busy);
    this.#adding = true;
    try {
      // Before the server makes a pass nobody could add.
      const takes = await this.#takes();
      if (takes === undefined) {
        throw new WalletPassError('unavailable', MESSAGES.unavailable);
      }
      const request =
        takes === 'pkpass'
          ? { files: await toFiles(await sources.ios()) }
          : { token: toToken(await sources.android()) };
      const { result } = await callModule('add', [request]);
      return result === 'added' ? 'added' : 'canceled';
    } finally {
      this.#adding = false;
    }
  }

  /**
   * Which kind of pass this phone's wallet takes, or undefined when it can
   * take none. The shell says so, since only it knows what it can show.
   */
  async #takes(): Promise<'pkpass' | 'jwt' | undefined> {
    const { takes } = await callModule('availability', []).catch(
      (): Answer => ({}),
    );
    return takes === 'pkpass' || takes === 'jwt' ? takes : undefined;
  }
}
