import { Directive } from '@angular/core';
import { LynxElementBase } from './base';

/**
 * The button that starts a payment, drawn by the platform as both companies
 * require: Apple Pay's on iOS, and Google Pay's on Android, each with its own
 * logo and its title in the phone's language. Tap it to call `LynxPay.pay()`.
 *
 * It's there in an app built with angular.json's `pay`. Elsewhere (the web
 * preview, Lynx Explorer) it's empty, so show it only where
 * `LynxPay.availability()` isn't `unsupported`. Give it a size, as it has
 * none of its own; it takes no children.
 */
@Directive({
  selector: 'pay-button',
  inputs: ['type', 'button-style', 'corner-radius'],
})
export class LynxPayButton extends LynxElementBase {
  /**
   * The words beside the logo, such as "Buy with" for `buy`, or the logo
   * alone for `plain`. @default 'plain'
   */
  declare type?:
    | 'plain'
    | 'buy'
    | 'book'
    | 'checkout'
    | 'donate'
    | 'order'
    | 'subscribe';
  /**
   * The colors: `black`, for a light background, or `white`, for a dark one.
   * @default 'black'
   */
  declare 'button-style'?: 'black' | 'white';
  /**
   * The corners' radius, in points (iOS) or dp (Android). A number, or its
   * text, as a plain `corner-radius="8"` gives it. Each platform's own unless
   * set.
   */
  declare 'corner-radius'?: number | string;
}
