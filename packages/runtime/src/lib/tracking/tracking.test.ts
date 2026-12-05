// @vitest-environment jsdom
import '@angular/compiler';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LynxAppState } from '../app-state/app-state';
import { LynxTracking } from './tracking';

type Done = (result: object) => void;

/**
 * The service from a root injector whose app state a test can change, as the
 * host's appState prop does.
 */
const create = () => {
  const active = signal(true);
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: LynxAppState, useValue: { active } },
    ],
  });
  return { tracking: TestBed.inject(LynxTracking), active };
};

/**
 * Stands in for the shells' AngularLynxTracking module, as the background
 * thread sees it. Unit tests run as the background thread, so the service
 * calls it directly. Each method keeps its callbacks, for `answer` to call.
 */
const stubModule = () => {
  const pending: Record<'status' | 'request', Done[]> = {
    status: [],
    request: [],
  };
  const status = vi.fn((done: Done) => pending.status.push(done));
  const request = vi.fn((done: Done) => pending.request.push(done));
  vi.stubGlobal('NativeModules', { AngularLynxTracking: { status, request } });
  return {
    status,
    request,
    answer: (method: 'status' | 'request', result: object) =>
      pending[method].shift()?.(result),
  };
};

/**
 * Lets the module's answer reach the service through its promises.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('LynxTracking', () => {
  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('reads the status when it is created', async () => {
    const module = stubModule();
    const { tracking } = create();
    // Until the module answers.
    expect(tracking.status()).toBe('notDetermined');
    expect(module.status).toHaveBeenCalledOnce();
    module.answer('status', { status: 'denied' });
    await settle();
    expect(tracking.status()).toBe('denied');
  });

  it('shows the prompt, and resolves with the answer, which the status then holds', async () => {
    const module = stubModule();
    const { tracking } = create();
    module.answer('status', { status: 'notDetermined' });
    const answer = tracking.requestPermission();
    await settle();
    expect(module.request).toHaveBeenCalledOnce();
    module.answer('request', { status: 'authorized' });
    await expect(answer).resolves.toBe('authorized');
    expect(tracking.status()).toBe('authorized');
  });

  it("keeps the prompt's answer over a status read the prompt overtook", async () => {
    const module = stubModule();
    const { tracking } = create();
    const answer = tracking.requestPermission();
    await settle();
    module.answer('request', { status: 'authorized' });
    await answer;
    module.answer('status', { status: 'notDetermined' });
    await settle();
    expect(tracking.status()).toBe('authorized');
  });

  it('shares a request already waiting for the person, so iOS shows one prompt', async () => {
    const module = stubModule();
    const { tracking } = create();
    module.answer('status', { status: 'notDetermined' });
    const first = tracking.requestPermission();
    const second = tracking.requestPermission();
    await settle();
    expect(module.request).toHaveBeenCalledOnce();
    module.answer('request', { status: 'denied' });
    await expect(first).resolves.toBe('denied');
    await expect(second).resolves.toBe('denied');
    expect(tracking.status()).toBe('denied');

    // Answered, a new request asks again, and iOS answers at once.
    void tracking.requestPermission();
    await settle();
    expect(module.request).toHaveBeenCalledTimes(2);
  });

  it("keeps the request's answer over a read made while its prompt was open", async () => {
    const module = stubModule();
    const { tracking, active } = create();
    module.answer('status', { status: 'notDetermined' });
    await settle();
    // The request waits for the app, and the app coming back reads the
    // status while the prompt is still open.
    active.set(false);
    TestBed.tick();
    const answer = tracking.requestPermission();
    active.set(true);
    TestBed.tick();
    expect(module.status).toHaveBeenCalledTimes(2);
    module.answer('status', { status: 'notDetermined' });
    await settle();
    module.answer('request', { status: 'authorized' });
    await expect(answer).resolves.toBe('authorized');
    expect(tracking.status()).toBe('authorized');
  });

  it("keeps the request's answer over a read that started before it and answers after", async () => {
    const module = stubModule();
    const { tracking, active } = create();
    module.answer('status', { status: 'notDetermined' });
    await settle();
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    const answer = tracking.requestPermission();
    await settle();
    module.answer('request', { status: 'authorized' });
    await answer;
    module.answer('status', { status: 'notDetermined' });
    await settle();
    expect(tracking.status()).toBe('authorized');
  });

  it('keeps only the newest of two reads', async () => {
    const module = stubModule();
    const { tracking, active } = create();
    active.set(false);
    TestBed.tick();
    active.set(true);
    TestBed.tick();
    // The read when the service was created answers after a newer one has
    // started, so it's dropped, and the newer one's answer kept.
    module.answer('status', { status: 'denied' });
    await settle();
    expect(tracking.status()).toBe('notDetermined');
    module.answer('status', { status: 'authorized' });
    await settle();
    expect(tracking.status()).toBe('authorized');
  });

  it('reads it again when the app comes back to the foreground', async () => {
    const module = stubModule();
    const { tracking, active } = create();
    module.answer('status', { status: 'authorized' });
    await settle();
    TestBed.tick();
    expect(module.status).toHaveBeenCalledOnce();

    active.set(false);
    TestBed.tick();
    expect(module.status).toHaveBeenCalledOnce();

    active.set(true);
    TestBed.tick();
    expect(module.status).toHaveBeenCalledTimes(2);
    module.answer('status', { status: 'denied' });
    await settle();
    expect(tracking.status()).toBe('denied');
  });

  it("reads a status it doesn't know as denied, so the app doesn't track", async () => {
    const module = stubModule();
    const { tracking } = create();
    module.answer('status', { status: 'provisional' });
    await settle();
    expect(tracking.status()).toBe('denied');
  });

  // Lynx Explorer, the web preview and an app built without
  // permissions.tracking.
  it('is unsupported without the native module, and never rejects', async () => {
    vi.stubGlobal('NativeModules', {});
    const { tracking } = create();
    await expect(tracking.requestPermission()).resolves.toBe('unsupported');
    expect(tracking.status()).toBe('unsupported');
  });

  describe('advertisingId()', () => {
    /**
     * A module whose advertisingId answers `result`, with a status.
     */
    const stubAdvertisingId = (result: unknown) => {
      const advertisingId = vi.fn((done: (result: unknown) => void) =>
        done(result),
      );
      vi.stubGlobal('NativeModules', {
        AngularLynxTracking: {
          status: (done: Done) => done({ status: 'authorized' }),
          advertisingId,
        },
      });
      return advertisingId;
    };

    it("resolves with the shell's ID, as the shell writes it", async () => {
      for (const id of [
        'E621E1F8-C36C-495A-93FC-0C247A3E6E5F',
        '38400000-8cf0-11bd-b23e-10b96e40000d',
      ]) {
        const advertisingId = stubAdvertisingId({ id });
        const { tracking } = create();
        await expect(tracking.advertisingId()).resolves.toBe(id);
        expect(advertisingId).toHaveBeenCalledTimes(1);
        TestBed.resetTestingModule();
      }
    });

    // The shells answer {} until the person allows tracking.
    it('resolves with null when the shell gives no ID', async () => {
      for (const result of [{}, undefined, { id: '' }, { id: 42 }]) {
        stubAdvertisingId(result);
        const { tracking } = create();
        await expect(
          tracking.advertisingId(),
          JSON.stringify(result),
        ).resolves.toBeNull();
        TestBed.resetTestingModule();
      }
    });

    // What iOS and Android give an app that may not track. The shells leave
    // it out, so this is for a shell that doesn't.
    it('resolves with null for an ID of zeros, which identifies no one', async () => {
      stubAdvertisingId({ id: '00000000-0000-0000-0000-000000000000' });
      const { tracking } = create();
      await expect(tracking.advertisingId()).resolves.toBeNull();
    });

    // Lynx Explorer, the web preview, an app built without
    // permissions.tracking, and an older shell without the method.
    it('resolves with null without the module or its method, and never rejects', async () => {
      for (const modules of [
        {},
        { AngularLynxTracking: { status: (done: Done) => done({}) } },
      ]) {
        vi.stubGlobal('NativeModules', modules);
        const { tracking } = create();
        await expect(tracking.advertisingId()).resolves.toBeNull();
        TestBed.resetTestingModule();
      }
    });
  });
});
