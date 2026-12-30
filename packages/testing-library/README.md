# @blotch/angular-lynx-testing-library

Testing utilities for [AngularLynx](https://github.com/Blotch-Smart-Frames/AngularLynx) apps. Renders Angular standalone components through the Lynx PAPI pipeline into a JSDOM tree, then exposes the result via [@testing-library/dom](https://testing-library.com/docs/dom-testing-library/intro) queries, which also read Lynx's `accessibility-*` attributes.

## Installation

```sh
ng generate @blotch/angular-lynx:add-testing
```

It installs this package (and Vitest and jsdom, if the project doesn't have them; `ng new` adds both) and makes sure `ng test` runs through AngularLynx's unit-test builder. To install it by hand: `npm install --save-dev @blotch/angular-lynx-testing-library`. It needs Vitest 5, the version `ng new` and the schematic install, because the `@testing-library/jest-dom` matchers it brings don't support Vitest 4.

## Setup

None. Tests run with `ng test`, whose builder (`@blotch/angular-lynx-build:unit-test`, which `ng add` sets up) loads this package's setup before the tests whenever the project has it. There is no Vitest config or setup file to write.

The setup:

- Enables Angular JIT compilation (`@angular/compiler`), for components compiled at runtime
- Installs `LynxTestingEnv` on the jsdom window
- Switches to the Lynx main thread (where PAPI functions live)
- Polyfills PAPI functions the testing environment doesn't implement (`__GetParent`, `__QuerySelector`, etc.)
- Makes `lynx.reportError` return for a warning, as Lynx does, instead of throwing it, so an `@boundary` shows its fallback with the default error handler
- Installs `@testing-library/jest-dom` matchers

`ng test` compiles the tests ahead of time, like the app, and checks templates strictly, as the Angular Language Service does: a component that uses Lynx elements imports `LYNX_ELEMENTS` from `@blotch/angular-lynx`. The examples below do.

### Without Angular CLI

Under plain Vitest, load the setup yourself and define the compile-time flags the AngularLynx runtime reads (the rsbuild plugin defines them in the app, and `ng test` sets them too):

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __DEV__: JSON.stringify(true),
    __MAIN_THREAD__: JSON.stringify(true),
    __WEB__: JSON.stringify(false),
    __PROFILE__: JSON.stringify(false),
    __ENABLE_SSR__: JSON.stringify(false),
  },
  // Angular's JIT compiler reads the metadata of legacy decorators.
  oxc: { decorator: { legacy: true } },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['@blotch/angular-lynx-testing-library/setup'],
  },
});
```

Plain Vitest compiles components just in time, so it covers less than `ng test`: a component with `templateUrl` or `styleUrl` fails `render()` with "Component 'X' is not resolved" (nothing loads its files; inline templates and styles work), `render()` can't set signal inputs, templates aren't type-checked, `providersFile` isn't read, and background functions (`backgroundFn()`) run alongside the specs rather than in a realm of their own, so a spec can pass on module state the device's background thread doesn't share (see [Single-thread model](#single-thread-model)). On Node 24, a plain `vitest` run also needs `NODE_DISABLE_COMPILE_CACHE=1`: a warm compile cache makes `render()` fail at random or crashes a worker. `ng test` sets it for you.

## API

### `render(component, options?)`

Bootstraps a standalone Angular component and returns a JSDOM container with `@testing-library/dom` queries bound to it.

```ts
import { render } from '@blotch/angular-lynx-testing-library';

