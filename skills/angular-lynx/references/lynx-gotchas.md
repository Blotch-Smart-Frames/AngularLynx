# Lynx Platform Gotchas

Curated list of Lynx-vs-web differences that cause bugs. Organized by severity.

## Critical (Will Crash or Break Your App)

### Zone.js incompatibility

Zone.js depends on browser globals that don't exist in Lynx. Using it crashes at bootstrap. **Fix:** Leave out `zone.js` and `provideZoneChangeDetection()`: without them, Angular is zoneless by default, and needs no `provideZonelessChangeDetection()`.

`NgZone` still injects, as in any zoneless Angular app: Angular provides a no-op zone, so `run()` and `runOutsideAngular()` just call the function. Its `onStable` never emits, so code that waits on it, or that sets a plain field in a timer or promise and expects the view to update, needs a signal or `markForCheck()` instead.

### `AbortController` / `queueMicrotask` missing

Angular Router v21+ and the zoneless scheduler use these internally. Without polyfills, navigation silently dies. **Fix:** The build polyfills both automatically.

### Timer APIs not on `globalThis`

`setTimeout`/`setInterval`/`requestAnimationFrame` live on the `lynx` object, not `globalThis`. Without polyfills, Angular's scheduler never fires. Lynx's own also throw for a delay that isn't a number (RxJS reports a subscriber's error with `setTimeout(handler, undefined)`) and drop the arguments after the delay. **Fix:** Runtime polyfills these automatically, and on the main thread they take any delay and pass the arguments as a browser's do.

### `\p{…}` in a regex literal

The build compiles the main thread's script to bytecode, and that compiler rejects every Unicode property escape in a regex literal (`/\p{L}/u`, `/[\p{P}\p{Z}]/u`, `/\p{Script=Latin}/u`): `Compile error: main-thread.js exception: SyntaxError: invalid escape sequence in regular expression`. **Fix:** The build writes each escape out as the characters it matches, in the app's own code and in its packages' JavaScript in `node_modules` alike. A package's file is only rewritten if it has one. A pattern built from a string at run time, `new RegExp('\\p{L}', 'u')`, can't be written out, and the engine throws the same `SyntaxError` on the device: on Android on both threads, and on iOS on the main thread (its background thread untested). One built as a main-thread module loads blanks the app. Write a fixed pattern as a literal. For one built at run time, take the escape from a literal's `source`, which the build has written out: `new RegExp(/\p{L}/u.source + suffix, 'u')`. The build warns about a string pattern it can read (a string, a template, strings joined with `+`, or a `const` holding one, given to `RegExp` with the `u` flag), naming the file, the threads and the fix, the app's code or a package's; `"scriptChecks": "error"` fails the build instead (see [build-configuration.md](build-configuration.md)). A string kept in another module is reported only where that module exports it as a `const` of its own (`export const NAME = '…'`), as one that may reach `RegExp`. One inside an object or array, one exported from CommonJS, and a pattern assembled from data at run time aren't seen, so the check isn't full cover.

---

## Layout

### Default display is `linear`, not `block`

Lynx has no flow layout. Default is `linear` (like Android LinearLayout). Only `linear`, `flex`, `grid`, `relative`, `none` are supported.

`display: block` would lay out as a `flex` row on Lynx, so AngularLynx turns it into `linear`: the build in stylesheets, the runtime in inline styles. `inline` and `inline-block` become `linear` too, and `inline-flex` and `inline-grid` become `flex` and `grid`. A test that reads the style back sees the Lynx value: after `[style.display]="'block'"`, `element.style.display` is `'linear'`. A value from a `var()` (`display: var(--d)`) isn't rewritten.

### `scroll-view` requires explicit height

Without `height: 100vh` or a flex constraint, scroll-view expands to fit content and never scrolls.

### `overflow: scroll`/`auto` don't work on `<view>`

Only `<scroll-view>` and `<list>` can scroll. `overflow` only supports `visible` and `hidden`.

### `position: fixed` = absolute relative to root

Does NOT stay fixed during scroll. Lynx lifts a fixed view to the page root, above the page, and hit-tests it like any other view, so it's also how to float a panel that leaves the rest of the screen usable (see "`<overlay>` takes every touch, unless `events-pass-through` is on").

### `position: sticky` only works in `<scroll-view>`

Has no effect in other contexts, such as a `<list>`. Inside a `<scroll-view>` it works on the scroll view's own children and on elements nested deeper, such as a section's header inside the section's view.

A sticky element gets `z-index: 1` when it sets no `z-index`: the build adds it to the stylesheet rule, and the runtime to an inline style. Without it, Android drew nothing after a nested sticky element in the same parent. On native, scroll views and list items also get `z-index: 0` from a type selector, which makes them stacking contexts so the sticky element stays in its scroll view. A `z-index` inside a scroll view or list item therefore can't lift a child over what's outside it: use an `<overlay>` for that. Any class beats that rule. To give a sticky element your own `z-index`, set it in the same rule as `position: sticky`, or inline: one in another rule can lose to the build's.

### No margin collapsing

Two siblings with `margin-bottom: 16px` and `margin-top: 8px` produce 24px of space (not 16px).

### Default `box-sizing` is `border-box`

Not `content-box`. Width/height include padding and border.

### `display: none` content still draws on iOS

Lynx shrinks a hidden element and everything in it to 0×0, and on iOS what's inside would still draw: a `<text>`'s glyphs and an `<svg>` spill out from its container's top-left corner, piled on top of each other. So on iOS the runtime gives an element laid out as `display: none` a `visibility: hidden`, which hides everything in it, and takes it off once it isn't. Its `display` is its inline one (`[style.display]`, `style="…"`) unless the rule that wins for it is `!important` and the inline one isn't, and otherwise that rule's (Tailwind's `hidden`, a component's class), which the runtime reads from the build's index of the app's rules: again when the element's classes or id change, when an ancestor's classes change, and when it moves to another parent. A later or more specific class that shows it wins as in a browser (`hidden data-[open]:flex`, `[class.flex]` beside a static `hidden`). Where it can't tell the winner (a `display` in a `@media` such as `md:flex`, behind `:not()`, a sibling or an attribute selector the build couldn't rewrite, from a `var()`, or two stylesheets that disagree), or where a rule of the app's may set the element's `visibility`, it adds nothing, and the text can show at the corner again: add `overflow-hidden` to the hidden element for those. An inline `visibility` of the app's wins over the runtime's. HTML's `hidden` attribute (`[hidden]="!open()"`) gives `display: none; overflow: hidden`. Don't remove the content with an `@if` instead where it's projected: on iOS, `<ng-content>` inside a toggled `@if` can come back without the projected content (issue #380).

### No CSS inheritance

