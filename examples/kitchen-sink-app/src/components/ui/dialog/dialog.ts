import {
  type ElementRef,
  type OnDestroy,
  Component,
  ViewEncapsulation,
  computed,
  effect,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  LYNX_ELEMENTS,
  injectReturnFocus,
  registerHostElement,
} from '@blotch/angular-lynx';

import {
  type AnimationHandle,
  DURATION,
  EASING,
  SCALE,
  fadeIn,
  fadeOut,
  scaleIn,
  scaleOut,
} from '@blotch/dolan/utils/animate';
import { cn } from '@blotch/dolan/utils/cn';

@Component({
  selector: 'ui-dialog',
  imports: [LYNX_ELEMENTS],
  encapsulation: ViewEncapsulation.None,
  // The dialog's class is its panel's, inside the overlay. Angular also gives
  // the host every static attribute the app writes on <ui-dialog>, and the
  // host sits in the page's layout where the dialog is written, so a
  // `class="p-8"` padded the page there too. The host drops it.
  host: { '[attr.class]': 'null' },
  template: `
    <!-- Android's back button asks the overlay to close (requestclose),
         which closes the dialog as a tap on the backdrop does. -->
    <overlay
      [attr.visible]="overlayVisible()"
      [style]="overlayStyle()"
      (bindrequestclose)="open.set(false)"
    >
      <view #backdrop [class]="backdropClass()" (bindtap)="onBackdropTap()">
        <view
          #panel
          [class]="panelClass()"
          [accessibility-exclusive-focus]="overlayVisible()"
          (catchtap)="onPanelTap()"
        >
          <ng-content />
        </view>
      </view>
    </overlay>
  `,
})
export class UiDialog implements OnDestroy {
  readonly open = model(false);
  readonly userClass = input<string>('', { alias: 'class' });
  /**
   * Where a screen reader goes once the dialog closes, as a selector:
   * `returnFocus="#saved-notice"`. Without one, or with none on the screen
   * that matches, it goes back to the control that opened the dialog.
   */
  readonly returnFocus = input<string>();

  readonly closed = output<void>();

  protected readonly overlayVisible = signal(false);

  // Required: both are always in the template (the overlay hides with
  // display:none rather than leaving the tree), and the sequences only read
  // them from timers that start after the first render.
  readonly backdropRef = viewChild.required<ElementRef>('backdrop');
  readonly panelRef = viewChild.required<ElementRef>('panel');
  readonly #returnFocus = injectReturnFocus(this.returnFocus);
  #backdropAnim?: AnimationHandle;
  #panelAnim?: AnimationHandle;
  #hasBeenOpen = false;
  // The open and close sequences' pending timers, so ngOnDestroy can stop
  // them.
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();

  /**
   * Plays the open or close sequence whenever `open` changes. A field rather
   * than a constructor: Angular's test build keeps a function for a
   * constructor that nothing calls, which an app's coverage report would show
   * as uncovered.
   *
   * `#hasBeenOpen` prevents the close animation from running on the initial
   * effect evaluation when `open` starts as false. Without this guard, the
   * very first run would call #doClose() immediately, resulting in a no-op
   * animation that still hides the overlay and emits `closed` unexpectedly.
   */
  protected readonly openAndClose = effect(() => {
    const isOpen = this.open();
    // What's left of the other sequence would undo this one: opened again
    // while it closed, the dialog was hidden once the close ended.
    this.#stopTimers();
    if (isOpen) {
      this.#hasBeenOpen = true;
      this.#returnFocus.opened();
      this.#doOpen();
    } else if (this.#hasBeenOpen) {
      this.#doClose();
    }
  });

  /**
   * Hide the overlay with `display:none` on web where `visible` attr has no
   * effect. `width`/`height`/`top`/`left` are also web-only necessities: on
   * web `<overlay>` has no intrinsic full-screen sizing (unlike native), so
   * without them it collapses to 0x0 and nothing renders. `z-index` keeps it
   * above sibling content that would otherwise occasionally paint on top.
   */
  protected readonly overlayStyle = computed(() =>
    this.overlayVisible()
      ? 'position: fixed; overflow: visible; width: 100vw; height: 100vh; top: 0; left: 0; z-index: 999;'
      : 'position: fixed; overflow: visible; width: 100vw; height: 100vh; top: 0; left: 0; z-index: 999; display: none;',
  );

  protected readonly backdropClass = computed(() =>
    // bg-black/50 dims the backdrop. It doesn't blur: a backdrop-blur-sm here
    // blurred nothing on any platform. Lynx has no backdrop-filter, so iOS and
    // Android drop it, the Lynx Tailwind 3 preset doesn't generate the class,
    // and the build drops it from Tailwind 4's CSS for the web preview too
    // (see investigations/lynx-vs-web-differences.md). A <blur-view> blurs.
    // 24px of the screen shows at each side of the panel, as beside
    // Material's dialogs.
    cn('h-full w-full items-center px-6 flex justify-center', 'bg-black/50'),
  );