const { container, getByText, queryByRole } = await render(MyComponent);
```

`render` is **async** — it `await`s Angular's `createApplication`, then bootstraps the component. The initial change detection cycle runs before the promise resolves, so the container is ready to query immediately.

**Options:**

| Option      | Type                                   | Description                                                                                                                              |
| ----------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `providers` | `(Provider \| EnvironmentProviders)[]` | Additional providers injected into the app (services, tokens, mocks), after the `providersFile` ones, so they override them.             |
| `queries`   | `Queries`                              | Custom queries to bind to `container`, next to the library's.                                                                            |
| `inputs`    | `RenderInputs<C>`                      | Values for the component's inputs, keyed by the name a template binds (an aliased input's alias). Set before the first change detection. |
| `bindings`  | `Binding[]`                            | Angular's `outputBinding()`, `twoWayBinding()` and `inputBinding()`, as `TestBed.createComponent()` takes them.                          |
| `platform`  | `FakePlatform`                         | The platform the phone reports, such as `'Android'`, until the test ends. Left out, what the test last set (or `'iOS'`).                 |

```ts
const { getByText, rerender } = await render(Greeting, {
  inputs: { name: 'Lynx' },
});

// Keeps the component and changes only the inputs passed.
await rerender({ inputs: { name: 'Angular' } });
```

`rerender({ inputs })` can change only inputs `render()` set: Angular sets them through `inputBinding()`, and a component with input bindings refuses other inputs (and `componentRef.setInput()`). Give `render()` the starting value of any input a test changes later.

`bindings` hears outputs and binds a `model()` two ways, as Angular's own APIs do. An output binding listens from creation, so it hears an output emitted in `ngOnInit`, which subscribing on `componentRef.instance` afterwards misses:

```ts
const picked: string[] = [];
await render(Picker, {
  bindings: [outputBinding<string>('picked', (label) => picked.push(label))],
});
```

`provideRenderer()` is always included — you do not need to provide it. Change detection is zoneless, Angular's default without Zone.js, as in an app.

**Return value:**

| Property     | Type                                                                                        | Description                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `container`  | `Element`                                                                                   | The JSDOM `<page>` root element. All rendered children are descendants.                                                |
| `unmount`    | `() => void`                                                                                | Destroys the Angular app.                                                                                              |
| `rerender`   | `({ inputs }) => Promise<RenderResult>` or `(component, options?) => Promise<RenderResult>` | Changes inputs `render()` set, keeping the component; or renders another component in its place.                       |
| `...queries` | —                                                                                           | Every query in [`queries`](#queries) bound to `container` (`getByText`, `getByRole`, `getByAccessibilityLabel`, etc.). |

### `renderDirective(directive, options?)`

Renders a standalone directive on a Lynx element, as Angular's `TestBed.createDirective()` does on the DOM, with no host component to write:

```ts
import { renderDirective } from '@blotch/angular-lynx-testing-library';

const { container, directiveInstance, rerender } = await renderDirective(
  Highlight,
  { tagName: 'view', inputs: { color: 'red' } },
);
const view = container.firstElementChild!;

await rerender({ inputs: { color: 'blue' } });
```

`tagName` is the element it goes on. Left out, it's the one the selector names (`text[appBold]` goes on a `<text>`); a selector that names none or several throws Angular's error. The element is the only child of the `<page>`, `container`. `inputs`, `bindings`, `providers`, `queries`, `initialURL`, `platform`, `rerender({ inputs })` and the queries work as with `render()`, and the result has `directiveInstance` and the element's `injector` instead of `componentRef`.

### `cleanup()`

Destroys the current Angular app and resets the Lynx environment. Called automatically after each test — you only need this for manual control.

```ts
import { cleanup } from '@blotch/angular-lynx-testing-library';

afterEach(cleanup);
```

Set `ATL_SKIP_AUTO_CLEANUP=true` to disable auto-cleanup.

### `waitForUpdate()`

Waits for Angular's zoneless change detection scheduler to flush pending reactive updates, then forces a synchronous CD cycle.

```ts
import { waitForUpdate } from '@blotch/angular-lynx-testing-library';

const count = signal(0);
count.set(1);
await waitForUpdate();
// DOM now reflects count = 1
```

Call this after any signal mutation that happens outside an event handler (e.g. direct `.set()` in test code).

Under `vi.useFakeTimers()`, change detection waits for the fake clock as well, so nothing renders on the real clock. `waitForUpdate()` waits on a zero-delay `setTimeout` then: start it, move the clock (`await vi.advanceTimersByTimeAsync(1)`), and await it.

### `fireEvent`

Fires Lynx events at JSDOM elements. Use the named helpers for standard Lynx events:

```ts
import { fireEvent } from '@blotch/angular-lynx-testing-library';

