import { Directive } from '@angular/core';
import { booleanInput, LynxElementBase } from './base';

/**
 * Pull-to-refresh container. Accepts `<refresh-header>` and a scrollable `<view>` as direct children.
 */
@Directive({
  selector: 'refresh',
  inputs: [{ name: 'enable-refresh', transform: booleanInput }],
})
export class LynxRefresh extends LynxElementBase {
  /**
   * Whether dragging down or calling autoStartRefresh can trigger the startrefresh event. @default true
   */
  declare 'enable-refresh'?: boolean;
}

/**
 * Customizable header revealed during a pull-to-refresh gesture. Must be a direct child of `<refresh>`.
 */
@Directive({
  selector: 'refresh-header',
})
export class LynxRefreshHeader extends LynxElementBase {}
