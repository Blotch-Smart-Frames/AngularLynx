import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { UiBadge } from '../../components/ui/badge';
import { UiButton } from '../../components/ui/button';
import {
  UiCard,
  UiCardContent,
  UiCardDescription,
  UiCardHeader,
  UiCardTitle,
} from '../../components/ui/card';
import { UiIcon } from '../../components/ui/icon';
import { UiSeparator } from '../../components/ui/separator';
import { UiSpinner } from '../../components/ui/spinner';
import { DemoScreen } from '../demo-screen/demo-screen';
import { ScreenHost } from '../screen-host';
import { Heavy } from './heavy';

/** The three states a @defer block moves through, in order. */
type Stage = 'placeholder' | 'loading' | 'loaded';

/**
 * How long the manual card sits in its @loading state on the FIRST load.
 *
 * The live stepper can't hook @defer's internal lifecycle (it exposes no output
 * to bind to), so we mirror the timing ourselves. This MUST stay in sync with
 * the `@loading (minimum 900ms)` literal in the template below — the loading
 * block shows for at least that long, so we flip the stepper to "loaded" after
 * the same window. Nothing downloads on Lynx, so without `minimum` the loading
 * state would barely show. On later loads Angular has already loaded the code
 * and there is no loading phase, so we skip this wait entirely (see
 * showManual).
 */
const MANUAL_LOADING_MS = 900;

/**
 * Defer demo — showcases Angular's @defer control-flow block on Lynx.
 *
 * The screen tells one story in four cards: explain the lifecycle, let you
 * drive it by hand, show it firing automatically, then show it firing from
 * the trigger element itself.
 *
 *  1. Lifecycle — the placeholder → loading → loaded states, and the core idea
 *     (@defer waits for a trigger before creating the component's views; on
 *     Lynx its code is already in the bundle, so nothing is downloaded).
 *  2. Manual (`when`) — the interactive centerpiece. A live stepper tracks the
 *     current state as you Load and Reset. Resetting re-shows the placeholder,
 *     but Angular has already loaded the code, so the second load skips
 *     loading entirely.
 *  3. Automatic (`on timer` / `on idle`) — two compact rows that load with no
 *     interaction, rendering the very same component.
 *  4. Element triggers (`on interaction` / `on hover` / `on viewport`) — each
 *     placeholder is its trigger: a tap, a finger touching it (a phone has no
 *     mouse to hover with; the runtime makes the mouse events Angular listens
 *     for from the touch) and scrolling it on screen.
 *
 * `on idle` works because Angular backs it with requestIdleCallback falling
 * back to setTimeout, and Lynx has setTimeout.
 *
 * `Heavy` is imported normally (not lazily) here on purpose: because it is
 * referenced *only* inside @defer blocks, Angular's compiler is what turns it
 * into a dynamic import(). See heavy.ts.
 */