fireEvent.tap(element);
fireEvent.input(element, { value: 'hello' });
fireEvent.scroll(element, { scrollTop: 100 });
```

A named helper runs the handlers a device would, in the same order:

- **Touch events bubble.** A tap, long press or touch runs the element's own `(bindtap)` or `(catchtap)`, then its ancestors' on the way up to the page. So a tap on a row inside a pressable card reaches the card's `(click)`. `(capture-bind…)` and `(capture-catch…)` handlers run before them, from the page down.
- **Mouse, wheel and key events bubble too**, as Lynx sends them on desktop and web.
- **A `catch` handler stops the event** where it runs: a `(catchtap)` panel keeps a tap from reaching the backdrop behind it.
- **Other events stay on their element.** `scroll`, `input`, `layoutchange` and the rest run only the element's own handler.

`init.bubbles` overrides the event's own: `fireEvent.tap(element, { bubbles: false })` runs only the element's handler.

`init.eventType` fires at one kind of handler on the element and nothing else: `fireEvent.tap(element, { eventType: 'catchEvent' })` dispatches the DOM event `"catchEvent:tap"`, which reaches only the element's `(catchtap)`.

`init.detail` is the event's own data, as a device sends it: an `<image>`'s size once it loads, say.

```ts
fireEvent.load(image, { detail: { width: 240, height: 340 } });
```

To dispatch a raw DOM event directly:

```ts
fireEvent(element, new Event('bindEvent:tap'));
```

A `CustomEvent`'s `detail` reaches the handler too: `fireEvent(element, new CustomEvent('bindEvent:load', { detail }))`.

**Available named helpers:**

`tap` · `longtap` · `touchstart` · `touchmove` · `touchcancel` · `touchend` · `longpress` · `keydown` · `keyup` · `mousedown` · `mouseup` · `mousemove` · `mouseclick` · `mousedblclick` · `mouselongpress` · `wheel` · `scroll` · `scrollend` · `scrolltoupper` · `scrolltolower` · `contentsizechanged` · `scrolltoupperedge` · `scrolltoloweredge` · `scrolltonormalstate` · `uiappear` · `uidisappear` · `focus` · `blur` · `input` · `confirm` · `layoutchange` · `load` · `error` · `bgload` · `bgerror` · `transitionstart` · `transitionend` · `transitioncancel` · `animationend`

### `eventMap`

The full Lynx event registry. Each entry has a `defaultInit` object: `{ bubbles: true }` for the events Lynx sends up the response chain, `{}` for the rest.

```ts
import { eventMap } from '@blotch/angular-lynx-testing-library';

console.log(Object.keys(eventMap));
// ['tap', 'longtap', 'touchstart', ...]
```

### `*ByAccessibilityLabel`

Find elements by their `accessibility-label`, the text a screen reader reads on Lynx. Testing Library's `*ByLabelText` reads `<label>` and `aria-*` attributes, which Lynx elements don't have.

```ts
const { getByAccessibilityLabel } = await render(Toolbar);

fireEvent.tap(getByAccessibilityLabel('Close'));
```

They come in Testing Library's six variants (`getBy`, `getAllBy`, `queryBy`, `queryAllBy`, `findBy`, `findAllBy`) and take its TextMatch (a string, RegExp or function) and MatcherOptions (`exact`, `normalizer`).

### `*ByRole`

Testing Library's `*ByRole`, reading Lynx's accessibility attributes as a screen reader does. Elements Testing Library gives a role still match, such as an `<input>` as a `textbox`.

```ts
const { getByRole } = await render(Toolbar);

