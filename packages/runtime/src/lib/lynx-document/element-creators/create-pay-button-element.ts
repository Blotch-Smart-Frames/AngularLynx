import type { ElementRef } from '../../types/lynx';
import { shellHasButton } from './shell-button';

/**
 * The shells' payment module (`PayModule.swift`, `PayModule.kt`), the same
 * one `LynxPay` calls from the background thread. The generator keeps it, and
 * the `<pay-button>` element beside it, only in an app whose angular.json
 * sets `pay`.
 */
const PAY_MODULE = 'AngularLynxPay';

/**
 * `<pay-button>`, the button that starts a payment: Apple Pay's
 * (`PayButton.swift`) in an iOS app built with angular.json's `pay`, and
 * Google Pay's (`PayButtonUI.kt`) in an Android one.
 *
 * Elsewhere (the web preview, Lynx Explorer, an app without the option) it's
 * an empty view. Unlike `<apple-sign-in-button>`, the runtime draws none of
 * its own: both companies allow only the button their library draws, and
 * there's no payment for it to start.
 */
export const createPayButtonElement = (pageId: number): ElementRef =>
  !__WEB__ && shellHasButton(PAY_MODULE)
    ? __CreateElement('pay-button', pageId)
    : __CreateView(pageId);
