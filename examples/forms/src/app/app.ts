import { Component, signal } from '@angular/core';
import {
  type FieldTree,
  FormField,
  form,
  max,
  maxLength,
  min,
  minDate,
  required,
  submit,
} from '@angular/forms/signals';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

import { UiButton } from '../components/ui/button';
import { UiCheckbox } from '../components/ui/checkbox';
import { UiDatePicker } from '../components/ui/date-picker';
import { UiInput } from '../components/ui/input';
import { UiSelect, UiSelectItem } from '../components/ui/select';
import { UiSwitch } from '../components/ui/switch';

/** What the form holds: a number field holds a number, or null while empty. */
type Membership = {
  name: string;
  age: number | null;
  plan: string;
  starts: Date | null;
  news: boolean;
  rules: boolean;
};

const EMPTY: Membership = {
  name: '',
  age: null,
  plan: '',
  starts: null,
  news: true,
  rules: false,
};

/**
 * Today at midnight, the first day a membership can start.
 */
const today = (): Date => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

@Component({
  selector: 'app-root',
  imports: [
    LYNX_ELEMENTS,
    FormField,
    UiButton,
    UiCheckbox,
    UiDatePicker,
    UiInput,
    UiSelect,
    UiSelectItem,
    UiSwitch,
  ],
  template: `
    <scroll-view class="h-screen bg-background" scroll-orientation="vertical">
      <view class="px-4 pt-safe-4 pb-safe-4">
        <text class="mb-1 text-[28px] font-bold text-foreground"
          >Join the club</text
        >
        <text class="mb-5 text-sm text-muted-foreground"
          >Angular Signal Forms, with every kind of field.</text
        >

        <view class="mb-5 flex-col gap-4 rounded-xl bg-card p-5 flex">
          <!-- A UI component: it marks the field touched when it loses
               focus, takes the form's maxLength() and takes the focus for
               focusBoundControl(). -->
          <ui-input
            label="Name"
            placeholder="Your name"
            [formField]="membership.name"
            [error]="errorOf(membership.name)"
          />

          <!-- Lynx's own <input type="number">: the form gets a number, or
               null while the field is empty. -->
          <view class="flex-col gap-2 flex">
            <text class="text-base font-medium text-foreground">Age</text>
            <view class="h-12 rounded-lg bg-muted px-4">
              <input
                type="number"
                placeholder="Your age"
                accessibility-element="true"
                accessibility-label="Age"
                class="text-base text-foreground"
                style="height: 100%; width: 100%; border: none; background: transparent;"
                [formField]="membership.age"
              />
            </view>
            @if (errorOf(membership.age); as error) {
              <text class="text-sm text-destructive">{{ error }}</text>
            }
          </view>

          <view class="flex-col gap-2 flex">
            <ui-select
              label="Plan"
              placeholder="Choose a plan"
              [formField]="membership.plan"
            >
              <ui-select-item value="monthly" label="Monthly" />
              <ui-select-item value="yearly" label="Yearly" />
              <ui-select-item value="family" label="Family" />
            </ui-select>
            @if (errorOf(membership.plan); as error) {
              <text class="text-sm text-destructive">{{ error }}</text>
            }
          </view>

          <view class="flex-col gap-2 flex">
            <ui-date-picker
              label="Starts on"
              placeholder="Choose a day"
              [formField]="membership.starts"
            />
            @if (errorOf(membership.starts); as error) {
              <text class="text-sm text-destructive">{{ error }}</text>
            }
          </view>

          <view class="flex-row items-center flex justify-between">
            <text class="text-base text-foreground">Email me club news</text>
            <ui-switch
              accessibility-label="Email me club news"
              [formField]="membership.news"
            />
          </view>

          <view class="flex-col gap-2 flex">
            <ui-checkbox
              label="I accept the club rules"
              [formField]="membership.rules"
            />
            @if (errorOf(membership.rules); as error) {
              <text class="text-sm text-destructive">{{ error }}</text>
            }
          </view>
        </view>

        <ui-button class="w-full" (pressed)="join()">Join</ui-button>

        @if (joined(); as member) {
          <view class="mt-4 rounded-xl bg-card p-4">
            <text class="mb-1 text-base font-semibold text-foreground"
              >Welcome, {{ member.name }}!</text
            >
            <text class="text-sm text-muted-foreground"
              >Age {{ member.age }}, {{ member.plan }} plan{{
                member.news ? ', with club news' : ''
              }}</text
            >
          </view>
        }
      </view>
    </scroll-view>
  `,
})
export class App {
  readonly #model = signal<Membership>(EMPTY);

  readonly membership = form(this.#model, (m) => {
    required(m.name, { message: 'Enter your name' });
    maxLength(m.name, 30, { message: 'Keep it to 30 characters' });
    required(m.age, { message: 'Enter your age' });
    min(m.age, 18, { message: 'Members are 18 or over' });
    max(m.age, 120, { message: 'Enter your real age' });
    required(m.plan, { message: 'Choose a plan' });
    required(m.starts, { message: 'Choose a day' });
    minDate(m.starts, today(), { message: "The day can't be in the past" });
    required(m.rules, { message: 'Accept the rules to join' });
  });

  /** The member who joined, shown once the form is sent. */
  readonly joined = signal<Membership | null>(null);

  /**
   * A field's first error, once the person has been through it: a text
   * field once it loses focus, a switch or a checkbox once it's tapped, a
   * select or a date once its sheet closes, and every field once Join is
   * pressed. A number field's text that isn't a number is a `parse` error.
   */
  protected errorOf(field: FieldTree<unknown>): string {
    const state = field();
    if (!state.touched()) return '';
    const [error] = state.errors();
    if (!error) return '';
    return error.kind === 'parse' ? 'Enter a number' : (error.message ?? '');
  }

  protected join(): void {
    void submit(this.membership, {
      action: async () => {
        this.joined.set(this.#model());
      },
      // The first field with an error takes the focus: a text field opens
      // the keyboard.
      onInvalid: (field) => {
        field().errorSummary()[0]?.fieldTree().focusBoundControl();
      },
    });
  }
}
