import { Injectable } from '@angular/core';
import { callOnBackground } from '../background-call';

/**
 * The native module of the apps `ng build --platform` makes with
 * angular.json's `googleSignIn` (`GoogleSignInModule.swift` and
 * `GoogleSignInModule.kt` in `packages/native/templates`).
 */
const GOOGLE_SIGN_IN_MODULE = 'AngularLynxGoogleSignIn';

/** What {@link LynxGoogleSignIn.signIn} asks for. */
export type GoogleSignInOptions = {
  /**
   * Put in the ID token's `nonce` claim as given, so the server can tie the
   * token to this sign-in. Services such as Supabase take the SHA-256 of a
   * random string here and the string itself.
   */
  readonly nonce?: string;
};

/** What a sign-in returns. */
export type GoogleSignInResult = {
  /**
   * The Google account's ID, the same on every sign-in and every device, and
   * the ID token's `sub`. Key the account on it, not on the email, and have
   * the server read it from the verified token rather than trust this copy.
   */
  readonly user: string;
  /**
   * A JSON Web Token signed by Google, for the app's server to verify against
   * Google's public keys. Its audience (`aud`) is angular.json's
   * `googleSignIn.webClientId` on both platforms. Firebase Auth and most
   * backends sign in with it.
   */
  readonly idToken: string;
  readonly email: string;
  /** The account's full name, when it has one. */
  readonly name?: string;
  readonly givenName?: string;
  readonly familyName?: string;
  /** The account's profile photo, when it has one. */
  readonly photoUrl?: string;
};

/**
 * Why Sign in with Google gave no account:
 * - `canceled`: the person closed Google's chooser or page.
 * - `unsupported`: the host has no native sign-in: the web preview, Lynx
 *   Explorer, an app built without angular.json's `googleSignIn`, and tests
 *   without the testing library's fake. Use Google's web flow through
 *   `LynxWebAuthSession` there.
 * - `failed`: Google couldn't sign the person in (an OAuth client Google
 *   doesn't know, no Google account on the phone, no network), a sign-in
 *   was already open, or Google returned no token.
 */
export type GoogleSignInErrorCode = 'canceled' | 'unsupported' | 'failed';

/** The error {@link LynxGoogleSignIn} rejects with. */
export class GoogleSignInError extends Error {
  constructor(
    readonly code: GoogleSignInErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleSignInError';
  }
}

/** How the native module answers a sign-in. */
type SignInAnswer = Partial<GoogleSignInResult> & {
  readonly error?: string;
  readonly message?: string;
};

const unsupported = () =>
  new GoogleSignInError(
    'unsupported',
    'This host has no native Sign in with Google. Only apps built with angular.json\'s "googleSignIn" have one. Elsewhere, use Google\'s web flow with LynxWebAuthSession.',
  );

/**
 * Signs in with Google natively: Credential Manager's account chooser on
 * Android, and Google's GoogleSignIn SDK on iOS, which opens Google's page in
 * a sheet over the app. It resolves with the account's ID, an ID token for
 * the app's server to check with Google, and the email and name.
 *
 * The native module and Google's libraries are in an app only when
 * angular.json's build options set `googleSignIn` with the Google Cloud
 * project's OAuth client IDs. Elsewhere {@link signIn} rejects with
 * `unsupported`, and {@link isAvailable} says which to offer. The testing
 * library's `setGoogleSignInResult()` decides what a spec's sign-in returns.
 *
 * An iOS app that offers Sign in with Google needs Sign in with Apple, or
 * another login that keeps the person's data private, beside it (App Store
 * guideline 4.8): see `LynxAppleSignIn`.
 *
 * @usageNotes
 * ```typescript
 * // Injected in a field: a method has no injection context, even after
 * // an await.
 * readonly #googleSignIn = inject(LynxGoogleSignIn);
 *
 * async signInWithGoogle() {
 *   const { idToken } = await this.#googleSignIn.signIn();
 *   await this.auth.exchange({ idToken });
 * }
 * ```
 */
@Injectable({ providedIn: 'root' })
export class LynxGoogleSignIn {
  /**
   * Whether {@link signIn} can sign in natively: true in an app built with
   * `googleSignIn`, false elsewhere. Never rejects.
   */
  async isAvailable(): Promise<boolean> {
    try {
      const answer = (await callOnBackground(
        'callNativeModuleAsync',
        GOOGLE_SIGN_IN_MODULE,
        'available',
        [],
      )) as { available?: boolean } | undefined;
      return answer?.available === true;
    } catch {
      return false;
    }
  }

  /**
   * Shows Google's account chooser and resolves with the account once the
   * person signs in. Rejects with a {@link GoogleSignInError}.
   */
  async signIn({
    nonce,
  }: GoogleSignInOptions = {}): Promise<GoogleSignInResult> {
    let answer: SignInAnswer | undefined;
    try {
      // callNativeModuleAsync keeps the module's callback on the background
      // thread, where NativeModules lives, so nothing stays registered on
      // either thread once it answers (#959).
      answer = (await callOnBackground(
        'callNativeModuleAsync',
        GOOGLE_SIGN_IN_MODULE,
        'signIn',
        [{ ...(nonce !== undefined && { nonce }) }],
      )) as SignInAnswer | undefined;
    } catch {
      throw unsupported();
    }
    if (answer?.error !== undefined) {
      const code = answer.error === 'canceled' ? 'canceled' : 'failed';
      throw new GoogleSignInError(
        code,
        answer.message ??
          (code === 'canceled'
            ? 'The sign-in was canceled.'
            : 'Sign in with Google failed.'),
      );
    }
    const { user, idToken, email } = answer ?? {};
    // An account without them can't be checked by the server, or keyed, so
    // it's no sign-in to the app.
    if (!user || !idToken || !email) {
      throw new GoogleSignInError(
        'failed',
        'Google returned no account ID, ID token or email.',
      );
    }
    return {
      user,
      idToken,
      email,
      ...(answer?.name !== undefined && { name: answer.name }),
      ...(answer?.givenName !== undefined && { givenName: answer.givenName }),
      ...(answer?.familyName !== undefined && {
        familyName: answer.familyName,
      }),
      ...(answer?.photoUrl !== undefined && { photoUrl: answer.photoUrl }),
    };
  }

  /**
   * Forgets the signed-in Google account on the phone, so the next
   * {@link signIn} asks which account to use. Sign the person out of the
   * app's own session too: this doesn't end it, or revoke the app's access to
   * the account. Rejects with a {@link GoogleSignInError}: `unsupported`
   * where {@link signIn} would.
   */
  async signOut(): Promise<void> {
    let answer: { error?: string; message?: string } | undefined;
    try {
      answer = (await callOnBackground(
        'callNativeModuleAsync',
        GOOGLE_SIGN_IN_MODULE,
        'signOut',
        [],
      )) as typeof answer;
    } catch {
      throw unsupported();
    }
    if (answer?.error !== undefined) {
      throw new GoogleSignInError(
        'failed',
        answer.message ?? 'Signing out of Google failed.',
      );
    }
  }
}