@Component({
  selector: 'app-defer-demo',
  hostDirectives: [ScreenHost],
  imports: [
    LYNX_ELEMENTS,
    DemoScreen,
    Heavy,
    UiCard,
    UiCardHeader,
    UiCardTitle,
    UiCardDescription,
    UiCardContent,
    UiBadge,
    UiButton,
    UiIcon,
    UiSeparator,
    UiSpinner,
  ],
  template: `
    <app-demo-screen
      heading="Defer"
      category="Platform"
      description="@defer waits for a trigger before it creates a component. On Lynx the code is already in the bundle, so only creating its views is deferred."
    >
      <!-- ── 1. The lifecycle: concept + the three states ── -->
      <ui-card class="w-full">
        <ui-card-header class="gap-1 p-4">
          <view class="flex-row items-center gap-2 flex">
            <ui-icon name="info" size="sm" />
            <ui-card-title class="text-lg">The lifecycle</ui-card-title>
          </view>
          <ui-card-description>
            A deferred block moves through three states. The component's code is
            already in the bundle, so nothing downloads: &#64;defer saves the
            work of creating its views until a trigger fires.
          </ui-card-description>
        </ui-card-header>
        <ui-card-content class="flex-col gap-3 p-4 pt-0 flex">
          <view class="flex-row items-center gap-3 flex">
            <view
              class="h-8 w-8 items-center rounded-full bg-muted flex justify-center"
            >
              <ui-icon name="circle" size="sm" />
            </view>
            <view class="flex-1 flex-col flex">
              <text class="text-sm font-medium text-foreground"
                >&#64;placeholder
              </text>
              <text class="text-xs text-muted-foreground">
                Shown until the trigger fires
              </text>
            </view>
          </view>
          <view class="flex-row items-center gap-3 flex">
            <view
              class="h-8 w-8 items-center rounded-full bg-muted flex justify-center"
            >
              <ui-icon name="loader" size="sm" />
            </view>
            <view class="flex-1 flex-col flex">
              <text class="text-sm font-medium text-foreground"
                >&#64;loading
              </text>
              <text class="text-xs text-muted-foreground">
                While Angular loads the code, which is brief on Lynx
              </text>
            </view>
          </view>
          <view class="flex-row items-center gap-3 flex">
            <view
              class="h-8 w-8 items-center rounded-full bg-green-500 flex justify-center"
            >
              <ui-icon name="check" size="sm" color="#ffffff" />
            </view>
            <view class="flex-1 flex-col flex">
              <text class="text-sm font-medium text-foreground">loaded</text>
              <text class="text-xs text-muted-foreground">
                The real component, now on screen
              </text>
            </view>
          </view>
        </ui-card-content>
      </ui-card>

      <!-- ── 2. Manual (when): the interactive centerpiece ── -->
      <ui-card class="w-full">
        <ui-card-header class="gap-1 p-4">
          <view class="flex-row items-center flex justify-between">
            <view class="flex-row items-center gap-2 flex">
              <ui-icon name="plus" size="sm" />
              <ui-card-title class="text-lg">Manual trigger</ui-card-title>
            </view>
            <ui-badge variant="outline" [animated]="false">when</ui-badge>
          </view>
          <ui-card-description>
            Renders only after a signal you control flips true. Reset it and the
            placeholder returns, but the code is already loaded, so the second
            load skips the loading state.
          </ui-card-description>
        </ui-card-header>
        <ui-card-content class="flex-col gap-4 p-4 pt-0 flex">
          <!-- Live stepper: highlights the state the block is currently in. -->
          <view class="flex-row items-center gap-2 flex">
            @for (step of steps; track step.key) {
              <view [class]="chipClass(step.key)">
                <text [class]="chipTextClass(step.key)">{{ step.label }}</text>
              </view>
              @if (!$last) {
                <ui-icon name="chevron-right" size="xs" />
              }
            }
          </view>

          @defer (when deferManual()) {
            <app-heavy label="manually" />
          } @placeholder {
            <view
              class="flex-col items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-4 flex"
            >
              <view
                class="h-12 w-12 items-center rounded-full bg-background flex justify-center"
              >
                <ui-icon name="plus" size="md" />
              </view>
              <view class="flex-col items-center gap-1 flex">
                <text class="text-sm font-medium text-foreground">
                  Not loaded yet
                </text>
                <text class="text-xs text-muted-foreground">
                  Tap "Load widget" to render it
                </text>
              </view>
            </view>
          } @loading (minimum 900ms) {
            <view
              class="flex-col items-center gap-3 rounded-lg border border-border bg-muted p-4 flex"
            >
              <ui-spinner size="md" />
              <text class="text-sm text-muted-foreground"> Loading… </text>
            </view>
          } @error {
            <view
              class="flex-row items-center gap-2 rounded-lg border border-destructive bg-destructive-subtle p-4 flex"
            >
              <ui-icon name="alert-triangle" size="sm" />
              <text class="text-sm text-destructive">Failed to load</text>
            </view>
          }

          @if (deferManual()) {
            <ui-button
              class="self-start"
              variant="outline"
              size="sm"
              (pressed)="resetManual()"
            >
              Reset
            </ui-button>
          } @else {
            <ui-button class="self-start" size="sm" (pressed)="showManual()">
              Load widget
            </ui-button>
          }
        </ui-card-content>
      </ui-card>

      <!-- ── 3. Automatic (timer / idle): two compact rows, same component ── -->
      <ui-card class="w-full">
        <ui-card-header class="gap-1 p-4">
          <view class="flex-row items-center gap-2 flex">
            <ui-icon name="loader" size="sm" />
            <ui-card-title class="text-lg">Automatic triggers</ui-card-title>
          </view>
          <ui-card-description>
            Some triggers need no interaction — they fire on their own. Both
            render the same component as the manual demo above.
          </ui-card-description>
        </ui-card-header>
        <ui-card-content class="flex-col gap-4 p-4 pt-0 flex">
          <!-- on timer: auto-loads a fixed delay after the block renders. -->
          <view class="flex-col gap-2 flex">
            <view class="flex-row items-center flex justify-between">
              <view class="flex-row items-center gap-2 flex">
                <ui-icon name="loader" size="sm" />
                <text class="text-sm font-medium text-foreground">Timer</text>
              </view>
              <ui-badge variant="outline" [animated]="false">
                on timer(3s)
              </ui-badge>
            </view>
            @defer (on timer(3000ms)) {
              <app-heavy [compact]="true" label="on timer" />
            } @placeholder {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-3 flex"
              >
                <ui-icon name="loader" size="sm" />
                <text class="text-sm text-muted-foreground">
                  Auto-loads 3s after render…
                </text>
              </view>
            } @loading {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-border bg-muted p-3 flex"
              >
                <ui-spinner size="sm" />
                <text class="text-sm text-muted-foreground"> Loading… </text>
              </view>
            }
          </view>

          <ui-separator />

          <!-- on idle: loads on the next idle frame — ideal for below-the-fold.
               The (500ms) is how long it waits at most: a busy app loads it
               then anyway. -->
          <view class="flex-col gap-2 flex">
            <view class="flex-row items-center flex justify-between">
              <view class="flex-row items-center gap-2 flex">
                <ui-icon name="ellipsis" size="sm" />
                <text class="text-sm font-medium text-foreground">Idle</text>
              </view>
              <ui-badge variant="outline" [animated]="false"
                >on idle(500ms)</ui-badge
              >
            </view>
            @defer (on idle(500ms)) {
              <app-heavy [compact]="true" label="on idle" />
            } @placeholder {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-3 flex"
              >
                <ui-icon name="ellipsis" size="sm" />
                <text class="text-sm text-muted-foreground">
                  Waits for an idle frame…
                </text>
              </view>
            } @loading {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-border bg-muted p-3 flex"
              >
                <ui-spinner size="sm" />
                <text class="text-sm text-muted-foreground"> Loading… </text>
              </view>
            }
          </view>
        </ui-card-content>
      </ui-card>

      <!-- ── 4. Element triggers: the placeholder is the trigger ── -->
      <ui-card class="w-full">
        <ui-card-header class="gap-1 p-4">
          <view class="flex-row items-center gap-2 flex">
            <ui-icon name="hand" size="sm" />
            <ui-card-title class="text-lg">Element triggers</ui-card-title>
          </view>
          <ui-card-description>
            These watch the placeholder itself: a tap, a finger touching it, or
            scrolling it on screen.
          </ui-card-description>
        </ui-card-header>
        <ui-card-content class="flex-col gap-4 p-4 pt-0 flex">
          <!-- on interaction: a tap on the placeholder, or anything in it. -->
          <view class="flex-col gap-2 flex">
            <view class="flex-row items-center flex justify-between">
              <view class="flex-row items-center gap-2 flex">
                <ui-icon name="hand" size="sm" />
                <text class="text-sm font-medium text-foreground">Tap</text>
              </view>
              <ui-badge variant="outline" [animated]="false">
                on interaction
              </ui-badge>
            </view>
            @defer (on interaction) {
              <app-heavy [compact]="true" label="on interaction" />
            } @placeholder {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-3 flex"
              >
                <ui-icon name="hand" size="sm" />
                <text class="text-sm text-muted-foreground">
                  Tap here to load
                </text>
              </view>
            }
          </view>

          <ui-separator />

          <!-- on hover: a finger touching the placeholder, before it lifts. -->
          <view class="flex-col gap-2 flex">
            <view class="flex-row items-center flex justify-between">
              <view class="flex-row items-center gap-2 flex">
                <ui-icon name="eye" size="sm" />
                <text class="text-sm font-medium text-foreground">Touch</text>
              </view>
              <ui-badge variant="outline" [animated]="false">on hover</ui-badge>
            </view>
            @defer (on hover) {
              <app-heavy [compact]="true" label="on hover" />
            } @placeholder {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-3 flex"
              >
                <ui-icon name="eye" size="sm" />
                <text class="text-sm text-muted-foreground">
                  Touch here, or hover with a mouse
                </text>
              </view>
            }
          </view>

          <ui-separator />

          <!-- on viewport: the placeholder coming on screen. -->
          <view class="flex-col gap-2 flex">
            <view class="flex-row items-center flex justify-between">
              <view class="flex-row items-center gap-2 flex">
                <ui-icon name="arrow-down" size="sm" />
                <text class="text-sm font-medium text-foreground">Scroll</text>
              </view>
              <ui-badge variant="outline" [animated]="false">
                on viewport
              </ui-badge>
            </view>
            @defer (on viewport) {
              <app-heavy [compact]="true" label="on viewport" />
            } @placeholder {
              <view
                class="flex-row items-center gap-3 rounded-lg border border-dashed border-border bg-muted p-3 flex"
              >
                <ui-icon name="arrow-down" size="sm" />
                <text class="text-sm text-muted-foreground">
                  Loads once it's on screen
                </text>
              </view>
            }
          </view>
        </ui-card-content>
      </ui-card>
    </app-demo-screen>
  `,
})
export class DeferDemo {
  /** Drives the `@defer (when …)` block in the manual-trigger card. */
  readonly deferManual = signal(false);