  /**
   * The panel fills the width the backdrop leaves, up to 400px on a tablet,
   * where four fifths of a narrow phone left a form little room. It's on
   * the card color, a tone above the page in the dark, with 20px corners: a
   * dialog is the roundest surface on a phone.
   */
  protected readonly panelClass = computed(() =>
    cn(
      'w-full max-w-[400px] flex-col rounded-2xl border border-border bg-card p-6 flex',
      this.userClass(),
    ),
  );

  protected onBackdropTap(): void {
    this.open.set(false);
  }

  /**
   * No-op tap handler for the panel. Its `catchtap` (rather than `bindtap`)
   * is what stops a tap on the panel at the panel, natively, so it never
   * reaches the backdrop's handler, which closes it.
   */
  protected onPanelTap(): void {}

  /**
   * The dialog can be destroyed while its open or close sequence is still
   * running, for example by an `@if` around it or a route change right after
   * closing it. The rest of the sequence then ran on the destroyed component:
   * it animated detached elements and emitted `closed` from a destroyed
   * output, which Angular warns about in dev builds (NG0953).
   */
  ngOnDestroy(): void {
    this.#stopTimers();
  }

  #stopTimers(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
  }

  /**
   * `setTimeout`, tracked so that ngOnDestroy can cancel it.
   */
  #later(callback: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      callback();
    }, ms);
    this.#timers.add(timer);
  }

  /**
   * Two-phase open: make overlay visible first (so native elements exist in
   * the tree), then animate on the next frame. See nav-drawer for the same
   * pattern — Lynx animate() requires elements to be mounted before use.
   */
  #doOpen(): void {
    this.#later(() => {
      this.overlayVisible.set(true);
      this.#later(() => this.#animateIn(), 0);
    }, 0);
  }

  /**
   * Animate out before hiding; +20ms guards against Lynx timer imprecision
   * causing elements to disappear before the animation finishes.
   */
  #doClose(): void {
    this.#later(() => {
      this.#animateOut();
      this.#later(() => {
        this.overlayVisible.set(false);
        this.#returnFocus.closed();
        this.closed.emit();
      }, DURATION.normal + 20);
    }, 0);
  }

  #animateIn(): void {
    const backdrop = this.backdropRef().nativeElement;
    const panel = this.panelRef().nativeElement;

    this.#backdropAnim?.cancel();
    this.#panelAnim?.cancel();

    // Backdrop fades in first
    this.#backdropAnim = fadeIn(backdrop, { duration: DURATION.normal });
    // Move a screen reader into the panel. It would otherwise stay on whatever
    // opened it, which is now behind the overlay. With the panel's
    // accessibility-exclusive-focus (see the template), it then can't leave
    // the panel until it closes.
    panel.invoke?.('requestAccessibilityFocus');

    // Panel scales in with gentle spring (staggered 30ms after backdrop)
    this.#later(() => {
      this.#panelAnim = scaleIn(panel, {
        duration: DURATION.slow,
        easing: EASING.springSubtle,
        fromScale: SCALE.dialogFrom,
        fromY: 10,
      });
    }, 30);
  }

  #animateOut(): void {
    const backdrop = this.backdropRef().nativeElement;
    const panel = this.panelRef().nativeElement;

    this.#backdropAnim?.cancel();
    this.#panelAnim?.cancel();

    // Panel exits with subtle scale + fade
    this.#panelAnim = scaleOut(panel, {
      duration: 180,
      easing: EASING.accelerate,
      toScale: SCALE.dialogTo,
      toY: 10,
    });

    // Backdrop fades out in parallel
    this.#backdropAnim = fadeOut(backdrop, { duration: DURATION.normal });
  }
}

/**
 * The parts are their host elements, styled through `host`: a class the app
 * writes on a part lands on its host anyway (see UiDialog), so a view or text
 * inside it styled with the same class applied it twice. The title and
 * description are text, so their hosts are `<text>` elements.
 */
@Component({
  selector: 'ui-dialog-header',
  encapsulation: ViewEncapsulation.None,
  host: { '[class]': 'containerClass()' },
  template: '<ng-content />',
})
export class UiDialogHeader {
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly containerClass = computed(() =>
    cn('flex-col gap-2 flex', this.userClass()),
  );
}

@Component({
  selector: 'ui-dialog-title',
  encapsulation: ViewEncapsulation.None,
  host: { '[class]': 'textClass()' },
  template: '<ng-content />',
})
export class UiDialogTitle {
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly textClass = computed(() =>
    cn('text-lg font-semibold text-foreground', this.userClass()),
  );
}

registerHostElement(UiDialogTitle, 'text');

@Component({
  selector: 'ui-dialog-description',
  encapsulation: ViewEncapsulation.None,
  host: { '[class]': 'textClass()' },
  template: '<ng-content />',
})
export class UiDialogDescription {
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly textClass = computed(() =>
    cn('text-sm text-muted-foreground', this.userClass()),
  );
}

registerHostElement(UiDialogDescription, 'text');

@Component({
  selector: 'ui-dialog-footer',
  encapsulation: ViewEncapsulation.None,
  host: { '[class]': 'containerClass()' },
  template: '<ng-content />',
})
export class UiDialogFooter {
  readonly userClass = input<string>('', { alias: 'class' });

  protected readonly containerClass = computed(() =>
    cn('flex-row gap-2 pt-6 flex justify-end', this.userClass()),
  );
}
