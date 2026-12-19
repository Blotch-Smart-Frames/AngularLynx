import { Component, signal, viewChild } from '@angular/core';
import {
  fireEvent,
  render,
  waitForUpdate as nextUpdate,
} from '@blotch/angular-lynx-testing-library';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import {
  type MockInstance,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { DURATION } from '@blotch/dolan/utils/animate';
import { fireLynxEvent } from '@blotch/dolan/testing/fire-lynx-event';
import {
  type LynxMainThread,
  lynxMainThread,
} from '@blotch/dolan/testing/lynx-main-thread';
import {
  UiDialog,
  UiDialogDescription,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from './dialog';

@Component({
  imports: [
    UiDialog,
    UiDialogHeader,
    UiDialogTitle,
    UiDialogDescription,
    UiDialogFooter,
    LYNX_ELEMENTS,
  ],
  template: `
    @if (shown()) {
      <ui-dialog
        [(open)]="open"
        class="max-w-sm"
        (closed)="closes.set(closes() + 1)"
      >
        <ui-dialog-header class="gap-3">
          <ui-dialog-title class="text-xl">Title</ui-dialog-title>
          <ui-dialog-description class="italic">
            Description
          </ui-dialog-description>
        </ui-dialog-header>
        <ui-dialog-footer class="justify-start">
          <text>Actions</text>
        </ui-dialog-footer>
      </ui-dialog>
    }
  `,
})
class DialogHost {
  readonly open = signal(false);
  // Takes the dialog out of the tree, as an `@if` or a route change would.
  readonly shown = signal(true);
  readonly closes = signal(0);
  readonly dialog = viewChild.required(UiDialog);
}

const renderDialog = async () => {
  const result = await render(DialogHost);
  const panel = () =>
    result.container.querySelector('[accessibility-exclusive-focus]')!;
  return {
    ...result,
    host: result.componentRef.instance as DialogHost,
    overlay: () => result.container.querySelector('overlay')!,
    panel,
    backdrop: () => panel().parentElement!,
  };
};

// Every test runs on a fake clock (see the beforeEach below), so the test
// decides when time passes. On real time, a busy machine fired the open and
// close sequences' timers late, and a test looked before they had.

/**
 * The testing library's waitForUpdate on the fake clock. It waits on a
 * zero-delay timer, which Node runs a millisecond later; the fake clock puts
 * a zero-delay timer set by another timer a millisecond later too, so this
 * lets one pass.
 */
const waitForUpdate = async () => {
  const update = nextUpdate();
  await vi.advanceTimersByTimeAsync(1);
  await update;
};

/**
 * Lets `ms` pass on the fake clock, for the dialog's open or close sequence,
 * which runs on timers, then renders what it changed.
 */
const after = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await waitForUpdate();
};

/**
 * How long the open sequence takes: two zero-delay steps, which the fake
 * clock runs a millisecond apart, then the panel's 30ms stagger.
 */
const OPENED = 40;
/**
 * How long the close sequence takes: a zero-delay step, then the close
 * animation and 20ms more.
 */
const CLOSED = DURATION.normal + 30;

/** `__ElementAnimate`'s first argument for starting an animation. */
const START = 0;
/** `__ElementAnimate`'s first argument for canceling an animation. */
const CANCEL = 3;

describe('UiDialog', () => {
  // Watched per test: the testing library resets the main thread after each.
  let animate: MockInstance<LynxMainThread['__ElementAnimate']>;
  beforeEach(() => {
    vi.useFakeTimers();
    animate = vi.spyOn(lynxMainThread(), '__ElementAnimate');
  });
  afterEach(() => {
    vi.useRealTimers();
    animate.mockRestore();
  });

  it('renders each part with its projected content', async () => {
    const { getByText } = await renderDialog();
    expect(getByText('Title')).toBeTruthy();
    expect(getByText('Description')).toBeTruthy();
    expect(getByText('Actions')).toBeTruthy();
  });

  it("merges each part's class with its own, the given class winning", async () => {
    const { container, getByText, panel } = await renderDialog();
    expect(panel().classList).toContain('bg-card');
    expect(panel().classList).toContain('max-w-sm');
    expect(panel().classList).not.toContain('max-w-[400px]');
    expect(getByText('Title').classList).toContain('font-semibold');
    expect(getByText('Title').classList).toContain('text-xl');
    expect(getByText('Description').classList).toContain('text-sm');
    expect(getByText('Description').classList).toContain('italic');
    const header = container.querySelector('.flex-col.gap-3');
    expect(header?.classList).not.toContain('gap-2');
    const footer = container.querySelector('.pt-6');
    expect(footer?.classList).toContain('justify-start');
    expect(footer?.classList).not.toContain('justify-end');
  });

  it('fills the width the backdrop leaves, on the card color, with the roundest corners', async () => {
    // Four fifths of a narrow phone left a form little room: the panel
    // takes the screen's width less 24px at each side, as Material's
    // dialogs do.
    const { backdrop, panel } = await renderDialog();
    expect(backdrop().classList).toContain('px-6');
    for (const name of ['w-full', 'rounded-2xl', 'bg-card', 'p-6']) {
      expect(panel().classList).toContain(name);
    }
  });

  // Angular gives a component's host every static attribute written on it
  // (issue #181), so each class also styled a host: the dialog's in the page,
  // where it is written, and each part's around its own view or text.
  it('puts each class on one element: the panel, or the part', async () => {
    const { container, getByText, panel } = await renderDialog();
    expect([...container.querySelectorAll('.max-w-sm')]).toEqual([panel()]);
    expect(container.querySelectorAll('.gap-3')).toHaveLength(1);
    expect(container.querySelectorAll('.justify-start')).toHaveLength(1);
    expect([...container.querySelectorAll('.text-xl')]).toEqual([
      getByText('Title'),
    ]);
    expect([...container.querySelectorAll('.italic')]).toEqual([
      getByText('Description'),
    ]);
  });

  it('stays hidden until it is opened', async () => {
    const { host, overlay, panel } = await renderDialog();
    await after(CLOSED);
    expect(overlay().getAttribute('style')).toContain('display: none');
    expect(panel().getAttribute('accessibility-exclusive-focus')).toBe('false');
    expect(animate).not.toHaveBeenCalled();
    // Starting closed isn't closing: `closed` waits for a real close.
    expect(host.closes()).toBe(0);
  });

  it('shows the overlay and animates the backdrop, then the panel, in', async () => {
    const { host, overlay, backdrop, panel } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    expect(overlay().getAttribute('style')).not.toContain('display: none');
    expect(animate).toHaveBeenCalledWith(backdrop(), [
      START,
      expect.any(String),
      [{ opacity: 0 }, { opacity: 1 }],
      expect.objectContaining({ duration: DURATION.normal }),
    ]);
    expect(animate).toHaveBeenCalledWith(panel(), [
      START,
      expect.any(String),
      [
        { transform: 'scale(0.9) translateY(10px)', opacity: 0 },
        { transform: 'scale(1) translateY(0px)', opacity: 1 },
      ],
      expect.objectContaining({ duration: DURATION.slow }),
    ]);
  });

  it('moves a screen reader into the panel and keeps it there while open', async () => {
    const { host, panel } = await renderDialog();
    const invoke = vi.spyOn(host.dialog().panelRef().nativeElement, 'invoke');
    host.open.set(true);
    await after(OPENED);
    expect(invoke).toHaveBeenCalledWith('requestAccessibilityFocus');
    expect(panel().getAttribute('accessibility-exclusive-focus')).toBe('true');
  });

  it('animates out, then hides and emits closed', async () => {
    const { host, overlay, backdrop, panel } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    animate.mockClear();

    host.open.set(false);
    await after(CLOSED);
    expect(animate).toHaveBeenCalledWith(backdrop(), [
      START,
      expect.any(String),
      [{ opacity: 1 }, { opacity: 0 }],
      expect.any(Object),
    ]);
    expect(animate).toHaveBeenCalledWith(panel(), [
      START,
      expect.any(String),
      [
        { transform: 'scale(1) translateY(0px)', opacity: 1 },
        { transform: 'scale(0.95) translateY(10px)', opacity: 0 },
      ],
      expect.any(Object),
    ]);
    expect(overlay().getAttribute('style')).toContain('display: none');
    expect(panel().getAttribute('accessibility-exclusive-focus')).toBe('false');
    expect(host.closes()).toBe(1);
  });

  it('cancels the previous animations when it opens again', async () => {
    const { host, backdrop, panel } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    host.open.set(false);
    await after(CLOSED);
    animate.mockClear();

    host.open.set(true);
    await after(OPENED);
    // The close animations hold their last frame (fill: forwards) until
    // they're canceled, which would hide the panel being opened.
    expect(animate).toHaveBeenCalledWith(backdrop(), [
      CANCEL,
      expect.any(String),
    ]);
    expect(animate).toHaveBeenCalledWith(panel(), [CANCEL, expect.any(String)]);
  });

  it('closes when the backdrop is tapped', async () => {
    const { host, backdrop } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    fireEvent.tap(backdrop());
    expect(host.open()).toBe(false);
    await after(CLOSED);
    expect(host.closes()).toBe(1);
  });

  it("closes on Android's back button, which asks the overlay to close", async () => {
    const { host, overlay } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    fireLynxEvent(overlay(), 'requestclose');
    expect(host.open()).toBe(false);
    await after(CLOSED);
    expect(host.closes()).toBe(1);
  });

  it('stays open when the panel is tapped', async () => {
    const { host, panel } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    // The panel catches its taps, so they don't reach the backdrop.
    fireEvent.tap(panel(), { eventType: 'catchEvent' });
    await waitForUpdate();
    expect(host.open()).toBe(true);
  });

  it('stops its close sequence when it is destroyed while closing', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { host } = await renderDialog();
    host.open.set(true);
    await after(OPENED);
    host.open.set(false);
    await after(0);
    // Destroyed during the close animation. Its close timer
    // (DURATION.normal + 20) used to fire anyway and emit `closed` from the
    // destroyed output, which Angular warns about in dev builds.
    host.shown.set(false);
    await waitForUpdate();
    await after(CLOSED);
    const warnings = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();
    expect(warnings.filter((message) => message.includes('NG0953'))).toEqual(
      [],
    );
    expect(host.closes()).toBe(0);
  });
});

