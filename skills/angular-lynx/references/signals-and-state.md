# Signals & State Management

## Why Signals

AngularLynx apps are zoneless, Angular's default without Zone.js — Zone.js is not available. All change detection is signal-driven. When a signal's value changes, Angular automatically updates the template bindings that read it.

## Core Patterns

### Component State

```typescript
@Component({
  template: `
    <view (bindtap)="toggle()">
      <text>Count: {{ count() }}</text>
    </view>
    @if (showDetails()) {
      <text>Details visible</text>
    }
  `,
  imports: [LYNX_ELEMENTS],
})
export class CounterComponent {
  count = signal(0);
  showDetails = signal(false);

  toggle(): void {
    this.count.update((n) => n + 1);
    this.showDetails.update((v) => !v);
  }
}
```

### Derived State

```typescript
items = signal<Item[]>([]);
selectedId = signal<number | null>(null);
selectedItem = computed(() =>
  this.items().find((i) => i.id === this.selectedId()),
);
itemCount = computed(() => this.items().length);
```

### Linked State

```typescript
// linkedSignal resets when the source changes
page = signal(1);
offset = linkedSignal(() => (this.page() - 1) * 10);
```

### Side Effects

```typescript
constructor() {
  effect(() => {
    const item = this.selectedItem();
    if (item) {
      this.logger.log('Selected:', item.name);
    }
  });
}
```

## Control Flow

Use Angular's built-in control flow with signals:

```html
@if (isLoading()) {
<text>Loading...</text>
} @else if (error()) {
<text class="error">{{ error() }}</text>
} @else {
<view class="content">
  @for (item of items(); track item.id) {
  <view class="item">
    <text>{{ item.name }}</text>
  </view>
  }
</view>
}
```

Every `@defer` trigger works. The ones that watch an element use the placeholder's single root element, or the one a template reference names (`on interaction(more)`):

- **`on interaction`** fires on a tap on it, or on anything inside it.
- **`on hover`** fires when a finger touches it, as a phone's browser fires it for a tap (the mouse moving over it, in the web preview).
- **`on viewport`** fires when it first comes on screen, through `IntersectionObserver` (see Coming into view in events-and-interactions.md). Give it a size: an element with no width or height never counts as on screen. `on viewport({ scrollMargin: '300px' })` fires while it's still 300px from scrolling into view in its `<scroll-view>` or `<list>`; `rootMargin` grows only the screen, which the scroll-view still clips. `threshold` and `trigger` (the element to watch) work too; `root` isn't allowed.

By default the deferred code is in the main bundle, so `prefetch` gains nothing; with lazy bundles (`experimental_isLazyBundle`, see build-configuration.md) it starts the download early. In a spec, `fireEvent.tap()`, `fireEvent.touchstart(el, { changedTouches: [{ identifier: 0 }] })` and `fireEvent.uiappear()` on the placeholder fire the three.

## Event Handler Patterns

```typescript
// Handlers set signals directly, whether the change is text or structure
onInput({ detail }: LynxEvent<InputDetail>) {
  this.inputValue.set(detail.value);
}

// An @if that adds or removes elements is fine too: no setTimeout needed
togglePanel(): void {
  this.showPanel.update(v => !v);
}
```

## Service State

Angular 22's `@Service()` (what `ng generate service` writes) makes a singleton, as `@Injectable({ providedIn: 'root' })` did. `ng generate @angular/core:service` migrates the old decorator. A class that's only ever provided by hand (a component's `providers`, a `useClass`) and never injected from the root is `@Service({ autoProvided: false })`; one that a component overrides but the rest of the app still injects keeps `@Service()`. State the service exposes is a read-only signal (`asReadonly()`), so only the service sets it.

```typescript
@Service()
export class AppState {
  readonly #currentUser = signal<User | null>(null);
  readonly currentUser = this.#currentUser.asReadonly();
  readonly isAuthenticated = computed(() => this.#currentUser() !== null);

  signIn(user: User): void {
    this.#currentUser.set(user);
  }
}

@Component({/* ... */})
export class HeaderComponent {
  #state = inject(AppState);
  user = this.#state.currentUser;
  isAuth = this.#state.isAuthenticated;
}
```
