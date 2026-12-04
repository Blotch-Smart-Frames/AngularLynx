import { Component, computed, signal } from '@angular/core';
import { FormField, form, submit } from '@angular/forms/signals';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { UiAvatar } from '../components/ui/avatar';
import { UiBadge } from '../components/ui/badge';
import {
  UiCard,
  UiCardHeader,
  UiCardTitle,
  UiCardContent,
} from '../components/ui/card';
import { UiButton } from '../components/ui/button';
import {
  UiSheet,
  UiSheetHeader,
  UiSheetTitle,
  UiSheetFooter,
} from '../components/ui/sheet';
import { UiInput } from '../components/ui/input';
import { UiTextarea } from '../components/ui/textarea';
import { UiLabel } from '../components/ui/label';
import { UiSeparator } from '../components/ui/separator';

@Component({
  selector: 'app-root',
  imports: [
    LYNX_ELEMENTS,
    FormField,
    UiAvatar,
    UiBadge,
    UiCard,
    UiCardHeader,
    UiCardTitle,
    UiCardContent,
    UiButton,
    UiSheet,
    UiSheetHeader,
    UiSheetTitle,
    UiSheetFooter,
    UiInput,
    UiTextarea,
    UiLabel,
    UiSeparator,
  ],
  template: `
    <scroll-view scroll-orientation="vertical" class="h-screen bg-background">
      <view class="flex-col items-center gap-5 px-6 flex pt-safe-8 pb-safe-8">
        <view class="flex-col items-center gap-2 flex">
          <ui-avatar size="xl" src="" [fallback]="initials()" />
          <text class="text-[24px] font-bold text-foreground">{{
            name()
          }}</text>
          <view class="flex-row items-center gap-2 flex">
            <!-- cspell:disable-next-line -->
            <text class="text-sm text-muted-foreground">@alexj</text>
            <ui-badge variant="secondary">Pro</ui-badge>
          </view>
        </view>

        <view
          class="flex-row gap-7 rounded-2xl border border-border bg-card px-6 py-5 flex"
        >
          <view class="flex-col items-center gap-0.5 flex">
            <text class="text-[20px] font-bold text-foreground">248</text>
            <text class="text-xs text-muted-foreground">Posts</text>
          </view>
          <ui-separator orientation="vertical" />
          <view class="flex-col items-center gap-0.5 flex">
            <text class="text-[20px] font-bold text-foreground">4.2k</text>
            <text class="text-xs text-muted-foreground">Followers</text>
          </view>
          <ui-separator orientation="vertical" />
          <view class="flex-col items-center gap-0.5 flex">
            <text class="text-[20px] font-bold text-foreground">312</text>
            <text class="text-xs text-muted-foreground">Following</text>
          </view>
        </view>

        <ui-button class="w-full" (pressed)="openEdit()">
          Edit Profile
        </ui-button>

        <ui-card class="w-full">
          <ui-card-header><ui-card-title>About</ui-card-title></ui-card-header>
          <ui-card-content>
            <text class="text-sm leading-5 text-muted-foreground">{{
              bio()
            }}</text>
          </ui-card-content>
        </ui-card>
      </view>
    </scroll-view>

    <ui-sheet [(open)]="editOpen">
      <ui-sheet-header
        ><ui-sheet-title>Edit Profile</ui-sheet-title>
      </ui-sheet-header>
      <view class="flex-col gap-4 p-4 flex">
        <view class="flex-col gap-1.5 flex">
          <ui-label>Display Name</ui-label>
          <ui-input [formField]="edit.name" placeholder="Your name" />
        </view>
        <view class="flex-col gap-1.5 flex">
          <ui-label>Bio</ui-label>
          <ui-textarea
            [formField]="edit.bio"
            placeholder="Tell us about yourself"
          />
        </view>
      </view>
      <ui-sheet-footer>
        <ui-button variant="outline" (pressed)="editOpen.set(false)">
          Cancel
        </ui-button>
        <ui-button (pressed)="saveEdit()">Save</ui-button>
      </ui-sheet-footer>
    </ui-sheet>
  `,
})
export class App {
  readonly editOpen = signal(false);
  readonly name = signal('Alex Johnson');
  readonly bio = signal(
    'Full-stack developer passionate about mobile UX and cross-platform apps. Building cool things with AngularLynx.',
  );
  readonly initials = computed(() =>
    this.name()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0]!.toUpperCase())
      .join(''),
  );

  // The sheet edits a copy, a form of its own, so Cancel leaves the profile
  // as it was.
  readonly #draft = signal({ name: this.name(), bio: this.bio() });
  readonly edit = form(this.#draft);

  openEdit(): void {
    // Start from the saved values, not from an edit that was cancelled.
    this.edit().reset({ name: this.name(), bio: this.bio() });
    this.editOpen.set(true);
  }

  saveEdit(): void {
    void submit(this.edit, async () => {
      const { name, bio } = this.#draft();
      // An empty name would leave the header blank, so keep the old one.
      this.name.set(name.trim() || this.name());
      this.bio.set(bio);
      this.editOpen.set(false);
    });
  }
}