fireEvent.tap(getByRole('button', { name: 'Save' }));
expect(getByRole('button', { name: 'Week', selected: true })).toBeTruthy();
```

| `accessibility-traits` | Role        |
| ---------------------- | ----------- |
| `button`               | `button`    |
| `link`                 | `link`      |
| `image`                | `img`       |
| `header`               | `heading`   |
| `search`               | `searchbox` |
| `adjustable`           | `slider`    |
| `tabbar`               | `tablist`   |

- **Role**: from each trait in the table. An `<image>` is an `img` unless it sets `accessibility-traits`. `accessibility-heading` adds `heading`, and an `accessibility-role-description` of `button`, `switch`, `checkbox`, `image` or `progressbar` adds that role (`image` is `img`), as Android reads them.
- **Reachable**: a screen reader reaches `<text>`, `<image>`, and other elements with `accessibility-element="true"`, outside `accessibility-elements-hidden`. A `tabbar` is read from the container around the tabs, so it needs no `accessibility-element`. Others match only with `hidden: true`.
- **`name`**: the `accessibility-label`, or a `<text>`'s own text. A `<view>` gets no name from the text inside it, since iOS doesn't read it. An `accessibility-status` comes first, as iOS and Android read it: `'Unread, Inbox'`.
- **`selected`**: the `selected` trait, as in `accessibility-traits="button,selected"`, which an active `routerLinkActive` element gets, and which `[lynxAccessibilityTraits]="{ selected: true }"` adds. iOS reads a comma-separated list. Android reads one trait (`button` or `image`) and treats a list as `none`.
- **`value: { text }`**: the `accessibility-value`.
- **Other ARIA states** (`checked`, `pressed`, `expanded`, `level`, …) have no Lynx attribute, so Lynx elements never match them, a `switch` or `checkbox` from a role description included.

### `screen`, `within()` and `getQueriesForElement()`

Testing Library's, with the queries above: `screen` binds every query to `document.body`, and `within(element)` binds them to `element`. `getQueriesForElement` is `within`.

### `queries`

Every query, unbound (each takes the container first). Spread it into your own queries to keep them next to these. Each query is also exported on its own, such as `getByAccessibilityLabel(container, 'Close')`.

### Fakes for the phone

The setup fakes the native module behind each device service, so a spec decides what the phone does: go offline, tap an NFC tag, refuse a permission, pay.

```ts
import {
  render,
  screen,
  setOnline,
  waitForUpdate,
} from '@blotch/angular-lynx-testing-library';

await render(Orders);
setOnline(false);
await waitForUpdate();

expect(screen.getByText('You are offline')).toBeInTheDocument();
```

Each service's fakes, and what a test starts with, are in [Device fakes](https://angularlynx.js.org/api/testing-library/fakes/).

## Usage

### Rendering a component

```ts
import { Component } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { render } from '@blotch/angular-lynx-testing-library';

@Component({
  selector: 'greeting',
  imports: [LYNX_ELEMENTS],
  template: `<text>Hello, {{ name }}!</text>`,
})
class GreetingComponent {
  name = 'Lynx';
}

it('renders the greeting', async () => {
  const { container } = await render(GreetingComponent);
  expect(container.querySelector('text')!.textContent).toBe('Hello, Lynx!');
});
```

### Injecting providers

```ts
import { Component, InjectionToken, inject } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { render } from '@blotch/angular-lynx-testing-library';

const GREETING = new InjectionToken<string>('GREETING');

@Component({
  selector: 'test-greeting',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ greeting() }}</text>`,
})
class GreetingComponent {
  greeting = inject(GREETING);
}

it('uses the injected value', async () => {
  const { container } = await render(GreetingComponent, {
    providers: [{ provide: GREETING, useValue: 'Hola' }],
  });
  expect(container.querySelector('text')!.textContent).toBe('Hola');
});
```

### Providers every spec needs

Providers the whole app needs, such as its `provideIcons()`, go in a file that the test target names as `providersFile` in `angular.json`. `ng test` gives them to every `render()`, as it gives them to every `TestBed` test, ahead of the spec's own `providers`:

```jsonc
// angular.json, the test target
"options": {
  "providersFile": "src/test-providers.ts"
}
```

