/**
 * LynxGoogleSignIn under the testing library: the setup gives the
 * environment's background thread an AngularLynxGoogleSignIn module, which
 * signs the person in as a spec says, so a spec can drive the app's sign-in
 * screen without Google's chooser.
 */

import { Component, Injector, inject, signal } from '@angular/core';
import {
  type GoogleSignInError,
  LYNX_ELEMENTS,
  LynxGoogleSignIn,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import { installGoogleSignInModule } from './google-sign-in.js';
import {
  fireEvent,
  googleSignInRequests,
  isSignedInWithGoogle,
  render,
  screen,
  setGoogleSignInAvailable,
  setGoogleSignInError,
  setGoogleSignInResult,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'google-sign-in-screen',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="signIn()"><text>Sign in with Google</text></view>
    <text>{{ status() }}</text>
  `,
})
class SignInScreen {
  readonly #googleSignIn = inject(LynxGoogleSignIn);
  readonly status = signal('signed out');

  async signIn() {
    try {
      const result = await this.#googleSignIn.signIn({ nonce: 'n1' });
      this.status.set(`signed in as ${result.name ?? result.email}`);
    } catch (error) {
      this.status.set(`error: ${(error as GoogleSignInError).code}`);
    }
  }
}

/**
 * The service outside a component, for checks that need no screen.
 */
const service = () =>
  Injector.create({ providers: [LynxGoogleSignIn] }).get(LynxGoogleSignIn);

const tapSignIn = async () => {
  fireEvent.tap(screen.getByText('Sign in with Google').parentElement!);
  await settle();
};

describe('the fake Sign in with Google module', () => {
  it('signs the person in with what setGoogleSignInResult() gives', async () => {
    setGoogleSignInResult({ email: 'ada@example.com', name: 'Ada Lovelace' });
    await render(SignInScreen);

    await tapSignIn();

    expect(screen.getByText('signed in as Ada Lovelace')).toBeInTheDocument();
    expect(googleSignInRequests()).toEqual([{ nonce: 'n1' }]);
    expect(isSignedInWithGoogle()).toBe(true);
  });

  // Until a spec says otherwise, the person closes the chooser.
  it('cancels a sign-in nobody set a result for', async () => {
    await render(SignInScreen);

    await tapSignIn();

    expect(screen.getByText('error: canceled')).toBeInTheDocument();
    expect(isSignedInWithGoogle()).toBe(false);
  });

  // LynxGoogleSignIn rejects an account without an email, so the app never
  // signed in.
  it("doesn't sign the person in with an account LynxGoogleSignIn rejects", async () => {
    setGoogleSignInResult({ email: '' });
    await render(SignInScreen);

    await tapSignIn();

    expect(screen.getByText('error: failed')).toBeInTheDocument();
    expect(isSignedInWithGoogle()).toBe(false);
  });

  it('fails the sign-ins setGoogleSignInError() says to', async () => {
    setGoogleSignInError('failed', 'No network');
    await expect(service().signIn()).rejects.toMatchObject({
      code: 'failed',
      message: 'No network',
    });

    setGoogleSignInError('canceled');
    await expect(service().signIn()).rejects.toMatchObject({
      code: 'canceled',
      message: 'The sign-in was canceled.',
    });
  });

  it('fills in test values, and gives the name and photo only when set', async () => {
    const googleSignIn = service();
    setGoogleSignInResult();
    await expect(googleSignIn.signIn()).resolves.toEqual({
      user: 'test-google-user',
      idToken: 'test-id-token',
      email: 'test@example.com',
    });

    setGoogleSignInResult({
      user: 'u2',
      idToken: 'jwt',
      email: 'grace@example.com',
      name: 'Grace Hopper',
      givenName: 'Grace',
      familyName: 'Hopper',
      photoUrl: 'https://example.com/grace.png',
    });
    await expect(googleSignIn.signIn()).resolves.toEqual({
      user: 'u2',
      idToken: 'jwt',
      email: 'grace@example.com',
      name: 'Grace Hopper',
      givenName: 'Grace',
      familyName: 'Hopper',
      photoUrl: 'https://example.com/grace.png',
    });
    expect(googleSignInRequests()).toEqual([{}, {}]);
  });

  it('signs the person out when the app does', async () => {
    setGoogleSignInResult();
    const googleSignIn = service();
    await googleSignIn.signIn();
    expect(isSignedInWithGoogle()).toBe(true);

    await googleSignIn.signOut();
    expect(isSignedInWithGoogle()).toBe(false);
  });

  it('is available, until setGoogleSignInAvailable(false) takes it away', async () => {
    const googleSignIn = service();
    await expect(googleSignIn.isAvailable()).resolves.toBe(true);

    setGoogleSignInAvailable(false);
    await expect(googleSignIn.isAvailable()).resolves.toBe(false);
    await expect(googleSignIn.signIn()).rejects.toMatchObject({
      code: 'unsupported',
    });
    await expect(googleSignIn.signOut()).rejects.toMatchObject({
      code: 'unsupported',
    });

    setGoogleSignInAvailable(true);
    await expect(googleSignIn.isAvailable()).resolves.toBe(true);
  });

  // A spec can switch the sign-in off after a sign-in and still check it.
  it('keeps the sign-ins while the module is away', async () => {
    setGoogleSignInResult();
    const googleSignIn = service();
    await googleSignIn.signIn({ nonce: 'n' });

    setGoogleSignInAvailable(false);
    // Nothing opens without the module, so nothing more is listed.
    await expect(googleSignIn.signIn()).rejects.toMatchObject({
      code: 'unsupported',
    });
    expect(googleSignInRequests()).toEqual([{ nonce: 'n' }]);
    expect(isSignedInWithGoogle()).toBe(true);
  });

  // The reset after the previous test installed a new module.
  it('starts each test with the module, no sign-ins and nobody signed in', async () => {
    expect(googleSignInRequests()).toEqual([]);
    expect(isSignedInWithGoogle()).toBe(false);
    await expect(service().isAvailable()).resolves.toBe(true);
  });

  it('needs the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    try {
      (globalThis as any).lynxTestingEnv = undefined;
      expect(googleSignInRequests()).toEqual([]);
      expect(isSignedInWithGoogle()).toBe(false);
      expect(() => setGoogleSignInResult()).toThrow(
        /needs the testing library's environment/,
      );
      expect(() => setGoogleSignInError('failed')).toThrow(
        /needs the testing library's environment/,
      );
      expect(() => setGoogleSignInAvailable(false)).toThrow(
        /needs the testing library's environment/,
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });

  it('keeps the modules the thread already has', () => {
    const other = {};
    const globals: { NativeModules?: Record<string, unknown> } = {
      NativeModules: { Other: other },
    };
    installGoogleSignInModule(globals);
    expect(globals.NativeModules?.['Other']).toBe(other);
    expect(globals.NativeModules?.['AngularLynxGoogleSignIn']).toBeDefined();

    const empty: { NativeModules?: Record<string, unknown> } = {};
    installGoogleSignInModule(empty);
    expect(Object.keys(empty.NativeModules ?? {})).toEqual([
      'AngularLynxGoogleSignIn',
    ]);
  });
});
