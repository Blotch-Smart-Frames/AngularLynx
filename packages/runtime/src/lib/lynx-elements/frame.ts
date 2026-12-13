import { Directive } from '@angular/core';
import { booleanInput, LynxElementBase } from './base';

/**
 * Embeds a separate Lynx bundle as a nested page.
 */
@Directive({
  selector: 'frame',
  inputs: [
    'src',
    'data',
    'global-props',
    { name: 'auto-width', transform: booleanInput },
    { name: 'auto-height', transform: booleanInput },
    'preset-width',
    'preset-height',
    { name: 'enable-multi-async-thread', transform: booleanInput },
  ],
})
export class LynxFrame extends LynxElementBase {
  /**
   * URL of the `.lynx.bundle` file to embed.
   */
  declare src?: string;
  /**
   * Initial data passed into the embedded page.
   */
  declare data?: Record<string, unknown>;
  /**
   * Global props forwarded to the embedded page's global scope.
   */
  declare 'global-props'?: Record<string, unknown>;
  /**
   * Size the frame to match its content width.
   */
  declare 'auto-width'?: boolean;
  /**
   * Size the frame to match its content height.
   */
  declare 'auto-height'?: boolean;
  /**
   * Width used before the embedded page reports its content size (e.g. `'200px'`).
   */
  declare 'preset-width'?: string;
  /**
   * Height used before the embedded page reports its content size (e.g. `'200px'`).
   */
  declare 'preset-height'?: string;
  /**
   * Override the host's multi-async-thread setting for the embedded page.
   */
  declare 'enable-multi-async-thread'?: boolean;
}
