import '@angular/compiler';
import { Injector } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GoogleSignInError,
  type GoogleSignInErrorCode,
  LynxGoogleSignIn,
} from './google-sign-in';

type Done = (result: unknown) => void;

const createSignIn = () =>
  Injector.create({ providers: [LynxGoogleSignIn] }).get(LynxGoogleSignIn);

/**
 * Stands in for the shells' AngularLynxGoogleSignIn module, as the
 * background thread sees it. Each method answers with what it's given.
 */
const stubModule = (answers: {
  signIn?: unknown;
  signOut?: unknown;
  available?: unknown;
}) => {
  const module = {
    available: vi.fn((done: Done) => done(answers.available)),
    signIn: vi.fn((_request: unknown, done: Done) => done(answers.signIn)),
    signOut: vi.fn((done: Done) => done(answers.signOut)),
  };
  vi.stubGlobal('NativeModules', { AngularLynxGoogleSignIn: module });
  return module;
};

const rejection = async (
  promise: Promise<unknown>,
): Promise<{ code: GoogleSignInErrorCode; message: string }> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(GoogleSignInError);
  const { code, message } = error as GoogleSignInError;
  return { code, message };
};

const ACCOUNT = {
  user: '104857600123456789',
  idToken: 'eyJ.token',
  email: 'ada@example.com',
};

describe('LynxGoogleSignIn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('signIn', () => {
    it('asks with the nonce, and resolves with the account', async () => {
      const module = stubModule({
        signIn: {
          ...ACCOUNT,
          name: 'Ada Lovelace',
          givenName: 'Ada',
          familyName: 'Lovelace',
          photoUrl: 'https://lh3.googleusercontent.com/a/ada',
        },
      });

      await expect(createSignIn().signIn({ nonce: 'hashed' })).resolves.toEqual(
        {
          ...ACCOUNT,
          name: 'Ada Lovelace',
          givenName: 'Ada',
          familyName: 'Lovelace',
          photoUrl: 'https://lh3.googleusercontent.com/a/ada',
        },
      );
      expect(module.signIn).toHaveBeenCalledWith(
        { nonce: 'hashed' },
        expect.any(Function),
      );
    });

    // An account can have no name or photo, and the shells leave them out.
    it('leaves out what the account has no value for', async () => {
      const module = stubModule({ signIn: ACCOUNT });

      await expect(createSignIn().signIn()).resolves.toEqual(ACCOUNT);
      expect(module.signIn).toHaveBeenCalledWith({}, expect.any(Function));
    });

    it.each<[unknown, GoogleSignInErrorCode, string]>([
      [
        { error: 'canceled', message: 'The sign-in was canceled.' },
        'canceled',
        'The sign-in was canceled.',
      ],
      [{ error: 'canceled' }, 'canceled', 'The sign-in was canceled.'],
      [
        { error: 'failed', message: 'A sign-in is already open.' },
        'failed',
        'A sign-in is already open.',
      ],
      [{ error: 'something new' }, 'failed', 'Sign in with Google failed.'],
      [
        { user: 'u', email: 'a@example.com' },
        'failed',
        'Google returned no account ID, ID token or email.',
      ],
      [
        { idToken: 't', email: 'a@example.com' },
        'failed',
        'Google returned no account ID, ID token or email.',
      ],
      [
        { user: 'u', idToken: 't' },
        'failed',
        'Google returned no account ID, ID token or email.',
      ],
      [
        undefined,
        'failed',
        'Google returned no account ID, ID token or email.',
      ],
    ])('rejects %j as %s', async (answer, code, message) => {
      stubModule({ signIn: answer });

      await expect(rejection(createSignIn().signIn())).resolves.toEqual({
        code,
        message,
      });
    });

    // The web preview, Lynx Explorer and an app without googleSignIn have no
    // module.
    it('rejects with unsupported where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});

      const { code, message } = await rejection(createSignIn().signIn());
      expect(code).toBe('unsupported');
      expect(message).toContain('LynxWebAuthSession');
    });
  });

  describe('isAvailable', () => {
    it('is true where the module is', async () => {
      stubModule({ available: { available: true } });
      await expect(createSignIn().isAvailable()).resolves.toBe(true);
    });

    it.each([undefined, {}, { available: false }])(
      'is false when the module answers %j',
      async (answer) => {
        stubModule({ available: answer });
        await expect(createSignIn().isAvailable()).resolves.toBe(false);
      },
    );

    it('is false where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});
      await expect(createSignIn().isAvailable()).resolves.toBe(false);
    });
  });

  describe('signOut', () => {
    it('resolves once the module has forgotten the account', async () => {
      const module = stubModule({ signOut: {} });

      await expect(createSignIn().signOut()).resolves.toBeUndefined();
      expect(module.signOut).toHaveBeenCalledWith(expect.any(Function));
    });

    it.each<[unknown, string]>([
      [
        { error: 'failed', message: 'Google sign-out failed: busy' },
        'Google sign-out failed: busy',
      ],
      [{ error: 'failed' }, 'Signing out of Google failed.'],
    ])('rejects %j as failed', async (answer, message) => {
      stubModule({ signOut: answer });

      await expect(rejection(createSignIn().signOut())).resolves.toEqual({
        code: 'failed',
        message,
      });
    });

    it('rejects with unsupported where the host has no module', async () => {
      vi.stubGlobal('NativeModules', {});

      await expect(rejection(createSignIn().signOut())).resolves.toMatchObject({
        code: 'unsupported',
      });
    });
  });
});
