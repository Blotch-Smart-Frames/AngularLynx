import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { reportToNative as ReportToNativeFn } from './error-reporting';

describe('error-reporting', () => {
  let reportToNative: typeof ReportToNativeFn;

  beforeEach(async () => {
    // Delete the handlers/globals so a fresh import re-registers them and reseeds
    // __lynxLastError, and so the `typeof onerror !== 'function'` guards pass.
    delete (globalThis as any).onerror;
    delete (globalThis as any).onunhandledrejection;
    delete (globalThis as any).__lynxLastError;
    delete (globalThis as any)._ReportError;

    vi.resetModules();
    const mod = await import('./error-reporting');
    reportToNative = mod.reportToNative;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as any).onerror;
    delete (globalThis as any).onunhandledrejection;
    delete (globalThis as any).__lynxLastError;
    delete (globalThis as any)._ReportError;
  });

  it('seeds __lynxLastError to an empty string on load', () => {
    expect((globalThis as any).__lynxLastError).toBe('');
  });

  describe('reportToNative', () => {
    it('forwards the error to _ReportError with errorCode 1101 when defined', () => {
      const report = vi.fn();
      (globalThis as any)._ReportError = report;
      const err = new Error('report me');
      reportToNative(err);
      expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
    });

    it('is a no-op when _ReportError is undefined', () => {
      expect(() => reportToNative(new Error('no reporter'))).not.toThrow();
    });

    it('is a no-op when _ReportError is not a function', () => {
      (globalThis as any)._ReportError = 'not-a-function';
      expect(() => reportToNative(new Error('bad reporter'))).not.toThrow();
    });
  });

  describe('onerror handler', () => {
    it('sets __lynxLastError from the provided Error object', () => {
      const err = new Error('boom');
      (globalThis as any).onerror('boom', '', 0, 0, err);
      expect((globalThis as any).__lynxLastError).toContain('Error: boom');
    });

    it('constructs an Error from the message when no Error object is provided', () => {
      (globalThis as any).onerror('bare message', '', 0, 0, undefined);
      expect((globalThis as any).__lynxLastError).toContain('bare message');
    });

    it('tolerates an Error with no stack (falls back to empty string)', () => {
      const err = new Error('no stack');
      err.stack = undefined;
      (globalThis as any).onerror('no stack', '', 0, 0, err);
      // Ends with the trailing newline the template adds before the empty stack.
      expect((globalThis as any).__lynxLastError).toBe('Error: no stack\n');
    });

    it('forwards to _ReportError when defined', () => {
      const report = vi.fn();
      (globalThis as any)._ReportError = report;
      const err = new Error('reported');
      (globalThis as any).onerror('reported', '', 0, 0, err);
      expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
    });
  });

  describe('onunhandledrejection handler', () => {
    it('sets __lynxLastError when the rejection reason is an Error', () => {
      const err = new Error('rejected');
      (globalThis as any).onunhandledrejection({ reason: err });
      expect((globalThis as any).__lynxLastError).toContain('Error: rejected');
    });

    it('wraps non-Error rejection reasons in a descriptive Error', () => {
      (globalThis as any).onunhandledrejection({ reason: 'string reason' });
      expect((globalThis as any).__lynxLastError).toContain(
        'Unhandled rejection: string reason',
      );
    });

    it('handles a missing event object via optional chaining', () => {
      (globalThis as any).onunhandledrejection(undefined);
      expect((globalThis as any).__lynxLastError).toContain(
        'Unhandled rejection: undefined',
      );
    });

    it('tolerates an Error reason with no stack', () => {
      const err = new Error('no stack');
      err.stack = undefined;
      (globalThis as any).onunhandledrejection({ reason: err });
      expect((globalThis as any).__lynxLastError).toBe('Error: no stack\n');
    });
  });

  describe('in a browser', () => {
    /**
     * A browser's global, whose window or worker fires `error` and
     * `unhandledrejection` events itself: the web preview's threads, and
     * jsdom in tests.
     */
    const loadInBrowser = async (
      globals: Record<string, unknown>,
    ): Promise<Map<string, (event: unknown) => void>> => {
      const listeners = new Map<string, (event: unknown) => void>();
      vi.stubGlobal(
        'addEventListener',
        (type: string, listener: (event: unknown) => void) =>
          listeners.set(type, listener),
      );
      for (const [name, value] of Object.entries(globals)) {
        vi.stubGlobal(name, value);
      }
      delete (globalThis as any).onerror;
      delete (globalThis as any).onunhandledrejection;
      vi.resetModules();
      await import('./error-reporting');
      return listeners;
    };

    /**
     * Lets the task that checks the event run.
     */
    const settle = () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

    it('listens for the events rather than taking onerror', async () => {
      const listeners = await loadInBrowser({ document: { nodeType: 9 } });
      expect([...listeners.keys()]).toEqual(['error', 'unhandledrejection']);
      expect((globalThis as any).onerror).toBeUndefined();
      expect((globalThis as any).onunhandledrejection).toBeUndefined();
    });

    it("listens in a browser's worker too", async () => {
      class WorkerGlobalScope {}
      Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype);
      try {
        const listeners = await loadInBrowser({ WorkerGlobalScope });
        expect(listeners.has('error')).toBe(true);
      } finally {
        Object.setPrototypeOf(globalThis, Object.prototype);
      }
    });

    it('reports an error that no listener took', async () => {
      const report = vi.fn();
      (globalThis as any)._ReportError = report;
      const listeners = await loadInBrowser({ document: { nodeType: 9 } });
      const err = new Error('nobody took it');

      listeners.get('error')!({ error: err, defaultPrevented: false });
      await settle();

      expect((globalThis as any).__lynxLastError).toContain(
        'Error: nobody took it',
      );
      expect(report).toHaveBeenCalledWith(err, { errorCode: 1101 });
    });

    it('makes an Error of an error event with only a message', async () => {
      const listeners = await loadInBrowser({ document: { nodeType: 9 } });
      listeners.get('error')!({ message: 'Script error.' });
      await settle();
      expect((globalThis as any).__lynxLastError).toContain(
        'Error: Script error.',
      );
    });

    it('reports a rejection that no listener took', async () => {
      const listeners = await loadInBrowser({ document: { nodeType: 9 } });
      listeners.get('unhandledrejection')!({ reason: 'string reason' });
      await settle();
      expect((globalThis as any).__lynxLastError).toContain(
        'Unhandled rejection: string reason',
      );
    });

    // Angular's provideBrowserGlobalErrorListeners() cancels the events it
    // hands to ErrorHandler, which reports them to Lynx itself.
    it('leaves alone what a later listener took', async () => {
      const report = vi.fn();
      (globalThis as any)._ReportError = report;
      const listeners = await loadInBrowser({ document: { nodeType: 9 } });
      const error = { error: new Error('taken'), defaultPrevented: false };
      const rejection = { reason: new Error('taken'), defaultPrevented: false };

      listeners.get('error')!(error);
      listeners.get('unhandledrejection')!(rejection);
      // A browser runs the microtasks before the event's next listener.
      await Promise.resolve();
      error.defaultPrevented = true;
      rejection.defaultPrevented = true;
      await settle();

      expect((globalThis as any).__lynxLastError).toBe('');
      expect(report).not.toHaveBeenCalled();
    });
  });

  describe('host-provided handlers', () => {
    it('does not overwrite an onerror handler the host already installed', async () => {
      const existing = vi.fn();
      (globalThis as any).onerror = existing;
      vi.resetModules();
      await import('./error-reporting');
      expect((globalThis as any).onerror).toBe(existing);
    });

    it('does not overwrite an existing onunhandledrejection handler', async () => {
      const existing = vi.fn();
      (globalThis as any).onunhandledrejection = existing;
      vi.resetModules();
      await import('./error-reporting');
      expect((globalThis as any).onunhandledrejection).toBe(existing);
    });
  });
});
