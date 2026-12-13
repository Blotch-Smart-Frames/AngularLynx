import { Directive } from '@angular/core';
import { booleanInput, LynxElementBase } from './base';

/**
 * Displays text content. Supports inline child `<text>` elements for mixed styling.
 */
@Directive({
  selector: 'text',
  inputs: [
    'text-maxline',
    'text-single-line-vertical-align',
    { name: 'text-selection', transform: booleanInput },
    { name: 'custom-context-menu', transform: booleanInput },
    { name: 'include-font-padding', transform: booleanInput },
    { name: 'tail-color-convert', transform: booleanInput },
    { name: 'text-fake-bold', transform: booleanInput },
    { name: 'custom-text-selection', transform: booleanInput },
    { name: 'android-emoji-compat', transform: booleanInput },
  ],
})
export class LynxText extends LynxElementBase {
  /**
   * Maximum number of lines the text is laid out in. The text box ends after
   * that many lines, but the ellipsis needs `text-overflow: ellipsis`
   * (Tailwind's `text-ellipsis`). Without it, iOS cuts the text off at the
   * last line, and Android draws the remaining lines past the box.
   */
  declare 'text-maxline'?: number;
  /**
   * Vertical alignment for single-line text.
   * @default 'normal'
   */
  declare 'text-single-line-vertical-align'?:
    | 'normal'
    | 'top'
    | 'center'
    | 'bottom';
  /**
   * Whether the user can select the text.
   */
  declare 'text-selection'?: boolean;
  /**
   * Whether a custom context menu is shown on long-press.
   */
  declare 'custom-context-menu'?: boolean;
  /**
   * Add extra font padding on Android.
   */
  declare 'include-font-padding'?: boolean;
  declare 'tail-color-convert'?: boolean;
  /**
   * Synthesize bold when the font has no bold face (Android/iOS). @default false
   */
  declare 'text-fake-bold'?: boolean;
  /**
   * Hand selection/copy gestures to your own handlers; requires `text-selection`. @default false
   */
  declare 'custom-text-selection'?: boolean;
  /**
   * Render emoji with the Emoji2 compatibility library (Android; the app must include it). @default false
   */
  declare 'android-emoji-compat'?: boolean;
}

/**
 * Custom content shown at the end of a `<text>` in place of the ellipsis when
 * the text is truncated by `text-maxline`. Must be a direct child of `<text>`.
 */
@Directive({ selector: 'inline-truncation' })
export class LynxInlineTruncation extends LynxElementBase {}
