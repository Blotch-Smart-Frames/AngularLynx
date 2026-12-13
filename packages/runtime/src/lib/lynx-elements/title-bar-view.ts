import { Directive } from '@angular/core';
import { booleanInput, LynxElementBase } from './base';

/**
 * Draggable region of a custom window title bar, like CSS `app-region: drag`
 * (Clay Windows/macOS only).
 */
@Directive({
  selector: 'title-bar-view',
  inputs: [{ name: 'moveable', transform: booleanInput }],
})
export class LynxTitleBarView extends LynxElementBase {
  /**
   * Whether dragging this region moves the window. @default false
   */
  declare moveable?: boolean;
}
