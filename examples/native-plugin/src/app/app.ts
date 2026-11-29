import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  type LynxEvent,
  LynxNativeModule,
} from '@blotch/angular-lynx';
import './greeter';
import { NativeSheet } from './native-sheet';
import { NativeSwitch, type NativeSwitchChange } from './native-switch';

/**
 * A native module and native elements of the app's own, from the plugin in
 * native/greeter, which angular.json's `nativePlugins` lists: a switch, and a
 * system sheet that shows Angular's elements and keeps them interactive.
 */
@Component({
  selector: 'app-root',
  imports: [LYNX_ELEMENTS, NativeSheet, NativeSwitch],
  template: `
    <view
      class="h-full bg-zinc-50 px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.5rem+env(safe-area-inset-top))]"
    >
      <text class="text-2xl font-semibold text-zinc-900">Native plugin</text>

      <text class="mt-8 text-base text-zinc-500">Greeter module</text>
      <text class="mt-2 text-base text-zinc-900" accessibility-label="greeting">
        {{ greeting() }}
      </text>

      <text class="mt-8 text-base text-zinc-500">native-switch element</text>
      <view class="mt-2 flex-row items-center flex">
        <native-switch
          accessibility-label="native switch"
          style="width: 52px; height: 32px"
          [checked]="on()"
          (bindchange)="flipped($event)"
        />
        <text
          class="ml-4 text-base text-zinc-900"
          accessibility-label="switch state"
        >
          {{ on() ? 'On' : 'Off' }}
        </text>
      </view>

      <view
        class="mt-8 h-12 items-center rounded-lg bg-zinc-900 justify-center"
        accessibility-label="turn off"
        (bindtap)="on.set(false)"
      >
        <text class="text-base text-white">Turn it off from Angular</text>
      </view>

      <text class="mt-8 text-base text-zinc-500">native-sheet element</text>
      <view
        class="mt-2 h-12 items-center rounded-lg bg-zinc-900 justify-center"
        accessibility-label="open sheet"
        (bindtap)="sheetOpen.set(true)"
      >
        <text class="text-base text-white">Open the sheet</text>
      </view>

      <!--
        The sheet's content is laid out here, full width and below the page,
        and shown in the system's sheet while it's open.
      -->
      <native-sheet
        class="w-full px-6 pt-8 absolute left-0"
        style="top: 100%"
        [open]="sheetOpen()"
        (bindclose)="sheetOpen.set(false)"
      >
        <text class="text-2xl font-semibold text-zinc-900">A system sheet</text>
        <view
          class="mt-6 h-12 items-center rounded-lg bg-zinc-900 justify-center"
          accessibility-label="sheet counter"
          (bindtap)="taps.set(taps() + 1)"
        >
          <text class="text-base text-white">Tapped {{ taps() }} times</text>
        </view>
        <view
          class="mt-4 h-12 items-center rounded-lg bg-zinc-200 justify-center"
          accessibility-label="close sheet"
          (bindtap)="sheetOpen.set(false)"
        >
          <text class="text-base text-zinc-900">Close</text>
        </view>
      </native-sheet>
    </view>
  `,
})
export class App {
  readonly #modules = inject(LynxNativeModule);

  protected readonly greeting = signal('Asking the Greeter module…');
  protected readonly on = signal(true);
  protected readonly sheetOpen = signal(false);
  protected readonly taps = signal(0);

  constructor() {
    void this.#greet();
  }

  protected flipped({ detail }: LynxEvent<NativeSwitchChange>): void {
    this.on.set(detail.checked);
  }

  async #greet(): Promise<void> {
    const greeter = this.#modules.getNativeModule('Greeter');
    if (!greeter) {
      // Outside Lynx there are no native modules at all.
      this.greeting.set('No native modules here.');
      return;
    }
    try {
      const greeting = await greeter.greet('Angular');
      this.greeting.set(greeting);
    } catch (error) {
      // A host without the plugin, such as Lynx Explorer, rejects the call.
      this.greeting.set(`This host has no Greeter module: ${String(error)}`);
    }
  }
}