```ts
// src/test-providers.ts
import { provideAppIcons } from './app/icons';

export default [provideAppIcons()];
```

`render()` reads them from TestBed's test environment, which Angular's unit-test builder sets up with them, and leaves out `BrowserTestingModule` and `BrowserModule`, even when a module of the environment imports one (as `BrowserDynamicTestingModule` does): their DOM renderer and `ErrorHandler` would replace Lynx's. Under plain Vitest, a setup file that calls `getTestBed().initTestEnvironment()` with a module of providers does the same.

### Reactive signals

Define the signal outside the component so both the component and the test can access it:

```ts
import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { render, waitForUpdate } from '@blotch/angular-lynx-testing-library';

const count = signal(0);

@Component({
  selector: 'test-counter',
  imports: [LYNX_ELEMENTS],
  template: `<text>{{ count() }}</text>`,
})
class CounterComponent {
  count = count;
}

it('updates when the signal changes', async () => {
  const { container } = await render(CounterComponent);
  expect(container.querySelector('text')!.textContent).toBe('0');

  count.set(42);
  await waitForUpdate();

  expect(container.querySelector('text')!.textContent).toBe('42');
});
```

### Handling events

AngularLynx event bindings use Lynx prefixes: `(bindtap)`, `(catchtap)`, `(bindinput)`, etc.

```ts
import { Component, signal } from '@angular/core';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import {
  render,
  fireEvent,
  waitForUpdate,
} from '@blotch/angular-lynx-testing-library';

@Component({
  selector: 'test-button',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="increment()">
      <text>{{ count() }}</text>
    </view>
  `,
})
class ButtonComponent {
  count = signal(0);
  increment() {
    this.count.update((n) => n + 1);
  }
}

it('increments on tap', async () => {
  const { container } = await render(ButtonComponent);

  fireEvent.tap(container.querySelector('view')!);
  await waitForUpdate();

  expect(container.querySelector('text')!.textContent).toBe('1');
});
```

### Control flow — `@if`

```ts
it('shows content conditionally', async () => {
  const visible = signal(true);

  @Component({
    selector: 'test-if',
    imports: [LYNX_ELEMENTS],
    template: `@if (visible()) {
      <text>Hello</text>
    }`,
  })
  class IfComponent {
    visible = visible;
  }

  const { container } = await render(IfComponent);
  expect(container.querySelector('text')).not.toBeNull();

  visible.set(false);
  await waitForUpdate();
  expect(container.querySelector('text')).toBeNull();
});
```

### Control flow — `@for`

```ts
it('renders a dynamic list', async () => {
  const items = signal(['A', 'B', 'C']);

  @Component({
    selector: 'test-for',
    imports: [LYNX_ELEMENTS],
    template: `@for (item of items(); track item) {
      <text>{{ item }}</text>
    }`,
  })
  class ListComponent {
    items = items;
  }

  const { container } = await render(ListComponent);
  expect(container.querySelectorAll('text').length).toBe(3);

  items.set(['A', 'B', 'C', 'D']);
  await waitForUpdate();
  expect(container.querySelectorAll('text').length).toBe(4);
});
```

## Architecture notes

### Single-thread model

AngularLynx runs **entirely on the Lynx main thread** (`__MAIN_THREAD__ = true`). This differs from React Lynx and Vue Lynx, which split rendering across two threads:

| Library         | Thread model                                                     |
| --------------- | ---------------------------------------------------------------- |
| React Lynx      | Dual: background thread runs React, main thread applies PAPI ops |
| Vue Lynx        | Dual: background thread runs Vue, main thread applies PAPI ops   |
| **AngularLynx** | **Single: Angular renderer calls PAPI directly on main thread**  |

In tests, this means Angular stays on the main thread, where PAPI functions (`__CreatePage`, `__CreateView`, etc.) are always available. The environment switches to the background thread only to answer a call AngularLynx sends there, such as `LynxLocalStorage`'s, and switches straight back.

Under `ng test`, the app's background functions (module-level `backgroundFn()`s) run in a realm of their own (issue #1276). The unit-test builder compiles the files the background thread loads into a script, as the app's background entry loads them, with the app's entry (angular.json's `browser`) marked as the app's build marks it, so a call waits for a `main.ts` that defines a background function only until it bootstraps (issue #1521), and tags the specs' calls with the IDs the device uses; `setup.ts` runs that script in a `vm` context holding only the environment's background-thread globals, plus the host's timers and `fetch` (`background-realm.ts`); the script starts with the build plugin's `polyfills.js` and then the build target's `polyfills` (after `@angular/localize/init` when the project sets a source locale and they don't load it), as the background thread's does. Angular's test build leaves packages for Vitest to import from `node_modules`, unbundled, where the specs' bundles can't tag their calls, so the builder also writes a tagged copy of each package module the script loads, and Node module hooks that load it in the module's place, which `setup.ts` registers once a worker (`registerPackageHooks()`). The runtime hands the realm each call to a function it loaded, and runs any other one, such as a spec's own or one in a package Vitest inlines (where the hooks don't apply), on the environment's background thread. So a file the background thread can't load fails the call, as on a device, and each function sees the background thread's copy of its module. Under plain Vitest, nothing builds the realm, and every background function runs alongside the specs.

### The render pipeline

```
render(Component)
  └─ bootstrapApplication(Component, {
       provideRenderer(),
       ...TestBed's environment providers (providersFile),
       ...providers
     })
       └─ LynxDocument.createRootElement()
            └─ __CreatePage()  →  <page> appended to document.body
       └─ Angular renders component tree
            └─ __CreateView / __CreateText / …  →  JSDOM children
       └─ LynxRendererFactory2.end()
            └─ __FlushElementTree()  (no-op in tests)
  └─ appRef.tick()  →  force synchronous CD
  └─ return { container: elementTree.root, ...queries }
