import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  keyboardAppDestroyed,
  keyboardFieldRemoved,
  listenForKeyboard,
  LynxKeyboard,
} from './keyboard';

type Listener = (event: { detail?: { height?: number } }) => void;

/**
 * A field, as LynxElement listens to its own events.
 */
const field = () => {
  const listeners: Record<string, Listener> = {};
  const element = {
    addEventListener: (name: string, listener: Listener) => {
      listeners[name] = listener;
    },
    keyboard: (height?: number) =>
      listeners['bindkeyboardheightchange'](
        height === undefined ? {} : { detail: { height } },
      ),
  };
  listenForKeyboard(element);
  return element;
};

const keyboard = new LynxKeyboard();
let fields: ReturnType<typeof field>[];

beforeEach(() => {
  vi.stubGlobal('SystemInfo', { platform: 'iOS', pixelRatio: 3 });
  fields = [];
});

afterEach(() => {
  // The keyboard is the app's: put it away for the next test.
  for (const each of fields) keyboardFieldRemoved(each);
  vi.unstubAllGlobals();
});

const newField = () => {
  const each = field();
  fields.push(each);
  return each;
};

describe('LynxKeyboard', () => {
  it('is 0 before a field reports the keyboard', () => {
    expect(keyboard.height()).toBe(0);
  });

  it("takes iOS's points as px", () => {
    newField().keyboard(336);
    expect(keyboard.height()).toBe(336);
  });

  it("divides Android's physical pixels by the pixel ratio", () => {
    vi.stubGlobal('SystemInfo', { platform: 'Android', pixelRatio: 2.5 });
    newField().keyboard(840);
    expect(keyboard.height()).toBe(336);
  });

  it('takes Android pixels as px without a pixel ratio', () => {
    vi.stubGlobal('SystemInfo', { platform: 'Android', pixelRatio: 0 });
    newField().keyboard(300);
    expect(keyboard.height()).toBe(300);
  });

  it("reads lynx.SystemInfo before the global's", () => {
    vi.stubGlobal('lynx', {
      SystemInfo: { platform: 'Android', pixelRatio: 2 },
    });
    newField().keyboard(600);
    expect(keyboard.height()).toBe(300);
  });

  it('takes the height as px without a SystemInfo', () => {
    vi.stubGlobal('SystemInfo', undefined);
    newField().keyboard(250);
    expect(keyboard.height()).toBe(250);
  });

  it('is 0 again when the keyboard hides', () => {
    const one = newField();
    one.keyboard(336);
    one.keyboard(0);
    expect(keyboard.height()).toBe(0);
  });

  it('follows the keyboard as it changes size', () => {
    const one = newField();
    one.keyboard(336);
    one.keyboard(380);
    expect(keyboard.height()).toBe(380);
  });

  it("keeps the new field's height when the old one's 0 comes after it", () => {
    const one = newField();
    const two = newField();
    one.keyboard(336);
    two.keyboard(380);
    one.keyboard(0);
    expect(keyboard.height()).toBe(380);
  });

  it("takes a field's 0 while no field has the keyboard", () => {
    const one = newField();
    one.keyboard(0);
    expect(keyboard.height()).toBe(0);
  });

  it('reads an event without a height as 0', () => {
    const one = newField();
    one.keyboard(336);
    one.keyboard();
    expect(keyboard.height()).toBe(0);
  });

  it('is 0 again when the field with the keyboard leaves the page', () => {
    const one = newField();
    one.keyboard(336);
    keyboardFieldRemoved(one);
    expect(keyboard.height()).toBe(0);
  });

  it('keeps the height when another field leaves the page', () => {
    const one = newField();
    const two = newField();
    one.keyboard(336);
    keyboardFieldRemoved(two);
    expect(keyboard.height()).toBe(336);
  });

  it('is 0 again when an app is torn down', () => {
    const one = newField();
    one.keyboard(336);
    keyboardAppDestroyed();
    expect(keyboard.height()).toBe(0);
    // And a later 0 from the field finds no owner, and stays 0.
    one.keyboard(0);
    expect(keyboard.height()).toBe(0);
  });

  it('is the same signal from every injection', () => {
    newField().keyboard(336);
    expect(new LynxKeyboard().height()).toBe(336);
  });
});