Every element must declare its own `color`, `line-height`, etc. Exceptions: `font-size` inherits (the build turns on Lynx's inheritance for it alone, so a `<text>` with no size takes its parent's), nested `<text>` inherits `color`/`font-family` from the `<text>` directly around it (a `<view>` in between stops it: text inside a `<view>` you project into a component's `<text>` draws black), CSS variables (`--x`) inherit, and HTML text tags (`<p>`, `<span>`…) and loose text take the text styles their ancestors' classes set, through variables the build adds (see [lynx-elements.md](lynx-elements.md)).

### A hidden view in a `<text>` leaves a gap on iOS

On iOS, a `display: none` `<view>` inside a `<text>` still takes room in the line, and adds an empty line above it. Angular's `@if`/`@for` anchors are such views, so `<text>Hi @if (x) {…}</text>` used to show a gap. The runtime makes an anchor in a `<text>` an empty raw-text, which draws nothing, and a hidden view again when it leaves.

### `flex-shrink` can shrink below min-content

Lynx treats min-content as 0px. Set explicit `min-width`/`min-height` to prevent over-shrinking.

A `<text>` squeezed narrower than one of its words breaks the word between letters (a tab's "Community" put its "y" on a second line), where a browser would keep the word whole. For a label that must stay on one line (a tab, a chip), set `text-maxline="1"` with `text-ellipsis`. On the web, a one-line `<text>` is as wide as its whole text, so a row that hugs its content (`self-start`) grows past the screen there instead of shrinking as it does on native: give the row `max-w-full`.

### `visibility: hidden` can't be overridden by children

Once a parent is hidden, all descendants stay hidden regardless of their `visibility` value.

### A component's host is a real `<view>`

Every component's host element is a `<view>` in the layout, between the parent and the component's template. Angular writes each static attribute written on a component onto its host, whether or not it's an input, so a component that also passes its `class` input to an inner view applies it twice: `<app-card-content class="pt-6">` gets double padding. A component can't stop that, since a template's static classes outrank a host `[class]` binding. Make the host the element instead: bind the classes on it and drop the wrapper view. A component that shows text can make its host a `<text>` with `registerHostElement()`, from `@blotch/angular-lynx`:

```typescript
@Component({
  selector: 'app-title',
  host: { class: 'text-2xl font-semibold' },
  template: '<ng-content />',
})
export class AppTitle {}

registerHostElement(AppTitle, 'text'); // or 'image', 'scroll-view', 'svg', 'blur-view'
```

Content projected into a `<text>` host follows `<text>`'s rules: raw text, and nested `<text>`. An attribute meant for an inner element, such as an `<input>`'s `placeholder`, also lands on the host; remove it there with `host: { '[attr.placeholder]': 'null' }`. A bound `[class]="x"` doesn't have the problem: when the component has a `class` input, Angular gives the binding to the input only.

---

## Text

### Raw text in `<view>` gets an anonymous `<text>`

Lynx draws text only inside `<text>`, so the runtime draws raw text whose parent is a `<view>` (a `<div>`, `<li>`, component host or any other element that isn't a `<text>`) in an anonymous `<text>` (class `_ngtext`), with the HTML inline tags beside it when the parent lays out as a block. Angular never sees it: `parentNode()` of the text is the `<view>`. Lynx's CSS sees it, as the inline tags' parent: the build gives a child combinator a second selector through it, so `.row > b` still styles the `<b>` in `<div class="row">Total: <b>12</b></div>`. It reads the text styles its ancestors' classes set (see [lynx-elements.md](lynx-elements.md)). A Lynx element beside it (`<view>Hi <text>there</text></view>`) still ends the line: "Hi" stacks above "there". While its text is blank (an empty `{{ name() }}`), the anonymous `<text>` is hidden, so it takes no room. The grouping is settled at the end of each change detection, before the flush.

### Default `font-size` is 14px (not 16px), and so is `1rem`

Every `rem` size is an eighth smaller than in a browser: Tailwind's `h-12` is 42px, not 48px. `page { font-size: 16px; }` makes `1rem` 16px (the dolan UI theme sets it), and so the text of HTML text tags, loose text and a `<text>` with no font size of its own, which inherits it, or its parent's (see "No CSS inheritance"). No keyword sizes (`small`, `medium`, `large`).

### Text follows the phone's text size through `rem`, not `px`

The `ng build --platform` apps follow Dynamic Type (iOS) and the font size (Android), at launch and when it changes: the native build writes a `page` rule's px `font-size` in `sp` (adding `page { font-size: 14px }` for an app without one), and only `sp` takes the phone's scale, so `1rem`, and everything sized in `rem` (Tailwind's `text-base`, `h-12`, `p-4`, the dolan components), grows by it. A size in `px` stays as written. Spacing grows with `rem` too (`p-4` is 32px at Android's 2×), and the room it takes squeezes the larger text: to let only text grow, set Tailwind 4's spacing unit in px (`@theme { --spacing: 4px; }` after Tailwind's imports, which keeps every `p-*`/`gap-*`/`w-*`/`h-*`/`size-*` as written, measured on Android), and give a box that holds text `min-h-*` or no height rather than `h-*`. That fixes a numbered line height too (`leading-6` is 24px), which then crowds the larger text: leave out `leading-*` or use a named one (`leading-normal`). With Tailwind 3, use px values (`p-[16px]`). The dolan theme's corners are already px (`--radius`). A `<text>` with no font size of its own inherits its parent's size: the page's, unless an element above sets one. So it grows with the phone, nested in another `<text>` as well, unless that size is in `px`: under a `text-[18px]` `<view>` it stays 18px. Lay out for growth: a fixed `px` height around `rem` text overflows at the large sizes, which reach about 3.1 on iOS. `inject(LynxAccessibilitySettings).textScale()` is the scale (1 at the default) for a layout that has to change. `"textScaling": false` in the build target's options keeps the default size, and `{ "max": 1.6 }` caps it. The web preview and Lynx Explorer stay at 1.

### `line-height` only works on `<text>` elements

Setting it on a container `<view>` has no effect.

### `white-space` only supports `normal` and `nowrap`

No `pre`, `pre-wrap`, `pre-line`.

### `text-align: justify` not supported

Only `left`, `right`, `center`, `start`/`end`.

### No `text-transform`

Must handle uppercase/lowercase in JavaScript. The build warns about a `text-transform` the app writes (`cssChecks`), but not about Tailwind's `uppercase`, which it drops.

### `text-maxline` needs `text-overflow: ellipsis`

`text-maxline` only sizes the box: iOS cuts the rest off without "…", and Android draws the extra lines over what follows. Pair it with `text-overflow: ellipsis` (Tailwind's `text-ellipsis`) on every platform.

```html
<text class="text-ellipsis text-sm" [text-maxline]="2">{{ title }}</text>
```

The build warns about each element with `text-maxline` and no ellipsis (`[Lynx] Capped text without an ellipsis`). It accepts `text-ellipsis` or `truncate`, an inline `text-overflow: ellipsis`, `[class.text-ellipsis]` or `[style.text-overflow]`, or a class that the component's styles or a global stylesheet end with an ellipsis. It can't read a `[class]` expression, so it trusts one when the component mentions an ellipsis anywhere. `npx @blotch/dolan add typography` adds `<ui-text [maxLines]="2">`, which sets both.

### An `<input>`'s `placeholder-color` attribute does nothing on iOS

iOS keeps the system's pale gray: its setter takes a color a string attribute never becomes. Set the CSS property in the style too, and keep the attribute for the web preview: `placeholder-color="#54607c" style="-x-placeholder-color: #54607c"`, or bound, `[attr.placeholder-color]="color()" [style.-x-placeholder-color]="color()"`.

---

## Missing APIs

### `@media` measures the page, and a `display` in one is unreliable

Width breakpoints work (`md:`, `@media (min-width: 600px)`): the build turns on Lynx 4's `enableCSSRule`, and Lynx matches them against the LynxView's size and again when it changes (see "Adapting to the window's size" in [styling-and-css.md](styling-and-css.md)). But a `display` set in a media rule doesn't always apply on Lynx 4.1, at launch or after a fold, though colors, sizes and opacity do: show or hide parts with `@if (viewport.width() >= 600)` on `LynxViewport` instead. `prefers-color-scheme` on its own works: the build turns it into rules under `page.dark` (see "Dark Mode" in [styling-and-css.md](styling-and-css.md)). Combined with another condition it's left to Lynx, which the generated apps give the app's appearance (`setColorScheme()` included). For `prefers-reduced-motion`, `prefers-reduced-transparency` and `prefers-contrast`, inject `LynxAccessibilitySettings`: its `reduceMotion()`, `reduceTransparency()` and `increaseContrast()` signals come from the host app's global props (the `ng build --platform` apps send them) and, in the web preview, from the browser's media queries. Its `textScale()`, the phone's text size, comes from the global props only, and is 1 in the web preview.

### No visibility event when the app leaves the screen or comes back

Lynx pauses timers in the background and tells the app's code nothing, and a paused `setTimeout` can fire late once the app wakes. Inject `LynxAppState` instead: `state()` is `'active'`, `'inactive'` (on screen but not taking touches: Control Center, a call, split screen) or `'background'`, and `active()` is `state() === 'active'`. The `ng build --platform` apps send it in the `appState` global prop, the web preview follows the page's visibility, and Lynx Explorer stays `'active'`. Catch up on the way back:

```typescript
const appState = inject(LynxAppState);
effect(() => {
  if (appState.active()) untracked(() => this.#now.set(new Date()));
});
```

In a spec, `setAppState('background')` and `setAppState('active')` from the testing library move it; `await waitForUpdate()` after each, or an `effect()` never sees the app leave.

### No `navigator.onLine`, and no offline cache

Lynx has no `navigator.onLine`, no `online`/`offline` events and no IndexedDB, so a library's own offline detection and offline cache (Firestore's) don't work: a request made offline just fails or waits. Inject `LynxNetwork`: `online()` is `true` while the phone has a connection to the internet. The `ng build --platform` apps send it in the `online` global prop (iOS: `NWPathMonitor`'s path is `satisfied`; Android: the default network has the internet capability and is validated, so a captive portal is offline; online until the first answer at launch), the web preview follows the page's `navigator.onLine`, and Lynx Explorer stays online. It means there's a route out, not that your server answers, so keep handling request errors. On an Android emulator, airplane mode doesn't cut off a server on the computer reached through `adb reverse` (`http://localhost:3000`), since that runs over adb: requests keep working and a `WebSocket` stays open. Stop the server to test losing it: `adb reverse --remove tcp:3000` only refuses new connections, and an open `WebSocket` stays connected.

```typescript
const network = inject(LynxNetwork);
// @if (network.online()) { ... } @else { <text>An internet connection is required</text> }
effect(() => {
  if (network.online()) untracked(() => this.#reload());
});
```

In a spec, `setOnline(false)` and `setOnline(true)` from the testing library move it (each test starts online); `await waitForUpdate()` after each.

### `SystemInfo.osVersion` is missing where Angular runs

Lynx builds the native main thread's `SystemInfo` without the OS version. `LynxSystemInfo.osVersion` fills it in from the host's `osVersion` global prop (the generated apps send it), or else from the background thread shortly after the first frame; read it in a `computed()`.

### `SystemInfo`'s screen size doesn't follow a fold

Lynx sets `SystemInfo` once, when the page starts, so `LynxSystemInfo.screenWidth` and `screenHeight` keep the size the app started at through a phone folding or unfolding, a rotation or split screen. Read `LynxViewport` instead.

### `LynxSystemInfo.platform` is spelled as Lynx reports it

Compare it with the exact strings in `PlatformType` (exported from `@blotch/angular-lynx`): `'Android'`, `'iOS'`, `'Harmony'`, `'windows'`, `'macOS'` or `'web'`. The casing is uneven, and `platform === 'ios'` never matches. `'web'` is the web preview. Type against the runtime's `PlatformType`, not `@lynx-js/types`' one, which leaves out `'web'` and still lists the retired `'pc'`.

### No `::before` / `::after`

Use explicit `<view>` elements for decorative content.

### No `:hover` / `:focus`, and `:active` doesn't apply

Use signal-driven class toggling. For a pressed state, set the signal on `(bindtouchstart)` and `(bindmousedown)` and clear it on `(bindtouchend)`, `(bindtouchcancel)`, `(bindmouseup)` and `(bindmouseleave)`: `:active` rules didn't take effect in these builds when measured on Android.

### No `pointer-events`

Use DOM ordering (earlier siblings = lower z-order, later = higher).

### No SVG images

`<image>` doesn't support SVG. Supported: png, jpg, jpeg, bmp, gif, webp. The `<svg>` element draws SVG markup passed as a string, `<svg [content]="markup">`, or a file's URL in `src`; its engine knows 17 SVG tags. Don't write SVG tags as its children in a template: `<svg>` has no children, so `<svg><path d="…" /></svg>` draws no path, each inner tag becoming an element of its own (an empty `<view>` for `<path>`, `<circle>`, `<g>`, with an `Unknown element tag "path"` warning, which the build reports too: `htmlElementChecks`).

Write `xmlns="http://www.w3.org/2000/svg"` on the root of an `<svg content>` string. The phone draws it either way, but the web preview shows `content` as an SVG image, which a browser leaves blank without the namespace. SVG copied from an HTML page often leaves it out. `<ui-icon [svg]>`, and the `[svg]` of the tab bar's, dock's, menu's and toolbar's items and the empty state, add it for you.

`currentColor` in the markup is the `<svg>`'s `current-color` attribute. Without one, Lynx 4.3 and later use the element's CSS `color`, which older Lynx ignores.

### No `<input type="file">`

Pick photos with `LynxImagePicker`, which opens the phone's picker, or its camera with `source: 'camera'` (needs `permissions.camera`), and resolves with a `Blob`. Show it with `<image [src]>` and `URL.createObjectURL()`. See [http-requests.md](http-requests.md#pick-a-photo-to-upload). For any other file (a PDF, a CSV) use `LynxFilePicker`, which also saves a file where the person chooses, as a download does; it needs `"filePicker": true` in angular.json. See [http-requests.md](http-requests.md#pick-a-document-or-save-a-file).

### No camera or `BarcodeDetector`

Scan a QR code or a barcode with `LynxBarcodeScanner`: `await scanner.scan({ formats: ['qr'] })` opens the phone's own scanner and resolves `{ format, value }`. Turn it on with `permissions.camera` in angular.json; without it, and in Lynx Explorer, the web preview and the iOS Simulator, it rejects with `unavailable`. In specs, the testing library's fake keeps a scan open until `queueBarcodeScan({ format, value })`, `cancelBarcodeScan()` or `failBarcodeScan(code)` answers it. See [http-requests.md](http-requests.md#scan-a-qr-code-or-barcode).

### No `<input type="date">`

Lynx has no date field and no date picker. Don't build a calendar by hand: `npx @blotch/dolan add date-picker` adds `<ui-date-picker label="Ends on" clearable [(value)]="endsOn" />`, a field that opens a month calendar in a bottom sheet, and `npx @blotch/dolan add calendar` adds the calendar on its own (`<ui-calendar [(value)]="day" [min]="today" />`). The value is a `Date` at local midnight, or `null`. Both write their month names, weekdays and screen reader labels from `LOCALE_ID` with Angular's `formatDate()`, so a language needs `registerLocaleData()`, not the `intl` option.

### No `navigator.share()` or `File`

Share with `LynxShare`: `await sharing.share({ files: [{ blob, name: 'photo.jpg' }], title, text, url })` opens the phone's share sheet and resolves `true`, or `false` when closed (on Android, `true` once the person picks an app). Only the `--platform` apps (`ng build` and `ng serve`) and the web preview have it; Lynx Explorer and specs reject with `unavailable`. See [http-requests.md](http-requests.md#share-files-and-links). To save an image or a video to Photos in one tap, use `LynxPhotoLibrary.save({ blob, name })`, turned on with `permissions.savePhotos` (Android 10 and later only); see [http-requests.md](http-requests.md#save-to-the-photo-library).

### No `<select>`, `<input type="checkbox">`, `<input type="radio">`

Build custom selection UI with `<view>` and state. Mark the chosen option for screen readers with `[lynxAccessibilityTraits]="{ selected: chosen() }"`.

Or add ready-made controls with `npx @blotch/dolan add <name>`: `checkbox`, `radio-group`, and `select`, whose `<ui-select [(value)]>` opens a bottom sheet of `<ui-select-item value label>`s. Give a long list `searchable` for a search field that filters the items by label, or `[filter]="false"` with `[(query)]` to show results of your own, such as a server's. `multi-select` adds `<ui-multi-select [(value)]>` (a `string[]`), with a checkbox per `<ui-multi-select-item>` and the chosen items as chips in the field, and the same search.

### No `localStorage` / `sessionStorage`

- **Data kept after the app closes:** `LynxLocalStorage`, or `LynxSecureStorage` for tokens (Keychain on iOS, Android Keystore encryption on Android). Async: `await storage.setItem(key, value)`, `await storage.getItem<T>(key)` (`null` when unset), `removeItem(key)`, `clear()`. Values are JSON. Only the `--platform` apps (`ng build` and `ng serve`) have the native modules; Lynx Explorer and tests keep values in memory, and the web uses `localStorage`. `LynxSecureStorage.setItem(key, value, { requireBiometrics: true })` keeps a secret behind Face ID, Touch ID or a fingerprint (a `.biometryCurrentSet` Keychain item, a Keystore key needing a strong biometric per use): storing doesn't prompt, each `getItem(key, { reason })` does and rejects with a `BiometricsError` when the person cancels, and a newly enrolled face or finger makes every such value read `null` for good. It needs `permissions.biometrics` (below), and rejects with `unavailable` without it, in the web preview, in Lynx Explorer and without a passcode, or `notEnrolled` with no face or finger set up: fall back to a plain value on those two codes only.
- **Data that follows the person to their other phones:** `LynxSyncedStorage` (below), for settings and small things.
- **State shared between pages while the app runs:** `LynxSessionStorage`, which empties when the app quits. `setItem(key, value)` stores, `await getItem<T>(key)` reads, `watch<T>(key)` (in an injection context, or with `{ injector }`) is a signal that follows every page's writes, and `changes<T>(key)` is an `Observable` of each new value: `changes('count').pipe(takeUntilDestroyed()).subscribe((count) => ...)`. It never errors, and completes when the app is destroyed. (`subscribe(key, callback)` and `unsubscribe()` are deprecated.)

### Keep settings on all the person's phones with `LynxSyncedStorage`

Add `"syncedStorage": true` to the `build` target's options. `LynxSyncedStorage` has `LynxLocalStorage`'s methods (`await getItem<T>(key)`, `setItem(key, value)`, `removeItem(key)`, `clear()`) and syncs through iCloud's key-value store on iOS and a hidden folder in the person's Google Drive on Android. Nothing goes from an iPhone to an Android phone or back: say so to anyone who asks for that, and keep the data on a server instead.

- **On Android it syncs only after `await storage.requestPermission()`,** which opens Google's screen. Call it from a button ("Sync my phones"), shown while `storage.permission()` (a signal) is `undetermined` or `denied`. No other call asks, so an app without that button never syncs there. iOS asks nothing and is always `granted`, also with iCloud off, which it doesn't tell. `unsupported` is a phone without Google Play services or the web preview, which keep the values on the phone.
- **Save only what the person changed, never defaults.** The newest change to a key wins on every phone, so a new phone that saves its defaults as it starts wipes the person's settings. Use `(await storage.getItem<Units>('units')) ?? 'metric'` instead.
- **`setItem()` resolves once the value is on this phone,** also offline, and says nothing about the others. Read again when `changes` emits (an `Observable` of the keys another phone changed): `storage.changes.pipe(takeUntilDestroyed()).subscribe(() => this.load())`. On a new phone `getItem()` is `null` until the first sync, and `changes` emits then.
- **After somebody else signs in, the app gets their values,** and the old ones wait on the phone for the first person. `changes` emits every key that differs: load them all again before saving something made from the old ones. An iPhone that can't tell whose iCloud it has (the person signed out, or the new one's iCloud has nothing from the app) keeps the values readable and sends nothing until it can, and the app can't see that. So don't keep there what the phone's next user mustn't see. All of this counts on iOS taking the old account's values off the phone when somebody signs out. Apple says it does, but nobody has checked it with AngularLynx on a real iPhone.
- **Limits, on both:** 1,024 keys (on iOS, each of the person's phones takes one), 1 MB in all, keys of 1 to 64 bytes that don't start with `angular-lynx-phone:` (else a `RangeError`). `setItem()` rejects with a `SyncedStorageError` whose `code` is `full` when there's no room, and keeps the old value. Not for files, and not for secrets (iOS keeps it unencrypted): use `LynxSecureStorage`.
- **`clear()` and `removeItem()` remove from all of the person's phones,** so don't call `clear()` at sign-out.
- **`syncError()`** says why Android's last sync failed (`network`, `full` for a full Google Drive, `rate-limited`), `null` otherwise, on iOS and while `permission()` isn't `granted`. `await storage.sync()` syncs now without asking: `'synced'` on Android, or a rejection such as `permission-denied`, and `'unknown'` on iOS. An Android app that stays open all day calls it on a timer, since it otherwise looks only as the app starts, as the person comes back and after its own changes.
- **Set-up:** iOS needs `ios.teamId` with a paid Apple team. Android needs a Google Cloud project with the Google Drive API, the `drive.appdata` scope and an Android OAuth client for the app's package and each signing certificate's SHA-1; no client ID goes in angular.json. Without `syncedStorage`, and in Lynx Explorer, `requestPermission()` resolves with `unsupported` and every other call rejects with `unavailable`: there's no fallback to memory.
- **In specs:** `setSyncedValues({ units: 'imperial' })` is what another phone saved (`undefined` removes a key). It arrives once the app asks, or at once after `setSyncedStoragePermission('granted')`. `setSyncedStorageError(code)` fails the syncs and `setSyncedStorageFull()` leaves no room.

### No `window.open`, `location` or `<a href>`

Open links with `LynxLinking`: `openURL()` for the browser, mail or another app, `openInApp()` for a browser sheet over the app, `canOpenURL()` to check first (declare other apps' schemes in `canOpenURLSchemes`), `openAppSettings()` for the app's own page in Settings once the system no longer asks for a permission, `openMailApp()` for the mail app's inbox. Only the `--platform` apps (`ng build` and `ng serve`) have its native module; Lynx Explorer rejects with `unavailable`. See [http-requests.md](http-requests.md).

### HTTP needs absolute URLs

`HttpClient` and `fetch()` work on the main thread (the runtime relays them to the background thread), but there's no page URL to resolve `/api/x` against. Files the app bundles are the exception in `ng build --platform` apps. See [http-requests.md](http-requests.md).

### No `navigator.clipboard`

Copy and paste text with `LynxClipboard`: `await clipboard.setString(text)` and `await clipboard.getString()` (`''` when it holds no text). It uses `UIPasteboard` on iOS, `ClipboardManager` on Android and the page's Clipboard API in the web preview, where you call `setString()` straight from the tap's handler, before any `await`. Only the `--platform` apps (`ng build` and `ng serve`) have the native module: in Lynx Explorer both reject with a `ClipboardError` whose `code` is `unavailable`.

- **Don't read the clipboard on launch.** iOS 16+ asks "Allow Paste?" before the app reads text another app copied (a refusal reads as `''`), and Android 12+ shows a "pasted" message.
- **Android 13+ confirms every copy itself,** in a panel TalkBack reads. Check `clipboard.confirmsCopies` before showing or announcing your own "Copied".
- For a ready-made button, `npx @blotch/dolan add copy-button` adds `<ui-copy-button [value]="code()">Copy code</ui-copy-button>`, which does both.

### No `navigator.vibrate()`

Tap the phone with `LynxHaptics`: `haptics.impact('light' | 'medium' | 'heavy' | 'soft' | 'rigid')`, `haptics.selection()` for a selection or a value moving one place, and `haptics.notification('success' | 'warning' | 'error')`. It uses UIKit's feedback generators on iOS and `View.performHapticFeedback()` on Android (no permission, and it follows the touch feedback setting), and the page's `navigator.vibrate()` in the web preview. The methods return nothing and never throw: Lynx Explorer and the testing library play nothing. To check feedback in a spec, provide a stand-in: `{ provide: LynxHaptics, useValue: { impact: vi.fn(), selection: vi.fn(), notification: vi.fn() } }`. The dolan slider, switch, context menu and segmented controls give their own.

Confirm the person on the phone with `LynxBiometrics`, a local check, not WebAuthn (Lynx has none, and this signs no server challenge, so it can't stand in for a passkey sign-in): `await biometrics.availability()` gives `{ type, enrolled, deviceCredential }`, `type` being `faceID`, `touchID`, `opticID`, `fingerprint`, `face`, `iris` or `none` (Android counts strong biometrics only), and never rejects; `await biometrics.authenticate({ reason, allowDeviceCredential?, title?, cancelLabel? })` shows `LAContext` or AndroidX's `BiometricPrompt` and rejects with a `BiometricsError` whose `code` is `canceled`, `lockout`, `notEnrolled`, `unavailable` or `failed`. The native module is only in apps with `"permissions": { "biometrics": "<reason>" }` in angular.json (iOS's `NSFaceIDUsageDescription`, Android's `USE_BIOMETRIC`); without it, and in Lynx Explorer and the web preview, `availability()` says `none`. The testing library stands for a phone with Face ID set up: `setBiometrics({ type, enrolled, deviceCredential })` changes it, `queueBiometricResult('canceled')` ends the next prompt that way, and `biometricPrompts()` lists the prompts shown.

### No `navigator.bluetooth`

Find and talk to Bluetooth LE devices with `LynxBluetooth`, after adding `"bluetooth": "<reason>"` to angular.json's `permissions` (without it the app has no Bluetooth module, and every call rejects with a `BluetoothError` whose `code` is `unavailable`, as in Lynx Explorer and the web preview, where `state()` is `unsupported`):

```typescript
const bluetooth = inject(LynxBluetooth);

// One scan at a time; it stops when the injection context it started in is destroyed.
const scan = await bluetooth.scan({ services: [SETUP] }, (device) =>
  found.update((devices) => new Map(devices).set(device.id, device)),
);
// …the person picks one of found(), `picked`…
await scan.stop();
const frame = await bluetooth.connect(picked.id); // every service and characteristic discovered
const stop = await frame.subscribe(SETUP, STATUS, (value) => status.set(value));
await frame.write(SETUP, CREDENTIALS, bytes); // with a response, up to 512 bytes
```

- **It's a scan, not Web Bluetooth's chooser.** `scan()` streams each device it sees, about once a second while in range, and the app lists them itself. `connect()` takes the `id` (iOS: a UUID iOS makes up for the app; Android: the address).
- **UUIDs come back as 128-bit lowercase.** Every call takes `'180f'` too; compare with `canonicalBluetoothUUID()`.
- **`state()` never prompts.** `scan()` and `connect()` ask for permission themselves; call `requestPermission()` to ask after a screen of your own. Android 12+ asks for "Nearby devices", earlier Android for location.
- **A dropped connection stays dropped.** `connected()` turns `false` and its calls reject with `notConnected`; `connect()` again for a new one. There's no pairing call: a device that needs an encrypted link for a characteristic makes the system pair, with its own prompt, the first time the app uses it.
- **No background mode.** iOS pauses a scan in the background, but Android keeps scanning: stop it when `LynxAppState`'s `active()` turns `false`.
- **An advertisement proves nothing.** Anything nearby can advertise the same name and services: before writing a secret such as a Wi-Fi password, check the device holds a key only yours has, and encrypt the secret for it.
- **Specs** add devices with `addBluetoothDevice()` and change the radio with `setBluetoothState()` (see [build-configuration.md](build-configuration.md)).

### No `navigator.geolocation`

Find the phone with `LynxGeolocation`, after adding `"location": "<reason>"` to angular.json's `permissions` (without it the app has no geolocation module: `state()` is `unsupported` and every call rejects with a `GeolocationError` whose `code` is `unavailable`, as in Lynx Explorer; the web preview uses the browser's `navigator.geolocation`):

```typescript
readonly #geolocation = inject(LynxGeolocation);

async findShops() {
  // Asks first if the person hasn't been asked; rejects with denied, off or timeout.
  const { latitude, longitude, accuracy } =
    await this.#geolocation.getCurrentPosition({ accuracy: 'approximate', timeout: 10_000 });
}

constructor() {
  // Stops when the injection context it started in is destroyed.
  this.#geolocation
    .watchPosition({ distanceFilter: 20 }, (position) => this.route.update((r) => [...r, position]))
    .catch((error: GeolocationError) => this.problem.set(error.code));
}
```

- **`state()` never prompts**: `unknown`, `denied`, `approximate`, `precise`, `off` (Location off for the whole phone) or `unsupported`. `getCurrentPosition()` and `watchPosition()` ask themselves; call `requestPermission()` to ask after a screen of your own.
- **`approximate` is an answer, not a refusal.** iOS's Precise Location switch and Android 12's "Approximate" choice give positions kilometers off (`accuracy` says how far). For a moment that needs a precise one (directions, a parked car), `await this.#geolocation.requestPermission({ precise: true })` asks for it and resolves with the state: iOS asks for now, with the reason in angular.json's `"permissions": { "preciseLocation": "Finds where you parked" }` (needs `permissions.location`), and takes it back seconds after the app leaves the screen (on an iPhone it lasted 9 seconds in the background, not 14; a `background: true` watch keeps it while it runs) or ends. To ask again, react to `state()` turning `approximate` in an `effect()`, not a single read when `LynxAppState.active()` turns true: the change can land just after; Android 12+ asks to change to precise for good or "Only this time" (gone once the app is no longer in use), until the person has refused twice. Several reasons go by purpose, `"preciseLocation": { "parking": "…", "directions": "…" }`, asked with `precise: 'parking'` (`true` is the one string reason). iOS rejects with `unavailable` for a purpose angular.json has no reason for, whatever the state; Android doesn't check. It asks only an app allowed `approximate`, and the web preview reads the location as without it.
- **In a simulator or emulator, pass `maximumAge`** (such as `60_000`): a location set there is one fix stamped when it was set, never renewed while it stays put, so the default of 0 times out.
- **Positions are flat**, not `coords`: `{ latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed, timestamp }`, with `null` for what the platform doesn't know.
- **A watch runs while the app is in use,** unless it's a background watch: iOS stops one in the background and Android slows it to a few an hour, so stop it when `LynxAppState`'s `active()` turns `false`.
- **Specs** put the phone somewhere with `setLocation()` and set the permission with `setLocationPermission()` (see [build-configuration.md](build-configuration.md)).

#### Follow the phone in the background, and hear it enter an area

Two more settings, each with `permissions.location` too (the build stops without it), and each rejecting with `unavailable` when it's missing:

```jsonc
"backgroundLocation": true,
"permissions": {
  "location": "Follows your run on the map",
  "locationAlways": "Tells you when you reach the shop"
}
```

```typescript
// backgroundLocation: a watch that goes on with the app in the background and the phone locked.
// Start it while the app is on the screen (Android rejects one started in the background with failed).
this.#watch = await this.#geolocation.watchPosition(
  {
    distanceFilter: 10,
    background: { title: 'Run in progress', text: 'Following your route' },
  },
  (position) => this.route.update((r) => [...r, position]),
);

// permissions.locationAlways: 'enter' as the phone comes into the circle (or is in it as the
// watch starts), 'exit' as it leaves. Put an app-wide one in a root service's constructor.
inject(LynxGeolocation).watchRegion(
  { latitude: 51.5007, longitude: -0.1246, radius: 200 },
  (event) => this.atShop.set(event === 'enter'),
);
```

- **`backgroundLocation` needs only the "while using the app" permission:** iOS's `location` background mode shows the location indicator meanwhile, and Android's location foreground service a notification (`background: true` shows the app's name; `{ title, text }` sets it; the newest running background watch's shows). A run or delivery tracker needs nothing else. Watch `error()`: Android ends the background watches with `failed` if it refuses their service the foreground (Android 14 once the app has lost the location). Don't add `locationAlways` for it: Google Play reviews every app that declares `ACCESS_BACKGROUND_LOCATION`.
- **`watchRegion()` needs the precise location all the time** (`always()` reports it) and asks for it by itself, as `requestPermission({ always: true })` does: iOS asks once (in the first prompt, whose "Allow While Using App" grants Always for now, or a second prompt after "while using"); Android 11 and later open the app's location settings instead of a prompt. iOS doesn't say when the person keeps "While Using" in the second prompt, so it resolves as the prompt closes, or after 20 seconds without one; `always()` follows a later answer. Google Play wants a screen of the app's own saying why before it asks. Without it, `denied`.
- **Areas are heard while the app runs,** in the foreground or the background; a closed app isn't started again for one, and its areas stop with it. They come a little after the phone crosses (areas under about 150 m across late or never), and iOS watches 20 at most (`failed` past it). **The iOS Simulator can't watch areas** (`failed`): try them on a phone or an Android emulator.
- **The web preview** watches an area with the page's own `watchPosition()`, treats `background` as a normal watch, and `always()` is `false` there.
- **Specs:** the fake is an app with every setting. `setLocationAlways(true)` allows the location all the time, `setLocationAlwaysAnswer(false)` refuses it when asked, and `setLocation()` sends areas `enter` and `exit`.

### Ask for a store rating with `LynxStoreReview`, not a link

Both stores require their own rating prompt (Apple's guideline 5.6.1 forbids a custom one), and opening the store page with `LynxLinking` leaves the app. Set `"storeReview": true` in the `build` target's options, inject it in a field (`readonly #storeReview = inject(LynxStoreReview);`, since a method has no injection context) and call `await this.#storeReview.request()` after a success moment (an order placed, a level won), never from a button or behind a "Do you like the app?" question, which both stores forbid. It uses StoreKit's `requestReview(in:)` on iOS and Google Play's In-App Review API on Android. The store decides whether to show anything (iOS: 3 times in 365 days in App Store builds, never in TestFlight, always in development builds and the Simulator; Play: within a quota, only once the account has installed the app from Google Play, such as from an internal test track or internal app sharing; a local build installs over it only when its signing certificate is compatible with Play's), and never says, so `request()` resolves with nothing either way and never rejects. Without `storeReview` the native module is left out of both apps and `request()` resolves without a prompt, as in Lynx Explorer and the web preview. In specs, `reviewRequests()` from the testing library returns how many times the app asked in this test.

### Sell digital goods and subscriptions with `LynxPurchases`

Both stores require their own billing for anything unlocked in the app. Set `"inAppPurchases": true` in the `build` target's options; without it every call rejects with a `PurchaseError` of code `unavailable`, as in Lynx Explorer and the web preview. Set up the products in App Store Connect (after the Paid Apps Agreement) and the Play Console (after uploading a build with the BILLING permission to a testing track); the IDs there are what the code asks for.

```typescript
readonly #store = inject(LynxPurchases);
readonly product = resource({ loader: async () => (await this.#store.products(['pro_monthly']))[0] });
// Unlock from entitlements(), which follows renewals, refunds and other devices.
readonly pro = computed(() => this.#store.entitlements().some((p) => p.productId === 'pro_monthly'));

async subscribe() {
  const result = await this.#store.purchase('pro_monthly'); // 'purchased' | 'pending' | 'canceled'
}
```

- **`products(ids)`** leaves out the IDs the store doesn't sell here; show its `displayPrice`, which is in the person's currency.
- **`purchase(id)`** resolves `{ status: 'purchased', purchase }`, `{ status: 'pending' }` (Ask to Buy, a payment made later: it joins `entitlements()` once it goes through) or `{ status: 'canceled' }`. A second one while one is open rejects with `busy`. Errors: `notAllowed` (Screen Time, no Play account, an emulator without one), `notFound`, `alreadyOwned` (Android, unconsumed), `network`, `failed`.
- **The shells finish and acknowledge every purchase but a consumable's** (Play refunds one unacknowledged for 3 days). A consumable stays in `entitlements()` until the app credits it and calls `finish(purchase, { consume: true })`, so a crash between paying and crediting loses nothing; consume only consumables.
- **`restore()`** syncs with the store (iOS may ask for the password, so call it from a "Restore purchases" button, which App Review asks for).
- **The phone can't be trusted by your server:** send `purchase.token` (iOS: the transaction's signed JWS; Android: Play's purchase token) and verify it there, with Apple's App Store Server Library or the Google Play Developer API.
- **On the iOS Simulator**, StoreKit sells nothing unless Xcode runs the app with a StoreKit configuration file: set `"inAppPurchases": { "storeKitConfig": "src/Products.storekit" }`, run `ng build --platform ios`, and run the generated `App.xcodeproj` from Xcode. Launched any other way, `products()` finds none.

### Take payments for physical goods and services with `LynxPay`

Apple Pay on iOS and Google Pay on Android, for things used outside the app (a parcel, a meal, a ticket). Digital goods must go through `LynxPurchases`: both stores reject the rest. Set `pay` in the `build` target's options, with values from Apple's developer account and the payment provider:

```json
"pay": {
  "country": "GB",
  "ios": { "merchantId": "merchant.com.example.shop" },
  "android": {
    "environment": "test",
    "tokenization": { "gateway": "example", "gatewayMerchantId": "exampleGatewayMerchantId" }
  }
}
```

`merchantName` (the app's name) and `networks` (`amex`, `mastercard`, `visa`) are optional. iOS needs a paid team and a Payment Processing certificate on the merchant ID; Android's `production` needs Google's approval in the Pay & Wallet Console. Without `pay`, `availability()` is `unsupported` and `pay()` rejects with a `PayError` of code `unavailable`, as in Lynx Explorer and the web preview.

```typescript
readonly #pay = inject(LynxPay);
readonly availability = resource({ defaultValue: 'unsupported', loader: () => this.#pay.availability() });

// <pay-button type="buy" class="h-12 w-full" (bindtap)="buy()" /> unless availability() is 'unsupported'
async buy() {
  const result = await this.#pay.pay(
    { amount: '24.99', currency: 'GBP' },
    // Send payment.token and payment.wallet to the server, which charges it. Throw when it didn't.
    (payment) => this.#orders.charge(this.orderId(), payment),
  );
  if (result.status === 'paid') this.receipt.set(result.value); // else 'canceled': show nothing
}
```

- **Charge the card inside the callback,** not after `pay()` resolves: iOS's sheet stays open until it settles, and shows whether it worked. Android's sheet has closed by then, so show progress too.
- **The callback can run more than once for one order:** iOS lets the person try again on the same sheet after a failure. Give the server an order ID and charge each order once (the provider's idempotency key).
- **`pay()` rejects with what the callback threw last,** or a `PayError`: `unavailable`, `busy`, `failed` (nothing was charged), or `timeout` after 25 seconds, when the card may still be charged: ask the server before offering to pay again.
- **Amounts are decimal strings, never numbers:** `'24.99'`, `'500'` for JPY (no decimals), `'1.250'` for KWD (the last of three must be 0). `items: [{ label, amount }]` must add up to `amount`; a discount is negative.
- **`email`, `shippingAddress: true | { phone: true }` and `billingAddress`** ask for contact details, which come on the `payment`, once the total is approved.
- **Never log or store `payment.token`.** Test on an iPhone with a sandbox account, not the Simulator: when Apple Pay gives no token, `pay()` rejects with `failed`.

### Add a pass to the phone's wallet with `LynxWalletPasses`

A ticket, a boarding pass, or a loyalty or gift card, in Apple Wallet or Google Wallet. Set `"walletPasses": true` in the `build` target's options; it needs no entitlement. Without it, and in Lynx Explorer and the web preview, `canAdd()` is false and `add()` rejects with a `WalletPassError` of code `unavailable`.

```typescript
readonly #wallet = inject(LynxWalletPasses);
readonly canAdd = resource({ defaultValue: false, loader: () => this.#wallet.canAdd() });

// @if (canAdd.value()) { <add-to-wallet-button class="h-12 w-72" (bindtap)="add()" /> }
async add() {
  const result = await this.#wallet.add({
    // A signed .pkpass as a Blob, or a list of them
    ios: () => firstValueFrom(this.#http.get(`${this.url}/apple.pkpass`, { responseType: 'blob' })),
    // A signed JWT, or the pay.google.com/gp/v/save/ link that ends with it, as plain text
    android: () => firstValueFrom(this.#http.get(`${this.url}/google.jwt`, { responseType: 'text' })),
  });
  if (result === 'added') this.saved.set(true); // else 'canceled': show nothing
}
```

- **The server signs both passes.** Never put Apple's certificate or Google's service account key in the app: anyone can unpack it and make passes in the app's name.
- **Give both functions, and don't check the platform.** `add()` calls only the one for this phone, and shows nothing while it runs, so say that you're working.
- **`add()` rejects with what the function threw,** or a `WalletPassError`: `unavailable`, `busy`, `invalid` (not a pass, or too big; no sheet opened) or `failed` (the wallet refused it: the message has Google's reason).
- **Don't log the error's message in production, or show it to people:** Google's reason could quote what it read from the pass, such as a name or a card number. Log `code`.
- **There's no asking whether the wallet has the pass:** remember `added` yourself. On iOS `added` also covers a person who had it already.
- **Google Wallet needs setting up before anyone can add a pass:** the app's package name and signing SHA-1 in the Google Pay & Wallet Console, and publishing access. Until Google grants it, only the console's admins, developers and test accounts can add passes, which say "[TEST ONLY]".

### Report achievements and scores with `LynxGames`

Game Center on iOS, Play Games Services on Android. Make the achievements and leaderboards in App Store Connect and Play Console, and give each a name in the `build` target's `games` option, with its ID in both; the code uses only the names. Without `games` the status is `unavailable` and every call rejects with a `GamesError` of code `unavailable`, as in Lynx Explorer, the web preview and an Android phone without Google Play services.

```typescript
readonly #games = inject(LynxGames);
readonly #saved = inject(SavedGames); // the app's own totals, kept by player ID

constructor() {
  // Runs as someone signs in, and again as their totals change.
  effect(() => {
    const id = this.#games.player()?.id;
    if (id) void this.#report(this.#saved.totals(id));
  });
}

async #report({ coins, best }: { coins: number; best: number }) {
  try {
    await this.#games.setAchievementSteps('collector', coins); // in all, not since the last report
    await this.#games.submitScore('high-score', best);
  } catch (error) {
    if (!(error instanceof GamesError)) throw error; // reported again next time
  }
}
```

- **The platform signs the person in as the app starts,** and may show its own screen to someone without an account; no option stops it. `status()` is `starting` for seconds, then `signed-in`, `signed-out` or `unavailable`. Never make the game wait for it. `signIn()` is for a button in the app's settings; on iOS it may show nothing and resolve `undefined`, so point the person to Game Center in Settings. No platform lets an app sign a person out.
- **Keep the totals in the app and report them again.** A report made while signed out goes nowhere, and one made offline can be lost (iOS rejects with `network`). Repeating is safe: steps only go up and only the best score counts.
- **Keep them by `player().id`.** People share phones and change accounts; one saved total reported for whoever is signed in gives one person's progress to another. `id` is missing for a player Game Center gives only a temporary one.
- **Scores and steps are whole numbers from 0,** or the call throws a `RangeError`; add an offset to scores that can be negative. A `"score": "time"` leaderboard takes milliseconds, rounded down to a hundredth of a second. In App Store Connect choose "Best Score", and "To the Hundredth of a Second" for times.
- **`unlockAchievement(name)`** earns one at once, with all its steps if it has any. **`bestScore(name)`** reads the player's own `{ value, rank? }`. **`showAchievements()`** and **`showLeaderboard(name?)`** open the phone's own screens, and resolve as they open, not as they close.
- **Other codes:** `signed-out`, `unknown-id` (a name `games` doesn't have, or an ID the store doesn't know), `network`, `failed`.
- **`player().id` isn't a login,** and a server can't trust it. Use `LynxAppleSignIn` and `LynxGoogleSignIn` for accounts.
- **Google doesn't allow Play Games Services in an app directed primarily at children,** and in one for children and adults everything must work without signing in.

### Ask before tracking with `LynxTracking`

An app with an ad or install-attribution SDK must ask before it tracks: since iOS 14.5 the advertising ID reads as zeros until the person allows it in App Tracking Transparency's prompt (and App Review rejects tracking without it, guideline 5.1.2), and Google Play gives an app targeting Android 13+ the advertising ID only when it declares `AD_ID`. Add `"permissions": { "tracking": "Shows you ads that match your interests" }` to the `build` target's options, which writes `NSUserTrackingUsageDescription` and declares `AD_ID`; without it the native module is left out of both apps and the status is `unsupported`, as in Lynx Explorer and the web preview. Inject it in a field (`readonly #tracking = inject(LynxTracking);`) and call `await this.#tracking.requestPermission()` where the person sees why, not at launch: iOS shows the prompt once per install and only to an active app (a request made before then waits for it), then answers at once. It resolves with a `TrackingStatus` (`authorized`, `denied`, `restricted`, `notDetermined` or `unsupported`) and never rejects; `status()` holds the same as a signal, `notDetermined` until the first read, and re-reads it each time the app returns to the foreground, since the person can change it in Settings. Android has no prompt: the status is `denied` once the person opted out of personalized ads or deleted the ID, `authorized` otherwise, and `unsupported` without Google Play services. A native SDK reads the ID itself; start it with personalized ads only on `authorized`. An attribution or ad client in the app's own JavaScript gets the ID from `await this.#tracking.advertisingId()`: the IDFA on iOS (uppercase) or Play's advertising ID on Android (lowercase), and `null` unless the status is `authorized` (the phone gives zeros until then), without Play services, in Lynx Explorer and the web preview, and on the iOS Simulator, which gives zeros even once tracking is allowed. It doesn't ask, and never rejects. If the app connects to domains that track (an ad network's), also list them in `"trackingDomains": ["ads.example.com"]` (host names alone; needs `permissions.tracking`): the iOS privacy manifest then declares `NSPrivacyTracking` with them, and from iOS 17 every request to a listed domain fails until the person allows tracking, so list only domains that track.

### Add an event to the calendar with `LynxCalendar`

Lynx has no calendar API. Set `"calendar": true` in the `build` target's options, inject `LynxCalendar` in a field and call `await this.#calendar.addEvent({ title, start, end, location?, notes?, allDay? })` (`start` and `end` are `Date`s; an `allDay` event covers their local days, both included). It opens the system's own event editor, filled in, so the app needs no calendar permission: EventKitUI's on iOS 17 and later, and the calendar app's (`ACTION_INSERT`) on Android. It resolves `'saved'`, `'canceled'` or `'unknown'`: Android's calendar apps needn't say, and Google Calendar answers the same either way, so don't count on `'saved'` there. It throws a `TypeError` for an event without a title, with an invalid `Date` or ending before it starts, and rejects with a `CalendarError` (`code` `unavailable`: no module, iOS 15 and 16 without `permissions.calendar`, Android without a calendar app, Lynx Explorer; `permission-denied`: the person refused the full access iOS 15 and 16 ask for with `permissions.calendar`; or `failed`, such as an editor already open). The web preview downloads an `.ics` file and resolves `'unknown'`. With `permissions.calendar` too (`"permissions": { "calendar": "Shows your free times" }`, which needs `"calendar": true`), `await this.#calendar.events({ start, end })` reads the person's events that overlap the range, every occurrence of a repeating one, sorted by start, as `SavedCalendarEvent`s (a `CalendarEvent` with its `id` and `calendarId`), from all their calendars on iOS and from those the calendar app shows on Android, or only from the ones `calendars: [ids]` in the range names (`[]` reads none); `await this.#calendar.calendars()` lists them for the person to choose from (`{ id, title, account?, color? }`); and `await this.#calendar.saveEvent(event)` saves one without the editor, and resolves with its id (it always adds a new event): on iOS in the calendar the person chose for new events, on Android in the first calendar the calendar app shows that they can add to, a primary one first (the provider has no default calendar to read). `permissions.calendarWriteOnly` allows only `saveEvent()`: iOS 17's write-only access (iOS 16 asks for full access with the same reason), and on Android, where reading and writing share one prompt and the provider lets only an app that reads find a calendar, it declares `READ_CALENDAR` too but has no `events()`. Each asks the person first if they haven't answered; `requestPermission('full' | 'writeOnly')` asks at a moment of the app's choosing, and `permission` is a signal (`full`, `writeOnly`, `denied`, `undetermined`, `unsupported`) re-read each time the app returns to the foreground. They reject with `CalendarError` `permission-denied` (refused, or `events()` once the person allowed only write-only access), `unavailable` (no such permission in angular.json, such as `events()` in an app with only `calendarWriteOnly`, whose module can't read, even though `permission` says `writeOnly`; Lynx Explorer; the web preview) or `failed`. With `permissions.calendar`, `addEvent()` also opens the editor on iOS 15 and 16, after asking for full access. In specs, `answerCalendarSheet()` closes the editor and `calendarEvents()` lists what the app opened it with; `setCalendarPermission()` and `setCalendarEvents()` set up the person's calendar (each test starts `undetermined`, where the person allows what the app asks for), and `savedCalendarEvents()` lists what the app saved.

### Read the person's reminders with `LynxReminders`

Lynx has no reminders API. `LynxReminders` reads Apple's Reminders on iOS, and Google Tasks on Android, which has no reminders of the system's own (Google keeps Google Keep's there too); it reads no other to-do app. Add `"permissions": { "reminders": { "reason": "<reason>", "googleTasks": true } }` to the `build` target's options and inject `LynxReminders` in a field. The plain string `"reminders": "<reason>"` is iOS alone, and so is `"googleTasks": false`, which also stops the build's warning: the Android app then has none of Google's code. Android also needs a Google Cloud project with the Google Tasks API turned on, the `https://www.googleapis.com/auth/tasks.readonly` scope on its consent screen, and an Android OAuth client for `appId` and the SHA-1 of each certificate that signs the app; no client ID goes in angular.json, and Google may have to verify the app before the public can use it. In Lynx Explorer, in the web preview, in an app without the setting and on an Android phone without Google Play services, `permission()` is `unsupported` and the reads reject with `unavailable`. `await this.#reminders.lists()` reads the lists (`{ id, title, account?, color? }`, `color` as `#rrggbb`), and `await this.#reminders.reminders({ lists?: ids, includeCompleted?: boolean })` the reminders (`{ id, listId, title, notes?, due?, allDay, priority, completed }`), sorted by `due` with undated ones last. Without `lists` it reads every list, and `lists: []` reads none; completed ones are left out unless `includeCompleted` is `true`. `due` is a `Date`, and with `allDay` it's that day's start on the phone; `priority` is `'none'`, `'low'`, `'medium'` or `'high'`. Each asks the person first if they haven't answered; `requestPermission()` asks at a moment of the app's choosing (iOS asks once; Android asks again each time it's called without the access, so call it from a button after a refusal), and `permission` is a signal (`granted`, `denied`, `undetermined`, `unsupported`) read again each time the app comes back. iOS has no read-only access, and its prompt doesn't say that the app only reads: say so in the reason. It only reads. Google says less than Apple: on Android `due` is always a day (`allDay: true`, even for a task the person gave a time), `priority` is always `'none'`, and there's no `account` or `color`, so don't show a time or schedule by it. Each read there is at least one request to Google, which limits how many it answers in a day: don't poll in a tight loop, and name the `lists` you need, since each is a request of its own. Read again as `LynxAppState`'s `active()` turns true. Errors are `RemindersError`s (`unavailable`, `permission-denied`, `failed`, and on Android `network` and `rate-limited`). In specs, `setReminderLists()`, `setReminders()`, `setRemindersPermission()` and `setRemindersError()` set the person's reminders up.

### Read the person's photo albums with `LynxPhotoAlbums`

To have the person pick a photo, use `LynxImagePicker`, which needs no permission, and on Android is what most apps should use. To read their albums, add `"permissions": { "photos": "<reason>" }` to the `build` target's options, which is for iOS alone, or `"permissions": { "photos": { "reason": "<reason>", "android": true } }` for Android too, and inject `LynxPhotoAlbums` in a field. **Google Play reviews an app with `android`**, and accepts it only when the system's photo picker (`LynxImagePicker`) isn't enough for what the app is for, with a declaration in Play Console that says why. Its policy names gallery apps as an example, and says nothing of slideshows or photo frames, so don't tell the user their app qualifies: ask them before you add it. `await this.#albums.albums()` reads the albums (`{ id, title, kind, count }`, `kind` one of `'recents'` for the whole library, which is first, `'favorites'`, `'album'` and `'shared'`, whose photos aren't in the whole library), `await this.#albums.photos({ album: id, limit: 100, skip: 0 })` lists photos newest first without their images (`{ id, taken?, width, height, favorite, screenshot }`), and `await this.#albums.load(id, { maxDimension: 2048, quality: 0.85 })` gets one as a JPEG (`{ blob, width, height }`), downloading it from iCloud when it has to. Without `album` it's the whole library, and the other options are the defaults. Each asks the first time; `permission()` is `granted`, `limited` (the person chose some photos, on iOS or Android 14 and later: not an error, every call works and finds only those and the ones the app saved itself, which can be none, and iOS leaves out their own albums; `await this.#albums.changeSelection()`, from a button, lets them choose again, and then read again), `denied`, `undetermined` or `unsupported` (Lynx Explorer, the web preview, an app without the permission, an Android app without its `android`), where `albums()`, `photos()` and `load()` reject with a `PhotoAlbumsError` whose `code` is `unavailable`, and the two that ask resolve with `unsupported`. The other codes are `permission-denied`, `not-found` (a photo that's gone) and `failed`. Videos and where a photo was taken are left out. On Android an album is a folder on the phone: there are no `shared` ones, no `favorites` before Android 11, and none of Google Photos' own albums or its photos that are only in the cloud, which the app should say beside its list, and `recents` and `favorites` have English titles, so name those by `kind`. Under the testing library, `setPhotoAlbums()` and `setPhotoAlbumsPermission()` steer it.

### Hear that the person's data changed with `changes`

`LynxReminders`, `LynxCalendar`, `LynxContacts`, `LynxPhotoAlbums`, `LynxAppleMusic`, `LynxNowPlaying` and `LynxAppleHome` each have `changes`, an `Observable<void>`, and `LynxHealth` has `changes(['steps', 'sleep'])`. It emits after an edit in the app that keeps the data (another song starting, for the music), once for several close together, and doesn't say what changed: read again. `this.#reminders.changes.pipe(takeUntilDestroyed()).subscribe(() => this.refresh())`. Subscribing never asks for permission, and it starts to emit once the app has it. `LynxHealth`'s starts once the person has been asked about all the data it's given, and iOS doesn't say what they answered, so a quiet one can mean they refused. On Android it checks every half a minute while the app is in front. The phone doesn't run the app in the background for it, so also read again as `LynxAppState.active()` turns true (not for reminders on Android, see below). Android has it for `LynxCalendar`, `LynxContacts`, `LynxPhotoAlbums`, `LynxNowPlaying`, `LynxHealth` and `LynxReminders`, whose emits each time the person comes back to the app, changed or not, since Google doesn't tell apps. An app that reads on `changes` and on `active()` both would ask Google twice each time, out of a daily limit, so read on `changes` alone there. An Android app that stays open all day reads again on a timer of its own, minutes apart. Under the testing library, giving the person other data after `render()`, such as with `setReminders()`, emits under the same conditions: allow it first, such as with `setRemindersPermission('granted')`. `setNowPlaying()` emits for the music, and `setPlayedTracks()` doesn't.

### Run now and then while the app isn't open with `LynxBackgroundRefresh`

Lynx pauses the app's timers once it leaves the screen, and the phone soon suspends or ends it, so a `setInterval()` doesn't keep anything up to date. Set `"backgroundRefresh": true` in the `build` target's options, give the app its function in the app's own providers (not a route's) with `provideBackgroundRefresh(() => inject(Forecast).update())`, and turn the refreshes on with `await inject(LynxBackgroundRefresh).start({ every: 60 })` (about how many minutes apart, a whole number from 15, or a `RangeError`; `stop()` turns them off). The function runs in an injection context, and the refresh ends when its promise settles: iOS gives it up to about half a minute. Call `start()` each time the app opens too, but only while the person wants the refreshes (keep their choice in `LynxLocalStorage`, or it undoes a `stop()`), since Android drops the job when the person force-stops the app; the same `every` leaves the wait under way as it is. `status` is a signal: `available`, `denied` (Background App Refresh off on iOS, battery use restricted on Android) or `unsupported` (no `backgroundRefresh` in angular.json, Lynx Explorer, the web preview). The phone decides when a refresh runs, so refresh as the app opens as well, and send a push for what has to arrive on time; iOS runs none after the person closes the app in the app switcher, until they open it again. When the app isn't running, the phone starts it with no screen: its providers and app initializers run, no component is made and no route opens, and on Android only the services that need no activity are there (storage, HTTP, sockets, the calendar, contacts, photo albums, reminders, what's playing, the location, notifications, health data, the step counter, the watch app, the Home Screen widgets; not native plugins). Ask for permissions while the app is open, never in a refresh, get the location's for all the time (`permissions.locationAlways`, `requestPermission({ always: true })`) if a refresh reads it, and expect `LynxHealth` to reject with `locked` while an iPhone is locked, and with `failed` on Android without `"background": true` in `permissions.health`. In specs, `await runBackgroundRefresh()` runs the function and resolves with whether it succeeded, `backgroundRefreshMinutes()` says what the app asked for (`undefined` while off), and `setBackgroundRefreshStatus(status)` sets the status before `render()`. On a phone, `adb shell cmd jobscheduler run -f <appId> -16716` runs one on Android.

### Talk to the app's watch app with `LynxWatchApp`

Lynx doesn't run on watches: the watch app is the developer's own, in Swift for Apple Watch or Kotlin for Wear OS, and `LynxWatchApp` talks to it. Put it in `native/watch/ios` and `native/watch/android`, with `"watchApp": { "path": "native/watch" }` in the `build` target's options, and `ng build --platform` makes it, without ejecting (see [build-configuration.md](build-configuration.md)). Don't set IDs or versions in the watch app's own files: the build sets them. Nothing carries the Wear OS app to the watch: install `dist/android/<app>-watch.apk` with `adb`, or the debug `.apk` whose path `ng serve --platform android` prints. The phone app has to come from the same command, since Wear OS connects only apps signed with the same key. The website's "Make the watch app" guide has both apps and the format they speak. Neither has run on a real watch yet, so tell the user that. Three ways to send, each way: `setState(value)` (the watch ends up with the latest, also set while there's no watch), `send(value)` (each message arrives, maybe twice or out of order) and `await request(value)` (an answer now, or a `WatchAppError`: `no-answer` after 30 seconds). Values are JSON up to 32 KiB (`too-large`), typed so that an `interface` is fine and a `Date` isn't. `state()` is what the watch set. What comes in is a `WatchValue`: check it before using it, since an older watch app may have sent it.

`onMessage(({ id, value }) => …)` gets the watch's messages, also those from while the app was closed. A message is read, and deleted from the phone, once every handler has returned and its promise has resolved, so **return the promise of a save** (`async`/`await`): `void this.save(value)` loses the message when the app ends first. One whose handler throws (the error goes to the `ErrorHandler`), or that the app closed during, comes again at the next start with the same `id`, so save under the `id`. It's dropped after failing at ten starts, so ignore a value you don't understand rather than throw: an older or newer watch app may have sent it. The next message doesn't wait for a failed one, nor longer than 30 seconds for a slow one. With several handlers, all have to finish. Give the handler as the app starts (`provideAppInitializer(() => void inject(Kitchen))`): up to 200 wait without one, then the oldest is dropped. `onRequest((value) => answer)` answers the watch within ten seconds, also in the background; while the app is closed the watch hears `not-open`. `status()` is `starting`, `unavailable` (no `watchApp`, Lynx Explorer, the web preview, an iPad), `no-watch`, `no-app`, `out-of-reach` or `reachable`. On iOS it's usually `out-of-reach`, as Apple counts the watch as reachable only while the watch app is open: don't wait for `reachable` to call `setState()` or `send()`.

### Show the weather with `LynxWeather`

`await inject(LynxWeather).forecast({ latitude: 35.68, longitude: 139.69, timeZone: 'Asia/Tokyo' }, { hours: 24, days: 10 })` reads the weather at a place from Apple's weather service on both platforms, and resolves with `{ now, hours, days, expiresAt, attribution }`. `timeZone` is required: the place's IANA name, or `'phone'` for a place in the phone's own (another name, a place that isn't on Earth, or more than 240 hours or 10 days throws a `RangeError`). `now` and each of `hours` have `time`, `condition`, `isDaylight?`, `temperature` and `feelsLike` (°C), `humidity` (0 to 1), `windSpeed` (km/h), `windDirection?` and `uvIndex`, and an hour `precipitationChance` (0 to 1); each of `days` has `date`, `condition`, `high`, `low`, `precipitationChance`, `uvIndex`, `sunrise?` and `sunset?`. `condition` is a word such as `clear`, `partly-cloudy`, `heavy-rain` or `thunderstorms`, and `unknown` for one the runtime has no name for.

It never asks the person for anything: for the weather where they are, read their place with `LynxGeolocation` first (`permissions.location`). The place is rounded to two decimals (at most 0.8 km) before it leaves the phone. A forecast is kept in memory until `expiresAt`, so ask freely, and don't cache it yourself.

It takes a paid membership of the Apple Developer Program, on Android too:

- **iOS 16 and later:** `"weather": true` in the `build` target's options, and WeatherKit ticked on the App ID, under both Capabilities and App Services. WeatherKit isn't given `timeZone`, so it changes nothing there.
- **Android, iOS 15, and an iOS app without `weather`:** `provideWeatherToken(() => inject(MyServer).weatherToken())` in the app's own providers, whose function resolves with a JWT the app's server signs with a WeatherKit key and a Services ID. **Never put that key in the app**, and have the server check who's asking. The [Weather page](https://angularlynx.js.org/api/angular-lynx/device/weather#on-android) has a server to copy.

Apple requires its name and a link wherever its weather is shown: put `<lynx-weather-attribution [forecast]="forecast" />` (import `LynxWeatherAttribution`) next to it, with a translated `label`. `forecast()` rejects with a `WeatherError`, whose `code` is `unavailable` (neither of the two is set up here, or the web preview, which Apple's web API turns away), `refused` (Apple turned the App ID or the token down, or, as developers report, the month's calls are used up), `network` or `failed`, or with the token function's own error. Under the testing library, `setWeather()` steers it.

### Put something on the Home Screen with `LynxWidgets`

A Home Screen widget can't hold an Angular component: neither phone runs the app's code in one. Describe what it shows, and the phone keeps and draws it while the app is closed. List the widgets in the `build` target's options: `"widgets": [{ "id": "walk", "name": "Today's walk", "sizes": ["small", "medium"] }]` (`small`, `medium`, `large`; up to 10; `description` is optional). iOS needs `ios.teamId` with a paid team (App Groups), and a bundle ID for each of the one or two extensions the build adds; the Simulator needs neither. Without `widgets`, and in Lynx Explorer and the web preview, every call rejects with a `WidgetError` whose `code` is `unavailable`.

```typescript
// readonly #widgets = inject(LynxWidgets);
const midnight = new Date();
midnight.setHours(24, 0, 0, 0);
await this.#widgets.show(
  'walk',
  {
    route: '/walks/today',
    background: { light: '#ffffff', dark: '#1c1c1e' },
    content: {
      type: 'column',
      justify: 'between',
      children: [
        { type: 'text', text: '6,204', fontSize: 32, fontWeight: 'bold' },
        { type: 'progress', value: 0.62, color: '#16a34a', label: 'Steps' },
      ],
    },
  },
  { later: [{ at: midnight, content: { type: 'text', text: 'A new day' } }] },
);
```

- **Blocks:** `column` and `row` (`children`, `spacing`, `padding`, `align`, `justify`, `route`), `text` (`text`, `fontSize`, `fontWeight`, `color`, `align`, `maxLines`), `image` (`source`, a `Blob` or an imported file, never a web address; `width` and `height`, or `fill: true`; `tint`, `label`) and `progress` (`value` from 0 to 1, `color`, `label`). `fill: true` takes the space a column or row has left. No CSS, no other blocks, and no `background` on a column or row. `sizes: { small: … }` replaces `content` in one size.
- **Limits:** 50 blocks a size, 4 deep, 500 characters a text, 8 images a size, 10 MB an image, and 24 views in `later`, 5 minutes apart. One over is a `RangeError`, in production too, and an unknown field a `TypeError`: shorten what a server sends before you show it.
- **Colors** are hex, or `rgb()`/`rgba()` with commas; `{ light, dark }` follows the phone.
- **Keep it current:** `show()` whenever the data changes, from `provideBackgroundRefresh()` while the app is closed, and with `later` for what's known now, such as a count that starts again at midnight.
- **A tap** goes to `route` through `provideRouter()`. A `small` widget has one tap target, so a column's or row's `route` does nothing there.
- **Nothing private on a locked phone:** the content is hidden while the phone is locked unless the widget has `"showWhenLocked": true` in angular.json. Call `clear()` as the person signs out.
- **Never change an `id` or `showWhenLocked` after a release:** it can remove the widgets people have placed.
- **Give text a `maxLines`,** and a long text in a row `fill: true`: iOS shortens text that doesn't fit, and Android cuts it off or pushes what's beside it out.

### Show what's going on with `LynxLiveActivities`

A timer, a delivery or a game the person follows outside the app: a Live Activity on iOS 16.2 and later (the Lock Screen and the Dynamic Island), a Live Update on Android 16, and an ordinary notification that stays on older Android. No component can be in it: give it content, and the phone draws it. List the kinds in the `build` target's options, with `permissions.notifications` for Android: `"liveActivities": [{ "kind": "delivery" }]`. Without it, and in Lynx Explorer and the web preview, `status()` says `unavailable` and the other calls reject with a `LiveActivityError` of that `code`.

```typescript
// readonly #activities = inject(LynxLiveActivities);
// readonly #notifications = inject(LynxNotifications);
// From a tap:
let { state } = await this.#activities.status();
if (state === 'ask') {
  await this.#notifications.requestPermission();
  ({ state } = await this.#activities.status());
}
if (state !== 'on') return;
const delivery = await this.#activities.start('delivery', {
  title: 'Your order is on its way',
  shortText: '12 min',
  progress: 0.4,
  endsAt: new Date(Date.now() + 12 * 60_000),
  route: '/orders/42',
});
await delivery.update({ title: 'Your order is near', progress: 0.8 });
await delivery.end({ title: 'Your order is here', progress: 1 });
```

- **Content:** `title` (required), `text`, `shortText` (about seven letters show in Android's status bar), `progress` from 0 to 1, `endsAt` (a `Date` the phone counts down to without the app) and `values` (for the app's own Swift). `update()` replaces all of it, so a field left out is gone. 4 KB at most with the `route`.
- **`start()` only works while the app is on the screen,** and rejects with `background` otherwise. It never asks for permission: check `status()` first.
- **`update()` resolves `false`** once the activity is gone. That's no error, and it doesn't come back.
- **After the app was closed,** `running(kind?)` finds those that are still shown. Never keep the object in storage.
- **`onGone(({ id, kind, route, reason }) => …)`** hears of one the person `dismissed`, or the phone `ended`. A dismissal isn't a cancellation: never cancel the order for it.
- **Eight hours at most,** on both. After `end()` it stays up to four more, or until `remove`: `'now'` or a `Date`.
- **Anyone can read it on a locked phone.** Put nothing private in it, and end them with `remove: 'now'` as the person signs out.
- **A tap** goes to `route` through `provideRouter()`.
- **Its own look, iOS only:** `"swift": "live-activities/delivery"` is a folder with `DeliveryActivity.swift` (`struct DeliveryActivity: Widget` with `ActivityConfiguration(for: DeliveryAttributes.self)`, `@available(iOS 16.2, *)`), which reads `context.state` (`title`, `text`, `shortText`, `progress`, `endsAt`, `countdown`, `values`) and sets `.widgetURL(context.attributes.link)`. For `values`, add `DeliveryValues.swift` with `struct DeliveryValues: Codable, Hashable`. Values it can't read reject with `invalid-values` on iOS alone, so try it on iOS too.
- **Android clears them** on a restart and a force stop, and shows one change a second at most.
- **A server can't change one with a push.** `provideBackgroundRefresh()` can, when the phone runs it.

### Read what the Music app plays with `LynxAppleMusic`

On iOS only, add `"permissions": { "appleMusic": "<reason>" }` to the `build` target's options and inject `LynxAppleMusic` in a field: no subscription or developer token needed. `await this.#music.nowPlaying()` reads the song that's playing or paused (`{ track: { id, title, artist?, album?, duration, storeId? }, playing, position }`, in seconds) or `null`, `await this.#music.recentlyPlayed({ limit: 25 })` the songs in the person's library they played last (with `lastPlayed` and `playCount`), and `await this.#music.artwork(id, { maxDimension: 600, quality: 0.85 })` a JPEG (`{ blob, width, height }`) or `null`, which can be for a song streamed without being in the library: look `storeId` up in Apple's catalog then. The options are the defaults, and can be left out. It sees Apple's Music app alone, not Spotify, and can't play or pause: `LynxAudioPlayer` plays the app's own audio. For what's playing on Android too, use `LynxNowPlaying` (below). Each read asks the first time; `permission()` is `granted`, `denied`, `undetermined` or `unsupported` (Android, Lynx Explorer, the web preview, an app with neither this permission nor `nowPlaying`), where they reject with an `AppleMusicError` whose `code` is `unavailable`; the others are `permission-denied` and `failed`. Under the testing library, `setNowPlaying()`, `setPlayedTracks()` and `setAppleMusicPermission()` steer it.

### Read what's playing on either phone with `LynxNowPlaying`

Add `"permissions": { "nowPlaying": "<reason>" }` to the `build` target's options and inject `LynxNowPlaying` in a field. `await this.#nowPlaying.current()` reads what's playing or paused (`{ id, title, artist?, album?, duration?, playing, position?, app: { id, name? } }`, in seconds) or `null`, and `await this.#nowPlaying.artwork(id, { maxDimension: 600 })` its artwork as `{ blob, width, height }`, or `null`. `changes` emits after something else starts, or it's paused or goes on.

- **Android reads any app** (YouTube Music, Spotify, a podcast), the one that's playing before one that's paused. **iOS reads Apple's Music app alone,** so `current()` is `null` while Spotify plays there. Neither includes what the app itself plays.
- **The reads never ask,** unlike `LynxAppleMusic`'s: they reject with a `NowPlayingError` whose `code` is `permission-denied` until `requestPermission()` resolves `granted`. Call it from a button: iOS shows a prompt once, and Android opens the app's notification access in Settings each time, and resolves once the person comes back.
- **Say in the app why it asks, and that it reads only what's playing, before asking.** Android warns that the app can read all notifications. It gets none: its listener has no code that reads them.
- **Check Google Play's policies before publishing.** No rule naming notification access was found as of December 2026, which doesn't mean Google Play allows it. Its permissions and user data policies apply. Declare what's sent off the phone in the Data safety form, and look at Play Console's App content page after uploading.
- **`permissions.appleMusic` is enough on iOS,** but not on Android, where only `nowPlaying` adds the notification listener.
- **An APK installed from a downloaded file** can't get the access on Android 13 and later until the person taps **Allow restricted settings** in the app's page in Settings.

`permission()` is `unsupported` in Lynx Explorer, the web preview, an app without the permission, and an Android work profile, where the reads reject with `unavailable`. Under the testing library, `setNowPlayingItem()` and `setNowPlayingPermission()` steer it.

### Read the person's home with `LynxAppleHome`

On iOS only, add `"permissions": { "appleHome": "<reason>" }` to the `build` target's options, which also adds the HomeKit entitlement, and inject `LynxAppleHome` in a field. `await this.#home.accessories({ home: id, states: ['temperature', 'lock'] })` reads each accessory in the Home app, or in one home with `home` (`{ id, name, homeId, room?, reachable, states }`), asking it over the person's network for what `states` names, everything without it and nothing with `[]`, which is for a list to pick from. Each state is `{ kind, name, value }`, and `kind` types the `value`: a number for `temperature`, `targetTemperature` (°C), `humidity`, `position`, `brightness`, `battery` (percent), `light` (lux) and `carbonDioxide` (ppm); a boolean for `on`, `open`, `motion`, `occupied`, `leak`, `smoke` and `carbonMonoxide`; a word for `lock`, `door`, `heating` and `airQuality`. It gives the accessories ten seconds to answer, once the home has loaded, then resolves without the states that didn't. `await this.#home.homes()` lists the homes with their rooms' names. It works only while the app is in front, never in the background, and can't control anything. Each read asks the first time; `permission()` is `granted`, `denied`, `undetermined` or `unsupported` (Android, Lynx Explorer, the web preview, an app without the permission), where they reject with an `AppleHomeError` whose `code` is `unavailable`; the others are `permission-denied` and `failed`. Under the testing library, `setHomes()`, `setHomeAccessories()` and `setAppleHomePermission()` steer it.

### Read the person's health data with `LynxHealth`

Lynx has no health API. `LynxHealth` reads Apple Health on iOS and Health Connect on Android. Add `"permissions": { "health": { "reason": "<reason>", "data": ["steps", "sleep", "workouts"] } }` to the `build` target's options, and inject `LynxHealth` in a field. `data` names what the app reads on Android, by the names `requestPermission()` takes: each declares a Health Connect permission, which Google Play reviews, so list only what the app uses. A plain `"health": "<reason>"` is for iOS alone, and leaves Android `unsupported`. iOS gets the HealthKit entitlement too. Ask for everything at once with `await this.#health.requestPermission(['steps', 'sleep', 'activityRings', 'workouts'])`, which shows one screen (on Android `activityRings` is left out: it has none). `await this.#health.readings({ metric, start, end, every: 'day' })` gives `{ start, end, value, min?, max? }` for each day (the default), or each hour with `'hour'`, that has data: the total of `steps`, `flightsClimbed`, `distance` (meters), `activeEnergy` (kilocalories), `exerciseTime`, `standTime` and `timeInDaylight` (minutes; `timeInDaylight` from iOS 17, and its read rejects with `unavailable` before) and `water` (milliliters), and the average of `heartRate` and `restingHeartRate` (beats per minute), `heartRateVariability` (milliseconds) and `weight` (kilograms). Android has no `standTime` or `timeInDaylight`; its `distance` counts rides too, and its `exerciseTime` is how long the workouts lasted. **Never compare `heartRateVariability` between iOS and Android**: each reading's `measure` is `sdnn` on iOS and `rmssd` on Android, two different measures. `await this.#health.sleep({ start, end })` gives `{ start, end, stage, source? }` (`inBed` on iOS alone, `awake`, `asleep`, `core`, `deep`, `rem`); to add up how long they slept, take only one `source`'s `core`, `deep`, `rem` and `asleep` parts, since a Watch and an app can both record a night, and `inBed` covers the same time as the others. `await this.#health.activityRings({ start, end })` gives `{ date, move: { value, goal, unit }, exercise: { value, goal }, stand: { value, goal } }` for each day on iOS, and rejects with `unavailable` on Android, and `await this.#health.workouts({ start, end })` gives `{ start, end, activity, duration, energy?, distance?, source? }` (`running`, `yoga`…; seconds, kilocalories, meters; on Android `energy` and `distance` only with `activeEnergy` and `distance` in `data` and allowed). **iOS never says that the person refused**: a refused read finds nothing, as if they had no data, so show one message for both. On Android `await this.#health.refused(['steps'])` names what they refused; it resolves `undefined` on iOS, so treat that as not knowing. Android asks again about what they refused each time `requestPermission()` runs, and never after two refusals, so call it from a button. `permission(data)` resolves `undetermined`, `asked` (without the answer) or `unsupported` (Lynx Explorer, the web preview, an app without the permission or, on Android, without the data in `data`, and Android 9 to 13 without the Health Connect app, where the reads reject with `unavailable`). **On Android a range that starts more than 30 days before the person first allowed the app rejects with `unavailable`**, and the `HealthError`'s `readableFrom` is the `Date` it can read from: catch that in an app that reads more than the last 30 days, read again from there, and say from when the data is. `"history": true` in `permissions.health` asks for older data, which the person can refuse. Android reads in the background only with `"background": true`. The reads reject with a `HealthError` whose `code` is `locked` while an iPhone is, since iOS encrypts the data then, so keep the last values. It only reads. Before a release with it, fill in Play Console's Health apps declaration and Data safety section. In specs, `setHealthReadings()`, `setSleepStages()`, `setActivityRings()`, `setWorkouts()`, `setHealthPermission()`, `setHealthRefused()`, `setHealthReadableFrom()` and `setHealthLocked()` set the data up.

### Post local notifications with `LynxNotifications`

Lynx has no Notifications API. Add `"permissions": { "notifications": "<reason>" }` to the `build` target's options (iOS asks without showing a reason; Android declares `POST_NOTIFICATIONS` and `RECEIVE_BOOT_COMPLETED`); without it the native module is left out of both apps, `permission()` is `unsupported`, `requestPermission()` resolves `unsupported` and `schedule()`, `cancel()` and `setBadgeCount()` reject with `unavailable`, as in Lynx Explorer and the web preview. Android's channels and status bar icon go in `"notifications": { "androidIcon": "src/assets/notification-icon.png", "channels": [{ "id": "timers", "name": "Timers", "importance": "high" }] }` (needs `permissions.notifications`; `importance` is `min`, `low`, `default` or `high`; without `channels` there's one, `default`; the icon is a PNG, relative to the project root, that Android draws in one color from its alpha; Android sets a channel's importance when it creates the channel, as the app first starts with it). Inject it in a field and call `await this.#notifications.schedule({ id: 'tea', title: 'Your tea is ready', at: { after: 3 * 60_000 } })`. `id` and `title` are required; `body`, `at`, `channel`, `route` and `data` are optional. `at` is a `Date`, `{ after: ms }` or `{ repeats: 'daily', hour, minute? }` (the phone's local time), now when left out, and a past time goes off at once. It replaces any notification with the same `id`, asks the person first if they haven't answered, and survives a restart (Android's shell sets its alarms again). Android may post it late while the phone dozes, as it batches alarms then (inexact alarms: exact ones need `SCHEDULE_EXACT_ALARM`, which the person grants in Settings and Android 14 denies by default, or `USE_EXACT_ALARM`, which Google Play allows only in alarm and calendar apps). It rejects with a `TypeError` for no `id` or `title`, an invalid `at`, a `route` not starting with `/` or `data` that isn't an object, and with a `NotificationsError` (`permission-denied`, `unavailable`, or `failed`, such as a `channel` angular.json doesn't list). `cancel(id)` takes it off, pending or shown. `requestPermission()` asks at a moment of the app's choosing (iOS asks once) and resolves with the permission; `permission` is a signal (`granted`, `denied`, `undetermined`, `unsupported`), `undetermined` until its first read finishes (even where it turns out `unsupported`), and re-read each time the app comes back. A tap brings the app to the front: with `provideRouter()` from `@blotch/angular-lynx` (not Angular's, which doesn't hear taps) the router goes to the notification's `route` with no code, and once that navigation has finished (or failed) the `taps` Observable emits `{ id, route?, data? }`, as Angular's `SwPush.notificationClicks` does: subscribe with `taps.pipe(takeUntilDestroyed()).subscribe((tap) => ...)` in the constructor (`takeUntilDestroyed()` needs an injection context; elsewhere, such as `ngOnInit`, pass it an injected `DestroyRef`), and the latest tap before any subscriber, such as the one that started the app, waits for the first. `setBadgeCount(n)` sets iOS's icon badge (`0` clears it) and rejects with `unsupported` on Android. These are notifications the app schedules on the phone; a server's pushes go through `LynxPushNotifications` (below). In specs, each test starts `undetermined` (the person allows when asked): `setNotificationPermission()` sets it, `pendingNotifications()` lists what's scheduled, `deliverNotification(id)` makes one go off, `tapNotification(id)` taps it (then `await screen.findByText(...)` for what it leads to, since the navigation can take more than one update; `render()` needs `provideRouter(routes)` for its `route`), and `badgeCount()` reads the badge.

### Receive push notifications with `LynxPushNotifications`

Lynx has no Push API. Set `"pushNotifications": true` in the `build` target's options, beside `permissions.notifications` (the build fails without it). iOS adds the `aps-environment` entitlement, so `ios.teamId` must be a paid team's (a Personal Team can't sign it; the Simulator needs none), and the server sends to APNs with the team's `.p8` APNs key. Android adds Firebase Cloud Messaging and reads the Firebase project's `google-services.json` from the project root (`"pushNotifications": { "android": { "googleServicesFile": "firebase/google-services.json" } }` to move it; the build fails when it's missing or doesn't list `appId`); there's no Google Gradle plugin to add. `"pushNotifications": { "ios": { "environment": "production" } }` picks APNs' production server; the default, `development`, is right for development builds, and an App Store, TestFlight or ad hoc export gets production from its profile anyway. Without the option, none of the push code is in either app (App Store Connect warns about APNs code without the entitlement, ITMS-90078) and `register()` rejects with `unavailable`, as in Lynx Explorer and the web preview. Inject it in a field and call `const token = await this.#push.register()`, then send the token to your server: it asks for the notifications permission first (rejects with `NotificationsError` `permission-denied`, or `failed` when APNs or Firebase gave no token). Call it on every start once the person turned pushes on: `token()` is undefined until it resolves, and it changes when Firebase registers the app again. The token is APNs' device token (hex) on iOS and the app's Firebase installation ID on Android, which FCM's HTTP v1 API takes as `fid`, not `token` (Firebase deprecated registration tokens in 2026). `unregister()` stops the pushes, such as on sign-out. A push's `route` (beside `aps` on iOS, in FCM's `data` on Android, a path starting with `/`) is where a tap opens the app: with `provideRouter()` from `@blotch/angular-lynx` the router goes there with no code, then `taps` emits `{ id, route?, data? }`, as `LynxNotifications.taps` does for the app's own (the tap that started the app waits for the first subscriber). `messages` emits `{ id, title?, body?, route?, data }` for each push that arrives while the app runs: on iOS while it's in front, where it also shows as a notification, and on Android a push with a `notification` object while the app is in front, or one with `data` alone while its process runs. Android shows a `notification` push that comes with the app in the background itself, so `messages` never sees it, only its tap. One that came while nothing was subscribed is gone. Only a push with no `alert` (iOS) or no `notification` (Android) shows nothing. FCM's data holds strings only. In specs, `register()` resolves `'fake-push-token'`: `setPushToken(token | null)` changes it (`null` makes `register()` reject with `failed`), `receivePush({ title?, body?, data? })` sends one to `messages`, and `tapPush({ data: { route: '/chats/7' } })` taps one (then `await screen.findByText(...)`).

### Sign in with Apple: the native sheet on iOS, the web flow on Android

An app whose login is a third-party service (Google, Facebook) must also offer a privacy-focused login, unless an exception of App Store guideline 4.8 applies (its own accounts only, a company's, and others); Sign in with Apple is the usual one. Set `"signInWithApple": true` in the `build` target's options, with `ios.teamId` of a paid team (a Personal Team can't sign the entitlement), and call `inject(LynxAppleSignIn).signIn({ scopes: ['email', 'fullName'], nonce })`, injected in a field. It resolves `{ user, identityToken, authorizationCode, email?, fullName?, state?, realUserStatus }`; Apple sends `email` and `fullName` on the first sign-in only, so save them then, and key the account on `user`, which the server reads from the verified token's `sub` rather than trusting the app's copy. Send `identityToken` (a JWT to verify against Apple's keys, with the nonce's SHA-256 in its `nonce` claim when you passed the hash) and `authorizationCode` to the server. It rejects with `AppleSignInError`: `canceled`, `failed`, or `unsupported` on Android, the web preview, Lynx Explorer and an iOS app without the option. In the Android app, use Apple's web flow with `LynxWebAuthSession`; the web preview and Lynx Explorer have no web sign-in either (it rejects with `unavailable` there). `isAvailable()` says which button to show, and `getCredentialState(user)` (`authorized`, `revoked`, `notFound`, `transferred`) is the launch check Apple asks for; it takes Apple's `user`, not a service's own ID such as a Firebase UID, so keep that on the device too. Start it from `<apple-sign-in-button>` (see [lynx-elements.md](lynx-elements.md)), which is iOS's own button in that app and drawn to Apple's guidelines elsewhere, rather than drawing one by hand.

### Sign in with Google natively with `LynxGoogleSignIn`

Set `"googleSignIn": { "webClientId": "<web client>.apps.googleusercontent.com", "iosClientId": "<iOS client>.apps.googleusercontent.com" }` in the `build` target's options. The IDs come from OAuth clients in one Google Cloud (or Firebase) project: a Web application client (`webClientId`, the ID token's audience on both platforms), an iOS client for `appId` (`iosClientId`, needed only to build for iOS), and an Android client for `appId` and the SHA-1 of each certificate that signs the app (debug keystore, upload key, and Play's app signing key), which the app never names but without which Credential Manager refuses to sign in. Inject `LynxGoogleSignIn` in a field and call `const { idToken, user, email } = await this.#googleSignIn.signIn({ nonce })` (`nonce` optional, its SHA-256 as for Apple): Android shows Credential Manager's account chooser, and iOS asks whether the app may use accounts.google.com to sign in, then opens Google's page in a sheet. It resolves `{ user, idToken, email, name?, givenName?, familyName?, photoUrl? }`; send `idToken` to the server (or Firebase's `GoogleAuthProvider.credential(idToken)`, Supabase's `signInWithIdToken`, which also takes the raw nonce when you passed its hash), which verifies it against Google's keys with `aud` equal to `webClientId`, and key the account on the token's `sub` (`user`). It rejects with `GoogleSignInError`: `canceled`, `failed` (a client Google doesn't know, no Play services, a sign-in already open), or `unsupported` in the web preview, Lynx Explorer and an app without the option. In a platform build without the option, `LynxWebAuthSession`'s web flow is the fallback; the web preview and Lynx Explorer have no web sign-in either (it rejects with `unavailable`), so test sign-in in a platform build. `isAvailable()` says which to offer. `signOut()` forgets the account on the phone only, so end the app's own session too. An iOS app that offers it also needs Sign in with Apple or another privacy-focused login (guideline 4.8).

### Read and write NFC tags with `LynxNfc`

Lynx has no Web NFC. Set `"permissions": { "nfc": "<reason>" }` in the `build` target's options (iOS also needs `ios.teamId` of a paid team: a Personal Team can't sign the NFC Tag Reading entitlement), inject `LynxNfc` in a field and call `await this.#nfc.read({ alertMessage })`. It resolves `{ records, writable, capacity, id? }` (`id`, the tag's serial in hex, is Android's only), each record `{ type: 'text', value, lang }`, `{ type: 'url', value }`, `{ type: 'mime', mediaType, data }` or `{ type: 'other', tnf, recordType, data }`. `write(records, { alertMessage, successMessage })` replaces the next tag's records (a text record's `lang` defaults to `en`), and `await scan(options, onTag)` calls back with each tag until `scan.stop()`, with `scanning()` and `error()` signals. `write()` rejects with a `TypeError`, before anything opens, for no records or an invalid one (a `mime` record without a media type, a text `lang` over 63 characters); records too big for the tag reject later with the `NfcError` `tooLarge`. `scan()` also ends by itself when iOS's sheet closes or times out, with the reason in `error()`. One call is open at a time. iOS shows its scan sheet with `alertMessage` and closes it after a minute; Android shows nothing, so show your own prompt while a call is open. Calls reject with an `NfcError`: `unsupported` (no reader, the Simulator, an emulator, the web preview, Lynx Explorer, or no `permissions.nfc`), `disabled` (Android's NFC off), `canceled`, `timeout`, `busy`, `tagNotNdef`, `readOnly`, `tooLarge` or `failed`. `state()` is `ready`, `disabled`, `unsupported` or `unknown`, read again each time the app comes back. In specs, `tapNfcTag({ records })` brings a tag near the phone.

### Record audio with `LynxAudioRecorder`

Lynx has no `MediaRecorder` or `getUserMedia`. Set `"permissions": { "microphone": "<reason>" }` in the `build` target's options (without it the app has no recorder module, and `start()` rejects with `unavailable`), inject `LynxAudioRecorder` in a field and call `const recording = await this.#recorder.start({ maxDuration: 120_000 })`, which asks for the microphone the first time (`requestPermission()` asks earlier; `permission()` is `granted`, `denied`, `undetermined` or `unsupported`, read again each time the app comes back). The recording has `state()` (`recording`, `paused`, `stopped`), `level()` (0..1, -60 to 0 dBFS, about ten times a second, for a meter), `durationMs()` and `error()` signals, and `pause()`, `resume()`, `stop()` and `cancel()` (which deletes the file). `stop()` resolves `{ uri, name, durationMs, mimeType, size, blob(), delete() }`: AAC in an `.m4a` (`audio/mp4`) in the app's temporary folder on a phone, so keep `await clip.blob()` somewhere or upload it (`fetch(url, { method: 'PUT', body: await clip.blob() })`, since there's no `FormData`), or share it with `LynxShare.share({ files: [{ blob, name: clip.name }] })`. `await clip.delete()` deletes a stopped clip's file once it's sent or discarded (the web preview lets go of its `blob:` URL); `blob()` rejects after it. At `maxDuration` the recording stops by itself and `stop()` resolves with that clip. One recording is open at a time: another `start()` rejects with `AudioRecorderError` `busy`; the other codes are `denied`, `unavailable` and `failed`. Going to the background (and on iOS a call or Siri) turns it `paused`, so show a Resume button. To record on in the background and with the phone locked (a meeting, a long memo), set `"backgroundRecording": true` beside `permissions.microphone` (the build stops without the microphone): iOS's `audio` background mode, and an Android `microphone` foreground service whose notification shows while it records, worded with `start({ notification: { title?, text? } })` (the app's name by default); Android 13 and later show it only to an app allowed notifications (the switch doesn't ask for `POST_NOTIFICATIONS`), and list the service in the notification drawer's active apps either way. Start it while the app is on the screen: Android starts the service only then, and a recording started in the background may not pause there (only when Android starts the service, then refuses it the foreground) and records only silence. A call pauses it on iOS; on Android, a call while the service holds the recording doesn't pause it (the recording gets silence meanwhile). `backgroundAudio` alone doesn't keep it recording. App Review asks about the `audio` mode (guideline 2.5.4) and Google Play about the service, so turn it on only for an app that records with the screen off. `interruptAudioRecording()` stays the way to test a call, but it only ever pauses, so it models iOS's call, not Android's with `backgroundRecording` (which doesn't pause): don't call it in a spec of that case; `audioRecording()` reports the `notification`. The web preview records with the browser's `MediaRecorder` (`audio/webm` in Chrome). In specs, `setMicrophonePermission()`, `setRecordedAudio({ bytes, durationMs })` and `emitAudioLevel(level)` steer it.

### Play audio with `LynxAudioPlayer`

Lynx has no `<audio>`, `HTMLAudioElement` or `navigator.mediaSession`. Inject `LynxAudioPlayer` (every app has it, without a permission or an option), `await player.load({ url, title, artist?, album?, artwork?, duration? })`, then `await player.play()`. `url` is an `https:` URL, a file the app bundles (`import rain from './rain.mp3'`), or a `file://` URL such as a `LynxAudioRecorder` clip's `uri`. `load()` resolves once the track is ready, `paused` at its start; `pause()`, `seek(seconds)` and `stop()` (which takes it off the lock screen) return nothing. Signals: `state()` (`idle`, `loading`, `playing`, `paused`, `ended`, `error`), `position()` and `duration()` in seconds (about four times a second while it plays, once a second in the background; `duration()` is the track's `duration` until the file says, and 0 for a live stream), `track()` and `error()`. Errors are `AudioPlayerError`s: `unavailable` (Lynx Explorer), `network`, `unsupported-format`, `aborted` (a newer `load()` or a `stop()` came first) and `failed` (such as `play()` with nothing loaded).

The lock screen, Control Center, Android's notification and headphones control the loaded track: play, pause and the slider act on the player by themselves, and next and previous show only while the app takes them. `player.remoteCommands('next').pipe(takeUntilDestroyed()).subscribe(() => this.skip(1))` in a constructor takes one while subscribed (`takeUntilDestroyed()` needs an injection context; elsewhere, such as `ngOnInit`, pass it an injected `DestroyRef`), and the button goes back to the player once nothing is; a subscription to `play`, `pause` or `seek` (which emits the slider's position, in seconds) replaces what the button does, as `navigator.mediaSession.setActionHandler()` does. With two subscribers for one command, the newer takes it. It never errors, and completes when the app is destroyed. (`onRemoteCommand(command, handler, options?)` is deprecated.)

Every app plays only while it's on the screen: the shells pause the track as the app leaves (and the state turns `paused`), and a `play()` while it's away rejects with `failed`. `"backgroundAudio": true` in the `build` target's options lets it play on in the background and with the phone locked: iOS's `audio` background mode, and an Android media playback foreground service with its notification (`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK`). App Review rejects the mode in an app that plays nothing in the background (guideline 2.5.4), and Play Console asks what the service is for, so set it only for an app listened to with the screen off. A call, another app's audio or unplugging headphones pauses it too. The web preview plays in an `<audio>` element with `navigator.mediaSession`, after the person has interacted with the page. In specs, `setAudioFile(url, { duration, error })`, `audioPlayback()`, `pressRemoteCommand(command, position?)`, `interruptAudioPlayback()` and `failAudioPlayback()` steer it; tracks play by the clock, so fake `Date` and the intervals (`vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })`) to move them.

### Pick a contact or read the address book with `LynxContacts`

Lynx has no Contact Picker API. Inject `LynxContacts` in a field. `await this.#contacts.pick({ select: 'phone' })` opens the system's picker, which every app has and which needs no permission or option, and resolves with the contact (`{ id, name, phones, emails, postalAddresses }`), or `null` when the person closes it. `select: 'phone'` or `'email'` has the person pick one of a contact's numbers or addresses, which comes back alone with the name, the same on both platforms: use it whenever the app needs a number or an address. `select: 'contact'` (the default) picks a whole contact: iOS hands over every field, but Android's picker grants the app only the contact's name, so on Android its lists are empty unless the app may read the address book (`permission()` `granted`). `getAll({ fields: ['phones', 'emails', 'postalAddresses', 'birthday'] })` (`phones` and `emails` by default; unasked lists come back empty; `birthday` is `{ month, day, year? }`, with `month` from 1 and `year` missing for the many saved without one, and `pick()` never gives it) reads every contact the app may, sorted by name, asking the first time; it needs `"permissions": { "contacts": "<reason>" }` in the `build` target's options (without it the app has no reading module: `permission()` is `unsupported` and `getAll()` rejects with `unavailable`). `permission()` is `granted`, `limited` (iOS 18's chosen contacts, which `getAll()` reads alone), `denied`, `undetermined` or `unsupported`, read again each time the app comes back; `requestPermission()` asks at a moment of the app's choosing. Apple (5.1.1, 5.1.2) and Google Play want the app to say what it uploads, and why, before it uploads contacts: ask from a screen that says so. Google Play also wants a declaration in Play Console from an app that targets Android 17 or later and reads the address book, and takes it only when the system's picker isn't enough: inviting, sharing or choosing who to pay usually isn't, so use `pick()` for those. Errors are `ContactsError`s: `unavailable`, `permission-denied`, `busy` (a picker or Android's prompt already open) and `failed`. `id` is the same from `pick()` and `getAll()` on one phone (iOS's identifier, Android's lookup key). The web preview picks with Chrome on Android's `navigator.contacts` only, and has no `getAll()`. In specs, `answerContactPicker(contact | null, { value?, nameOnly? })`, `addContact()` and `setContactsPermission()` steer it.

### Read and join Wi-Fi with `LynxWifi`

Lynx has no Wi-Fi API. Set `"wifi": { "join": true, "readCurrentNetwork": true }` in the `build` target's options (only the parts you call: each adds an iOS capability a free Personal Team can't sign), with `"permissions": { "location": "Find your Wi-Fi network" }` for `readCurrentNetwork`. Inject `LynxWifi` in a field. `await this.#wifi.currentNetwork()` resolves `{ ssid, bssid? }` or `null` off Wi-Fi; the first call asks for the person's location, which both platforms need (precise, not approximate) to give the name. It rejects with `WifiError` `denied` when the person refuses, and on Android also when Location is off; Android stops asking after the second refusal (only Settings can grant it then), so let the person type the name when it's `denied`. `await this.#wifi.join({ ssid: 'Blotch-1234', password: 'correct horse', joinOnce: true })` joins (`password` left out for an open network, `joinOnce` `false` by default; a `TypeError` for a name over 32 bytes or a password not 8 to 63 printable ASCII characters): iOS asks the person first; Android 10+ shows its picker dialog with `joinOnce` and then sends all the app's traffic, `fetch()` included, over that network, which usually has no internet, so `await this.#wifi.leave(ssid)` when done with the device; without `joinOnce` Android adds a suggestion the phone joins later, and `join()` resolves before it does. On iOS with `join` alone, `join()` resolves once the person allows the network, which iOS doesn't confirm the phone joined; with `readCurrentNetwork` too it checks. Errors: `denied`, `notFound` (out of range, wrong password, or Android's dialog closed), `canceled`, `unavailable` (the part isn't turned on, `join()` on Android 9 or earlier, the web preview, Lynx Explorer), `failed`.

### No `DeviceMotionEvent` or `DeviceOrientationEvent`: use `LynxMotion`

Read the accelerometer, the gyroscope, the orientation and the compass, and hear a shake, with `LynxMotion`, after setting `"motion": true` in the `build` target's options (no permission; without it the native module is left out of the iOS and Android apps, which then sample nothing and whose `availability()` reports no sensors; the web preview reads the browser's events either way). Each sensor is an `Observable` that samples while it's subscribed, as `shakes` is: read it with `toSignal()` or end it with `takeUntilDestroyed()`:

```typescript
readonly #motion = inject(LynxMotion);
readonly tilt = toSignal(
  this.#motion.orientation({ interval: 50 }).pipe(map(({ gamma }) => gamma)),
  { initialValue: 0 },
);

constructor() {
  this.#motion.shakes.pipe(takeUntilDestroyed()).subscribe(() => this.undo());
}
```

- `acceleration()` emits `{ x, y, z, timestamp }` in m/s² with gravity (face up: z ≈ 9.81, on iOS too), `rotation()` rad/s around each axis, `orientation()` `DeviceOrientationEvent`'s `alpha`/`beta`/`gamma` in degrees (`alpha` from where the phone faced at the start, not north, in the shells; in the web preview, a browser that sends only absolute orientation gives an `alpha` from north), and `heading()` `{ magneticHeading, trueHeading, accuracy }` (`trueHeading` only on iOS with location access, otherwise `null`). Each takes `{ interval }`; `interval` defaults to 16 ms and is at least 5 (at most 2³¹−1, about 24 days). A sensor runs while anything needs it (a subscription, a deprecated watch, or, for the accelerometer, a `shakes` subscription or a deprecated `onShake()` handler) and stops once nothing does; the Observables never error, and complete when the app is destroyed. (`watchAcceleration()`, `watchRotation()`, `watchOrientation()` and `watchHeading()`, which take `{ interval, injector }` and a handler and return a stop function, are deprecated.)
- **Every sample is main-thread work.** Ask for the slowest interval the screen can use (50–100 ms for a level or a compass). The shells batch samples at most every 16 ms and hear shakes natively, so a `shakes` subscription costs nothing until one comes.
- **Each subscription is spaced by its own `interval`.** The sensor runs at the fastest one asked for (except iOS's compass, which reports as it turns, and the web preview, where the browser sets the rate), and a slower subscription beside it is spaced over every sample it sends: where the intervals don't divide, it gets the first sample its interval lets through, a little early included (40 ms beside 25 ms gets one every 50 ms). A subscription gets only samples measured after it started. A reading that came too soon after the last one arrives an `interval` later if nothing newer follows it, so a compass held still (iOS stops reporting it) still shows its last heading. A shake goes to the `shakes` subscribers there were when the phone heard it, and `shakes` completes when the app is destroyed (`onShake(handler, options?)` is deprecated).
- `await motion.availability()` gives `{ acceleration, rotation, orientation, heading, steps }`; the iOS Simulator has no sensors, the Android emulator does (extended controls → Virtual sensors). In the web preview it reads the page's `DeviceMotionEvent` and `DeviceOrientationEvent`, which Safari sends only after `DeviceMotionEvent.requestPermission()` from a tap.
- In specs, `emitMotion({ acceleration, rotation, orientation })`, `setHeading(90)` and `shakeDevice()` from the testing library send samples to the app's subscriptions; each sample counts as a second after the last unless you pass `timestamp`. As on a phone, a subscription holds a sample stamped closer to the last one it got than its `interval` less the early allowance (a quarter of it, 4 ms at most: at 100 ms, 1000 then 1097 both arrive at once, 1000 then 1050 doesn't), and gets it an `interval` later by the timers unless another comes first: stamp samples a subscription's `interval` apart, or advance fake timers.
- An ejected project keeps the `MotionModule` it was ejected with. One from before `addWatch` and `removeWatch` (issue #1021) gets no samples from a newer runtime: copy `MotionModule.swift` and `MotionModule.kt` from `@blotch/angular-lynx-native`'s `templates` into it.
- **Count steps** with `motion.steps()`, which needs `"permissions": { "motion": "<reason>" }` beside `"motion": true` (iOS's `NSMotionUsageDescription`, Android's `ACTIVITY_RECOGNITION`; `permissions.motion` without `motion` fails the build). Subscribing asks for the permission if the person hasn't been asked, then emits `{ steps, since, timestamp }` counted from the subscription's start: `0` first, then each new count (every few seconds on iOS, about once a second on Android), including steps taken while the app was in the background. On iOS the count can stay at `0` for the first few steps, which arrive together, and coming back to the app can bring several counts at once: show the latest rather than taking the first. Call `stepsBetween()` with the app in front: Android can refuse a background read, which rejects with `failed`, and its history can be `0` until the app may read it, then run about a minute behind. `await motion.stepsBetween(start, end)` resolves the steps between two `Date`s from the phone's history: iOS's last seven days, and on Android Health Connect's (built into Android 14+, an app from Google Play on 9 to 13), which needs `"stepHistory": "<reason>"` in `permissions` beside `motion` (`permissions.stepHistory` without `permissions.motion` fails the build; it adds nothing on iOS). It declares Health Connect's `READ_STEPS`, which Google Play reviews with its Health Connect declaration, adds Health Connect's client library, and adds a screen Health Connect links to that shows the reason (put the privacy policy's URL in it: it's linked). The first Android call shows Health Connect's own permission screen, separate from the step counter's: refusing rejects with `permission-denied` (Health Connect stops asking after two refusals), and neither answer changes `motion.permission()`, which `requestPermission()` doesn't cover either. Health Connect only lets an app read from 30 days before it was first allowed. Without `stepHistory`, or without Health Connect, Android rejects with `unavailable`. `motion.permission()` is a signal of `granted`, `denied`, `undetermined` or `unsupported` (no `permissions.motion`, Lynx Explorer, the web preview), read again each time the app comes back; `requestPermission()` asks at a moment of the app's choosing. Errors are `MotionError`s: `permission-denied`, `unavailable` (no module, no step counter: the iOS Simulator and most emulators), `busy` (another Android prompt open) and `failed`. The other sensors need no permission. In specs, `takeSteps(count?, { timestamp? })` walks steps (one stamped before a subscription began only goes into `stepsBetween()`'s history) and `setMotionPermission()` sets the person's answer (`undetermined` by default, which the first ask turns `granted`).

### Bundled images need `baseHref` on the web

An imported image (`import logo from './logo.png'`, typed through `/// <reference types="@blotch/angular-lynx-build/client" />`) becomes `static/image/logo.<hash>.png` next to the bundle. On iOS and Android, Lynx resolves it against the bundle, wherever that is. Lynx for Web puts it on an `<img>` in the page, so the browser resolves it against the page that shows the `<lynx-view>`: a bundle at `/apps/shop/main.web.bundle` on a page at `/` asks for `/static/image/…` and gets nothing. Build with `ng build --base-href=/apps/shop/`, which makes the web bundle ask for `/apps/shop/static/image/…` (see [build-configuration.md](build-configuration.md)). `ng serve` needs nothing: its page and bundle share a root. Fonts never have the problem: the build inlines `@font-face` files as data URLs.

### `ng serve`'s web preview shows other servers' images in Chrome and Firefox, not Safari

The dev server's preview page (`/__web_preview`) is cross-origin isolated, which Lynx for Web needs for `SharedArrayBuffer`. Chrome, Edge and desktop Firefox get it with `Cross-Origin-Embedder-Policy: credentialless`, under which an `<image>` or `<video>` from another origin loads, asked for without cookies. Safari doesn't know that value, nor does Firefox on Android, and they get `require-corp`: a file from another origin whose server sends no `Cross-Origin-Resource-Policy` header is dropped there, with no error, so an app that loads pictures from a museum's or a CMS's image server looks empty. Open the preview in Chrome, Edge or desktop Firefox.

A `<webview src>` loads only in Chrome and Edge there, without the cookies the site has in the browser (the runtime marks its frame `credentialless` in an isolated page). In Firefox and Safari it shows a blocked page while `bindload` still fires: check it with `html`, or on a device. The apps, Lynx Explorer and a page that isn't isolated have none of this.

### Don't scale a `<lynx-view>` with a CSS transform on the web

Inside a transformed (or CSS-`zoom`ed) `<lynx-view>`, `getBoundingClientRect()` returns the scaled box. Lynx for Web's waterfall `<list>` places its items by those measurements, so in a view scaled to 0.8 the items overlap by a fifth. Size the view at the width you want and let it lay out at that size. `innerWidth` and `innerHeight` read the view's layout size, so they're right either way.

### `<canvas>` only in built apps

`<canvas>` has its 2D and WebGL2 contexts only in the `--platform ios|android` apps (`ng build` and `ng serve`) and the web preview: in Lynx Explorer, `getContext('2d')` and `getContext('webgl2')` are `null`. The build includes the WebGL2 context only when some module names `'webgl2'` literally, and the 2D context only when one names `'2d'` in quotes or one of its classes (`Path2D`, `CanvasRenderingContext2D`, …): on iOS and Android, a context name built at runtime gets `null` and a console warning unless another module named it. The canvas itself, and `OffscreenCanvas`, `Image`, `ImageBitmap`, `createImageBitmap()` and `document.createElement('canvas')`/`('img')`, come only where a module names `'canvas'` in quotes (a template's `<canvas>` does) or one of those classes: a `<canvas>` from a tag built at runtime is a plain element unless another module named it, or the app calls `ɵenableCanvas()`. `<list>` and `<apple-sign-in-button>` come the same way, where a module names `'list'` or `'apple-sign-in-button'` in quotes: from a tag built at runtime, each is a plain `<view>` unless a module naming it has already run (the code comes in as that module runs, so not one in a lazy route that hasn't loaded) or the app calls `ɵenableList()` or `ɵenableAppleSignInButton()`. So does what reads a `<video>` as an image, where a module names `'video'` in quotes: from a tag built at runtime, a `<video>` plays but has no `videoWidth`, `videoHeight` or `readyState`, and a canvas on iOS or Android can't draw it, unless such a module has run or the app calls `ɵenableVideo()`. See "2D with `<canvas>`" and "3D with `<canvas>`" in [lynx-elements.md](lynx-elements.md).

### `<video>` in the web preview only plays and pauses

The web preview plays `<video>` in the browser's own HTML video. `invoke('play')` and `invoke('pause')` work, and `(bindplaying)`, `(bindtimeupdate)`, `(bindended)` and `(binderror)` fire with the same `detail` as on the phone. `(bindfirstframe)`, `(bindpaused)` and `(bindstopped)` never fire there, and `stop` and `seek` do nothing, so don't rely on them to keep the UI's state.

### A `<webview>` is empty until its first page draws

`<webview>` is the platform's web view, which starts a process of its own to draw the page (WebKit's web content process on iOS, the WebView's renderer on Android). Until the page draws, its box shows what's behind it, even for an `html` page: 1 to 3 seconds on the iOS Simulator, and over 10 on a busy Mac. Wait for `(bindload)`, not a fixed time, before checking the page or taking a screenshot of it.

### `getBoundingClientRect()` is the last layout's

An element's `getBoundingClientRect()`, `clientWidth` and `clientHeight` answer synchronously from its last `layoutchange`, so they're empty until it's laid out. `ResizeObserver` works on Lynx elements. For a box native measures now, use `SelectorQuery`'s `boundingClientRect`.

### `TextEncoder` / `TextDecoder` are UTF-8 only

The runtime adds them to the main thread, in the apps whose code names them or `fetch` (see [http-requests.md](http-requests.md)). Any other encoding label throws a `RangeError`.

### The keyboard covers a focused field

Lynx doesn't scroll or pan to keep a field above the keyboard. `avoid-keyboard="true"` on an `<input>` (with `avoid-keyboard-spacing="8px"`: Android needs a unit) moves the whole page up until the field clears it, which suits a form but not a bar at the bottom of the screen. To move one element instead, such as a footer with a message box, read `inject(LynxKeyboard).height()`: how far the keyboard reaches up, in px, and 0 while it's away. Every `<input>` and `<textarea>` sets it (`ui-input`, `ui-textarea` and `ui-search-field` too), with no handler in the app, and it goes back to 0 when the field that had the keyboard is removed. It's 0 in the web preview, and on Android in the app `ng build --platform android` makes once its window has shrunk above the keyboard.

```ts
readonly #keyboard = inject(LynxKeyboard);

protected readonly footerPadding = computed(() => {
  const height = this.#keyboard.height();
  return height > 0 ? `${height + 8}px` : 'calc(env(safe-area-inset-bottom) + 8px)';
});
```

A field's own `(bindkeyboardheightchange)` still fires while it's focused: `detail.height` is in points from the bottom of the window on iOS, and in physical pixels from the bottom of the Lynx view on Android, and 0 as the keyboard hides. In a spec, fire it on the field (`fireEvent.keyboardheightchange(input, { detail: { height: 336 } })`) and `LynxKeyboard` follows. Every app on the page reads the same height (the device has one keyboard), and it goes back to 0 when an app is destroyed, so each spec starts with the keyboard away.

### VoiceOver can't swipe an `adjustable` element

`accessibility-traits="adjustable"` makes VoiceOver announce the element as adjustable, but Lynx's iOS views don't respond to its swipe up and down, and Android ignores the trait. Offer `[accessibility-actions]="['Increase', 'Decrease']"` and handle `(bindaccessibilityaction)`: VoiceOver lists the actions in its Actions rotor, and TalkBack in its actions menu.

### No `Intl`, and `localeCompare` and `toLocaleString` ignore the locale

The main thread has no `Intl`, and neither does the background thread (except the iOS app's, on JavaScriptCore). `new Intl.NumberFormat()` throws on a device while specs pass in Node. `'é'.localeCompare('z')` compares character codes (`111`, so `'é'` sorts after `'z'`), `toLocaleString()` formats numbers the en-US way and dates as `01/15/2026, 01:05:09 PM`, and `String.prototype.normalize` doesn't exist.

List the APIs the code uses in the build target's options, and install the FormatJS packages the build names:

```json
"intl": ["DisplayNames", "NumberFormat", "Collator"]
```

- It takes `Collator`, `DateTimeFormat`, `DisplayNames`, `ListFormat`, `NumberFormat`, `PluralRules`, `RelativeTimeFormat` and `Segmenter`, and adds them to both threads of the Lynx bundle, with the data of `i18n.sourceLocale` and `i18n.locales`. The web preview uses the browser's `Intl`. With plain rspeedy: `pluginAngularLynx({ intl: [...] })`.
- Without a locale (`n.toLocaleString()`), they use the phone's language (`appLocale`) when the app has its data, else the source locale. Dates are in the phone's time zone; other named zones (`timeZone: 'America/New_York'`) need `@formatjs/intl-datetimeformat/add-golden-tz.js` in `polyfills`.
- A listed locale FormatJS has no data for, or whose language's data it won't use for it (the pseudo-locales `en-XA` and `ar-XB`), gets a build warning naming the APIs. On the phone it formats in the phone's language when that's one of the app's locales, else in the fallback the warning names: for `NumberFormat`, `DateTimeFormat` and `PluralRules` the source locale, or its language when that's listed (`en` for `en-XA`), else the first locale they have data for; for the others the first locale they have data for (with none for any, the build loads the language's data, `en`'s for `en-XA`), so it differs from phone to phone: list the locale the warning suggests, or leave it out. Plural rules go by language, so for `PluralRules` the build registers the language's data under a tag FormatJS's matcher skips (`zh`'s as `zh-TW`, `az`'s as `az-IR`) until FormatJS fixes it ([formatjs/formatjs#8512](https://github.com/formatjs/formatjs/issues/8512)).
- `Segmenter` (`Intl.Segmenter`: the characters a person sees, such as a whole emoji or an accented letter for initials, and words and sentences) carries Unicode's rules for every language, whatever the locales, so without a locale it follows the phone's language, or the source locale when the host app sends none (Lynx Explorer). It has no dictionary, so words in a language written without spaces (Chinese, Thai, Lao, Khmer, Burmese) come out a character or syllable at a time, and Japanese in short runs, not the words a browser finds; characters and spaced languages' words match.
- `Collator` (and `localeCompare` with a locale) is AngularLynx's own, from ICU's order of each locale's letters at build time. Han ideographs and Hangul sort by code point, `usage: 'search'` sorts as `'sort'`, and the `collation` option is ignored.
- Each API costs a few hundred kB of bundle per thread, and more per locale: add only what the code calls.
- Angular's pipes (`DatePipe`, `CurrencyPipe`, ...) don't use `Intl`: they need `registerLocaleData()`, not this option.
- With `DateTimeFormat`, a 12-hour time on the phone has a narrow no-break space (U+202F) before AM/PM, from FormatJS's CLDR data, where Node 26 writes a plain space. Specs run on Node's own `Intl`, not the polyfills, so match times with `\s` (`/^2:30\sPM$/`, anchored so `12:30 PM` doesn't match) where a string must match both.
- The build warns when the Lynx bundle uses an `Intl` API the option doesn't list (`new Intl.PluralRules()`, `d.toLocaleDateString('de-DE')`, `a.localeCompare(b, undefined, { numeric: true })`), naming the API, the files and the entry to add. Add the entry; `"intlChecks": "error"` fails the build instead, `"off"` silences it (see [build-configuration.md](build-configuration.md)).

### `URL` and `URLSearchParams` come from the runtime

PrimJS has neither on the main thread. The runtime installs standards-following versions, because Angular's Router, `HttpClient` and `NgOptimizedImage` loaders call `new URL()`. Use them as on the web.

---

## Styling Quirks

### Default `border-style` is `solid` (not `none`)

Setting `border-style: none` doesn't collapse width — also set `border-width: 0`.

### `!important` not supported

Use specificity-based overrides.

### `border-style: dotted`/`dashed` render as solid

Simulate with background images if needed.

### `border-width` keywords differ

`thin` = 2px, `medium` = 4px, `thick` = 6px (web: 1/3/5px). Default = 0.

### A border color costs memory on elements with no border

The default `border-color` is black, not the web's `currentColor`. Don't copy shadcn/ui's `* { border-color: var(--border) }`: on iOS, every element with a border color keeps four colors for it, about 1.3 KB of native memory per element, even when the border is 0 wide. Give the color only to elements with a border (`border border-border`). The dolan UI theme's Tailwind 4 `tailwind.css` gives `var(--border)` to Tailwind's border-width classes (`border`, `border-t`, `border-x-2`, … up to `-8`), so a plain `border` draws in it. Another width (`border-3`, `border-[1.5px]`) needs `border-border`, a prefixed one (`dark:border`) the same prefix on the color (`dark:border-border`), and `divide-y` needs `divide-border`. Its Tailwind 3 plugin gives it to every border-width class an app uses, prefixed and arbitrary ones too, through Tailwind 3's `@defaults border-width` and `optimizeUniversalDefaults`; an app config that sets its own `experimental` object needs `optimizeUniversalDefaults: true` in it, or every element gets the color again.

### Change classes through Angular, not `__AddClass`

Bind classes (`class`, `[class]`, `[class.x]`) or use `Renderer2.addClass()`/`removeClass()`. On iOS and Android the runtime writes the classes a change detection changed once per element, as a whole class string, at the end of the cycle, so a class added with a raw `__AddClass` or `__SetClasses` on `nativeElement.element` is dropped the next time change detection changes the element's classes. Raw class calls also differ by platform: on iOS and Android `__AddClass` adds a name it has again (`__GetClasses` lists it twice), and Lynx for Web keeps it once.

### `filter` limited to one function

Supported: `blur`, `grayscale`, `brightness`, `contrast`, `saturate`. No chaining.

### No `backdrop-filter`

iOS and Android drop it, so Tailwind's `backdrop-blur-*` blurs nothing there (the Lynx Tailwind 3 preset doesn't even generate it). To blur what's behind an element, use `<blur-view>`.

### Don't fade a `<blur-view>` itself

On iOS, a blur view's own opacity below 1 makes its material vanish. Animate the opacity of a plain `<view>` around it instead: iOS then draws the glass as a translucent sheet that fades, as UIKit's alerts do.

### Don't reveal glass with `visibility` during a fade

On iOS, a glass `<blur-view>` whose ancestor turns from `visibility: hidden` to `visible` while `animate()` fades that ancestor in draws nothing, even after the fade ends: its children show, the glass doesn't. To keep glass out of sight while it waits, such as for a measurement, move it off screen with a `transform` instead, and show it with the fade alone.

### Glass takes one corner radius on iOS

A glass `<blur-view>` with per-corner radii (`rounded-t-3xl rounded-b-[54px]`) draws square on iOS: only a single `border-radius` shapes the glass. Lynx can't animate `border-radius` either, so a glass shape keeps its corners while it moves or resizes. Give glass one radius, and change its shape through its size and position, which iOS's glass follows frame by frame. Per-corner radii work on a plain `<view>` laid over it.

### `mask-image` on a `<scroll-view>` doesn't work on Android

A gradient `mask-image` works on a `<view>` everywhere, but on a `<scroll-view>` only on iOS and the web: Android draws the scroll view unmasked. Put the mask on a view around the scroll view. On iOS and Android, gradient stops must be percentages, so a stop a fixed distance from an edge has to come from the element's measured height.

### `var()` inside `calc()` doesn't work in an inline style

`style="height: calc(10px + var(--h))"`, or the same value in a `[style.height]` binding, gives the element no height: Lynx takes any inline `calc()` as a length without substituting the `var()` in it. The same declaration works in a stylesheet, and so does a bare `var()` inline. Compute the value in TypeScript, or move the `calc()` to a class. `env(safe-area-inset-*)` inside an inline `calc()` is fine: the runtime fills in the inset itself.

### `font-family: var()` doesn't work in an inline style

`style="font-family: var(--brand)"`, or the same value in a `[style.font-family]` binding, draws the text in the system font: Lynx reads any inline `font-family` as the names of fonts before it looks for a `var()`, so it asks for a font called `var(--brand)`, which no phone has. The same declaration works in a stylesheet. Give the element a class whose rule reads the variable (`.brand { font-family: var(--brand) }`), or bind the family's name itself. The text styles HTML text tags inherit aren't affected: the runtime passes the family by a class (see [lynx-elements.md](lynx-elements.md)).

### A `calc()` a variable brings into another `calc()` is dropped

Lynx drops a value with a `calc()` inside another `calc()`, and the element gets none of it. The build and the runtime write each nested `calc()` they can see as parentheses, so `calc(calc(100% - 16px) / 2)` works in stylesheets, inline styles and `[style.x]` bindings, and so does Tailwind 4's `calc(--spacing(3) + env(safe-area-inset-top))`. They can't see one a variable brings in: with `--sixty: calc(50px + 10px)`, `padding-top: calc(var(--sixty) + 40px)` gives no padding. Keep `calc()` out of a variable that a `calc()` reads: give the variable a plain length, or do the arithmetic in the property.

### `box-shadow: inset` not supported

Only outer shadows.

### `perspective` applies to the element itself, not children

Set perspective on the same element being transformed (opposite of web).

### `opacity` causes offscreen rendering

Performance cost. Children may clip unexpectedly on Android.

### `object-fit` not supported — use `mode` attribute

On `<image>`: `aspectFit`, `aspectFill`, `scaleToFill`, `center`.

---

## Events

### Only touch events propagate

`scroll`, `input`, `load`, `animationend` etc. only reach the target element. No bubble/capture. Mouse, wheel and key events bubble too, on the platforms that send them: Lynx's desktop engine and Lynx for Web. iOS and Android don't send them.

### `tap` and `longpress` are mutually exclusive

If both are registered, `longpress` takes priority — `tap` won't fire on long press.

### `layoutchange` positions differ by platform

`width` and `height` agree everywhere, but `top` and `left` are measured from the page on iOS and from the parent on Android. Read only the size from `(bindlayoutchange)`, and measure a position with `boundingClientRect` (see `SelectorQuery` below).

### `<overlay>` takes every touch, unless `events-pass-through` is on

While an `<overlay>` is shown, nothing else on screen gets touches: right for a modal, wrong for a popover or a toast. With `events-pass-through` on, only its content takes touches, and a touch anywhere else reaches what's under it (see [lynx-elements.md](lynx-elements.md)). Float those in a `position: fixed` view instead, and close a popover on a touch anywhere else with `(global-bindtouchstart)`, which runs for a touch on any element, before that element's own listeners. Android's back button doesn't reach it either, since only an overlay gets `requestclose`: subscribe to `LynxBackButton.presses` while it's open (see [routing.md](routing.md)). `npx @blotch/dolan add popover` adds one that does both.

### Android dims the whole page after a key press (ejected projects)

A key press (a hardware keyboard, a D-pad, the keyboard's Enter, a key sent with adb or Maestro) takes Android out of touch mode, and the focused `LynxView` then got Android's default focus highlight: a 12% black over the whole page, so white drew as 224. On Android 14 an app opened afterwards starts out of touch mode too. The shell `ng build --platform android` generates turns the highlight off. A project ejected before the fix needs `lynxView.defaultFocusHighlightEnabled = false` (Android 8+) in `MainActivity.kt` after the `LynxView` is built.

### `capture-bind` listeners didn't run on iOS

In Lynx Explorer 4.1 on iOS, `capture-bindtouchstart` and `capture-bindtap` on a view never ran, while a `bindtouchstart` on the same element did. Don't rely on the capture phase on iOS; a `global-bind` listener hears every touch first.

### A view with only layout styles can't be measured

Lynx gives no native view to a view whose styles only place it (position, size, flex, margins) and that has no attribute or event listener: it's layout-only. `boundingClientRect`, and any other UI method, then fails with `does not have a LynxUI`, on iOS and Android. A class doesn't count, as it's styles. Give a view you measure an attribute, such as `flatten="false"`, or a listener such as `(bindlayoutchange)`.

### `SelectorQuery` is async

No synchronous `querySelector`. Must use `lynx.createSelectorQuery().select().exec(callback)`.

---

## Animation

### Animatable properties are whitelisted

Only: `left`, `right`, `top`, `bottom`, `width`, `height`, `opacity`, `background-color`, `color`, `transform`, `transform-origin`, `max-*`, `min-*`, `padding-*`, `margin-*`, `border-*-width`, `border-*-color`, `flex-basis`, `flex-grow`, `filter`.

### `animation-iteration-count: 0` fires lifecycle events

Unlike web where it's a no-op.

### On Android, a shadow inside an animated view can draw twice

A `box-shadow` inside a view that `animate()` scales or fades can draw a second time on Android, offset by twice the animated view's position. Give the animated view a native view of its own with `[flatten]="false"`.

### `rotate3d()` and `scale3d()` not supported

Use `rotateX()`/`rotateY()`/`rotateZ()` and `scaleX()`/`scaleY()`/`scaleZ()` separately.

---

## Surprising Defaults

| Property       | Web Default   | Lynx Default |
| -------------- | ------------- | ------------ |
| `display`      | `block`       | `linear`     |
| `box-sizing`   | `content-box` | `border-box` |
| `position`     | `static`      | `relative`   |
| `border-style` | `none`        | `solid`      |
| `font-size`    | `16px`        | `14px`       |

---

## Memory

### A shorter `length` keeps what it cut off

PrimJS, which runs the main thread, keeps the values an array held in the slots past its length until something writes over them, so a long-lived array keeps what it removed for as long as the array lives. The build makes `pop()`, `shift()` and `splice()` clear those slots, but nothing can hook `array.length = 0` or `delete array[array.length - 1]`. Empty a long-lived array that holds objects with `array.splice(0)`.

### Leaving screens grows memory until a full collection

PrimJS collects garbage as the app runs, but those collections leave behind much of what a screen leaves when it goes, so memory grows with every screen the app shows, though the screens themselves are collected. Lynx runs a full collection, which frees it, when the host app reports memory pressure with `LynxEnv.trimMemory`. The apps `ng build --platform` makes (and `ng serve --platform`) do it for you: the runtime asks the shell for one (`NativeModules.AngularLynxShell.collectGarbage()`) once the app has released about a screen's worth of elements and settled, at most every 10 seconds, and the shell reports the system's memory warnings and the app leaving the screen. Lynx Explorer has no such module, so memory there grows over a long session. In a native app of your own, register an `AngularLynxShell` module whose `collectGarbage()` calls `trimMemory` with moderate pressure, and report memory warnings (the website's "Embed in an existing native app" guide has the code).

### On iOS, a `<webview>` outlives its element outside the `--platform` apps

XElement's iOS loader and its `WKWebView` keep each other, so in Lynx Explorer, in a native app of your own, and in a project ejected before the fix, every `<webview>` the app has shown stays, with its WebContent process, for as long as the app runs (in issue #397, 21 of them held 0.9 to 2.4 GB). Nothing in the app's code can free it. The `--platform ios` apps (`ng build` and `ng serve`) wrap the loader so the web view goes with the element. In a native app of your own, copy the shell's `WebViewLoader.swift` and call `ShellWebViewLoaderProvider.register()` where you register XElement (the website's "Embed in an existing native app" guide). Android's web views go with their elements everywhere.

---

## Build

### A nullish `#private` member in an optional chain gives `undefined`

`#private` members work in chains and optional chains as on the web: `this.#parent.#depth()`, `other?.#method()`, `this.#onColors?.()[scheme]` and `node?.#name.length`. The build rewrites them before its compiler, which would otherwise lift what follows a private member out of the optional chain's short-circuit and call a private method there without its receiver. The rewrite makes the link after a private member optional, so code the web would throw a TypeError for gives `undefined` instead: `a?.#b.#c` when `a.#b` is nullish, or `a?.#field()` when `#field` holds `null`. It covers the app's own code and AngularLynx's packages; other npm packages' private members compile as they are.