```

### Event dispatch

AngularLynx registers event handlers via `__AddEvent(element, eventType, eventName, { type: 'worklet', value: callback })`. The testing environment stores this as a DOM event listener under the key `"${eventType}:${eventName}"` (e.g. `"bindEvent:tap"`).

`fireEvent.tap(el)` walks Lynx's event response chain, from the page down to `el` and back up, and calls each element's listener for the kind of handler it has, stopping at a `catch` one. The listener calls `runWorklet(callback, [event])` which invokes the Angular handler directly on the main thread. One bubbling `"bindEvent:tap"` DOM event wouldn't do: it would pass a `(catchtap)` ancestor's `"catchEvent:tap"` listener by and run the handlers above it.

Template binding → PAPI registration → DOM listener key:

| Template       | Listener key       |
| -------------- | ------------------ |
| `(bindtap)`    | `bindEvent:tap`    |
| `(catchtap)`   | `catchEvent:tap`   |
| `(bindinput)`  | `bindEvent:input`  |
| `(bindscroll)` | `bindEvent:scroll` |

## Comparison with React/Vue Lynx testing libraries

| Feature                 | React Lynx              | Vue Lynx          | AngularLynx             |
| ----------------------- | ----------------------- | ----------------- | ----------------------- |
| `render()` return       | Sync                    | Sync              | **Async**               |
| Thread model            | Dual (BG+MT)            | Dual (BG+MT)      | **Main only**           |
| Auto-cleanup env var    | `PTL_SKIP_AUTO_CLEANUP` | —                 | `ATL_SKIP_AUTO_CLEANUP` |
| `renderHook()`          | ✓                       | —                 | —                       |
| Snapshot serializer     | ✓ (RefProxy)            | —                 | —                       |
| Vitest plugin           | ✓                       | —                 | — (`ng test` sets up)   |
| Named fireEvent helpers | 30+                     | 16                | 37                      |
| Thread-aware fireEvent  | ✓                       | ✓                 | — (single thread)       |
| Async state helper      | `waitSchedule()`        | `waitForUpdate()` | `waitForUpdate()`       |
