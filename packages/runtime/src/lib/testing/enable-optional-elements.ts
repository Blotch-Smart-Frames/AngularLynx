import { beforeAll } from 'vitest';

// An app's build brings in <list>, the drawn <apple-sign-in-button>,
// <video>'s wrapper, pointer events and what resolves an animation timing's
// var() only where a module names them (see lynx-document/optional-elements.ts,
// lynx-element/optional-pointer-events.ts and
// lynx-element/optional-animation-timing.ts), and the testing library gives
// every spec all of them. The runtime's own specs get them too, so a spec
// that makes a list through LynxDocument makes a LynxListElement, as an app's
// template does. The specs of what happens without them unset them.
//
// Imported once the spec's own imports have loaded, with its vi.mock()s in
// place: imported here at the top, the element modules would load before a
// spec could mock what they import. A spec that mocks LynxElement's module
// away (fully-drawn's, splash-screen's) can't load the list's, and makes
// none of them, so it goes without them.
beforeAll(async () => {
  try {
    const { ɵenableAppleSignInButton, ɵenableList, ɵenableVideo } =
      await import('../lynx-document/enable-elements');
    ɵenableList();
    ɵenableAppleSignInButton();
    ɵenableVideo();
  } catch {
    // Its mocks leave the element modules out (see above).
  }
  const { ɵenablePointerEvents } =
    await import('../lynx-element/enable-pointer-events');
  ɵenablePointerEvents();
  const { ɵenableAnimationTiming } =
    await import('../lynx-element/enable-animation-timing');
  ɵenableAnimationTiming();
});