  /** Current lifecycle state, mirrored for the live stepper. */
  readonly stage = signal<Stage>('placeholder');

  /**
   * Whether the deferred code has been loaded once this session. After the
   * first load Angular keeps it, so re-showing the block skips the loading
   * phase — we track that to keep the stepper honest.
   */
  #codeLoaded = false;

  /** Ordered steps rendered by the live stepper. */
  protected readonly steps: readonly { key: Stage; label: string }[] = [
    { key: 'placeholder', label: 'Placeholder' },
    { key: 'loading', label: 'Loading' },
    { key: 'loaded', label: 'Loaded' },
  ];

  showManual(): void {
    this.deferManual.set(true);
    if (this.#codeLoaded) {
      // Code already loaded — Angular renders the component immediately
      // with no @loading phase, so the stepper jumps straight to loaded.
      this.stage.set('loaded');
    } else {
      this.stage.set('loading');
      setTimeout(() => {
        this.#codeLoaded = true;
        this.stage.set('loaded');
      }, MANUAL_LOADING_MS);
    }
  }

  resetManual(): void {
    this.deferManual.set(false);
    this.stage.set('placeholder');
  }

  /**
   * 'done' (a past state), 'active' (current), or 'todo' (a future state).
   */
  #stepStatus(step: Stage): 'done' | 'active' | 'todo' {
    const order: Stage[] = ['placeholder', 'loading', 'loaded'];
    const current = order.indexOf(this.stage());
    const index = order.indexOf(step);
    return index < current ? 'done' : index === current ? 'active' : 'todo';
  }

  protected chipClass(step: Stage): string {
    const status = this.#stepStatus(step);
    const bg =
      status === 'active'
        ? 'bg-primary'
        : status === 'done'
          ? 'bg-secondary'
          : 'bg-muted';
    return `items-center rounded-full px-3 py-1 flex ${bg}`;
  }

  protected chipTextClass(step: Stage): string {
    const status = this.#stepStatus(step);
    const color =
      status === 'active'
        ? 'text-primary-foreground'
        : status === 'done'
          ? 'text-secondary-foreground'
          : 'text-muted-foreground';
    return `text-xs font-medium ${color}`;
  }
}