/** The Lynx function an element's `invoke()` calls to run a UI method. */
type InvokeUIMethod = {
  __InvokeUIMethod: (element: Element, method: string) => void;
};

/**
 * A dialog opened by a button, with a notice that can take the button's
 * place, as one saying "Logged out" does.
 */
@Component({
  imports: [UiDialog, LYNX_ELEMENTS],
  template: `
    @if (shown()) {
      <text id="opener" (click)="open.set(true)">Open</text>
    } @else {
      <text id="notice">Done</text>
    }
    @if (here()) {
      <ui-dialog [(open)]="open" [returnFocus]="target()"
        ><text>Panel</text></ui-dialog
      >
    }
  `,
})
class DialogFocusHost {
  readonly open = signal(false);
  readonly shown = signal(true);
  readonly here = signal(true);
  readonly target = signal<string | undefined>(undefined);
}

/**
 * A dialog that names where a screen reader goes in its template.
 */
@Component({
  imports: [UiDialog, LYNX_ELEMENTS],
  template: `
    <text id="notice">Done</text>
    <ui-dialog [(open)]="open" returnFocus="#notice"
      ><text>Panel</text></ui-dialog
    >
  `,
})
class DialogFocusStaticHost {
  readonly open = signal(false);
}

describe('UiDialog, where a screen reader goes as it closes', () => {
  /** The ids of the elements a screen reader is sent to, in order. */
  let sentTo: string[];
  let invoke: MockInstance<InvokeUIMethod['__InvokeUIMethod']>;
  beforeEach(() => {
    vi.useFakeTimers();
    sentTo = [];
    invoke = vi
      .spyOn(globalThis as unknown as InvokeUIMethod, '__InvokeUIMethod')
      .mockImplementation((element, method) => {
        if (method === 'requestAccessibilityFocus') sentTo.push(element.id);
      });
  });
  afterEach(() => {
    vi.useRealTimers();
    invoke.mockRestore();
  });

  /**
   * Opens it with a tap on its button, and forgets the reader going in.
   */
  const opened = async () => {
    const result = await render(DialogFocusHost);
    const host = result.componentRef.instance as DialogFocusHost;
    fireEvent.tap(result.container.querySelector('#opener')!);
    await after(OPENED);
    sentTo = [];
    return { host, container: result.container };
  };

  it.each<[string, (from: Awaited<ReturnType<typeof opened>>) => void]>([
    ['code', ({ host }) => host.open.set(false)],
    [
      "Android's back button",
      ({ container }) =>
        fireLynxEvent(container.querySelector('overlay')!, 'requestclose'),
    ],
    [
      'its backdrop',
      ({ container }) =>
        fireEvent.tap(
          container.querySelector('[accessibility-exclusive-focus]')!
            .parentElement!,
        ),
    ],
    ['being destroyed', ({ host }) => host.here.set(false)],
  ])('goes back to what opened it, closed by %s', async (_, close) => {
    const from = await opened();
    close(from);
    await after(CLOSED + 40);
    expect(sentTo).toEqual(['opener']);
  });

  it('goes to the element it names, which may appear as it closes', async () => {
    const { host } = await opened();
    host.target.set('#notice');
    host.shown.set(false);
    host.open.set(false);
    await after(CLOSED + 40);
    expect(sentTo).toEqual(['notice']);
  });

  it('stays put when what opened it is gone', async () => {
    const { host } = await opened();
    host.shown.set(false);
    host.open.set(false);
    await after(CLOSED + 40);
    expect(sentTo).toEqual([]);
  });

  it('stays in one opened again while it closes, then goes back', async () => {
    const { host, container } = await opened();
    const overlay = container.querySelector('overlay')!;
    host.open.set(false);
    // Partway through the close animation.
    await after(100);
    host.open.set(true);
    await after(CLOSED + 40);
    expect(overlay.getAttribute('visible')).toBe('true');
    // Into the dialog once more, and not out of it.
    expect(sentTo).toEqual(['']);

    sentTo = [];
    host.open.set(false);
    await after(CLOSED + 40);
    expect(overlay.getAttribute('visible')).toBe('false');
    expect(sentTo).toEqual(['opener']);
  });

  it('takes the name as a plain attribute', async () => {
    const { componentRef } = await render(DialogFocusStaticHost);
    const host = componentRef.instance as DialogFocusStaticHost;
    host.open.set(true);
    await after(OPENED);
    sentTo = [];
    host.open.set(false);
    await after(CLOSED + 40);
    expect(sentTo).toEqual(['notice']);
  });
});
