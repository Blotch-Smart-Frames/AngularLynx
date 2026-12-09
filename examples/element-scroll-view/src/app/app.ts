import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS, LynxStickToEnd } from '@blotch/angular-lynx';

@Component({
  selector: 'app-root',
  template: `
    <scroll-view class="h-full bg-zinc-50" scroll-orientation="vertical">
      <view
        class="px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.5rem+env(safe-area-inset-top))]"
      >
        <text class="mb-1 text-[28px] font-bold text-zinc-900">
          Scroll View
        </text>
        <text class="mb-5 text-[13px] text-zinc-500">
          A scrollable container for overflowing content.
        </text>

        <view
          class="rounded-xl border border-zinc-200 bg-white p-4 overflow-hidden"
        >
          <text
            class="uppercase mb-2.5 text-[11px] font-bold tracking-[0.5px] text-zinc-400"
          >
            Scrollable List
          </text>
          <scroll-view
            scroll-orientation="vertical"
            class="h-[300px] rounded-lg border border-zinc-200"
          >
            @for (item of items(); track item) {
              <view class="border-b border-zinc-200 px-4 py-3.5">
                <text class="text-[15px] text-zinc-900">Item {{ item }}</text>
              </view>
            }
          </scroll-view>
        </view>

        <view
          class="mt-4 rounded-xl border border-zinc-200 bg-white p-4 overflow-hidden"
        >
          <text
            class="uppercase mb-2.5 text-[11px] font-bold tracking-[0.5px] text-zinc-400"
          >
            Stick to the End
          </text>
          <!-- Opens at the newest message and follows new ones, unless you
               scroll back to read. -->
          <scroll-view
            scroll-orientation="vertical"
            class="h-[200px] rounded-lg border border-zinc-200"
            lynxStickToEnd
            #end="lynxStickToEnd"
          >
            @for (message of messages(); track message) {
              <view class="border-b border-zinc-200 px-4 py-3.5">
                <text class="text-[15px] text-zinc-900">
                  Message {{ message }}
                </text>
              </view>
            }
          </scroll-view>
          <view class="mt-3 flex-row flex">
            <view
              class="rounded-lg bg-zinc-900 px-4 py-2.5"
              role="button"
              aria-label="Add message"
              (click)="end.rejoin(); addMessage()"
            >
              <text
                class="text-[15px] text-white"
                accessibility-element="false"
              >
                Add message
              </text>
            </view>
            @if (!end.atEnd()) {
              <view
                class="ml-2 rounded-lg border border-zinc-200 px-4 py-2.5"
                role="button"
                aria-label="Jump to latest"
                (click)="end.rejoin()"
              >
                <text
                  class="text-[15px] text-zinc-900"
                  accessibility-element="false"
                >
                  Jump to latest
                </text>
              </view>
            }
          </view>
        </view>
      </view>
    </scroll-view>
  `,
  imports: [LYNX_ELEMENTS, LynxStickToEnd],
})
export class App {
  readonly items = signal(Array.from({ length: 20 }, (_, i) => i + 1));
  readonly messages = signal(Array.from({ length: 8 }, (_, i) => i + 1));

  addMessage(): void {
    this.messages.update((messages) => [...messages, messages.length + 1]);
  }
}
