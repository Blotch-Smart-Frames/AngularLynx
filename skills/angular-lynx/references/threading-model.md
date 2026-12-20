# Threading Model

## Dual-Thread Architecture

Lynx runs on two threads:

|                       | Main Thread                                     | Background Thread                                                                 |
| --------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| **Purpose**           | Native UI rendering, event handlers             | Background-only APIs                                                              |
| **JS Engine**         | PrimJS (ES2019)                                 | PrimJS on Android, JavaScriptCore on iOS (ES2015)                                 |
| **DOM access**        | `__CreateElement`, `__SetAttribute`, etc.       | None                                                                              |
| **`fetch()`**         | Relayed to the background thread by the runtime | Available                                                                         |
| **`NativeModules`**   | Not available                                   | Available                                                                         |
| **Angular runs here** | Yes: the whole app                              | No. Only the files that define `backgroundFn()`s or `MainThreadRef`s at top level |

## The Phone's UI Thread

Lynx runs the main thread's JavaScript, its layout and its animator on its engine thread, and the host app picks which thread that is. The apps `ng build --platform ios|android` makes give it a thread of its own (Lynx's `MostOnTASM`), off the UI thread iOS and Android draw and scroll on. Lynx Explorer runs it on the UI thread (Lynx's default, `AllOnUI`).

- **A busy app doesn't freeze what the platform runs itself** in a built app: a flicked `<scroll-view>` keeps scrolling, and text fields and web views keep taking touches, while Angular builds a screen or runs a long handler. In Lynx Explorer they freeze with it, so judge a heavy screen's feel in a build.
- **What Lynx draws from the element tree still waits for Angular**: the next screen, a changed style, and Lynx's animations (CSS transitions, `@keyframes`, `element.animate()`), which tick on the same thread. Keep handlers short, and move heavy work to a `backgroundFn()`.
- **Changes reach the screen after the flush crosses to the UI thread**, a step later than in Explorer. UI methods (`invoke()`) go with the flush, after the element's UI is made.

## `__MAIN_THREAD__` Global

The rsbuild plugin replaces `__MAIN_THREAD__` with each bundle's value when it compiles, and also sets it on `globalThis`:

- Main-thread bundle: `__MAIN_THREAD__ === true`
- Background bundle: `__MAIN_THREAD__ === false`

The background bundle doesn't start from `main.ts`: the build generates its entry, which imports the runtime and the files that define a `backgroundFn()`, `createMainThreadRef()` or `new MainThreadRef()` at top level. Angular and your components aren't in it, so constructors, `ngOnInit` and effects run once. Every top-level statement of those files (and their imports) runs there too, unless the `backgroundTreeShaking` build option is `"aggressive"`: then a module-level declaration whose value nothing on the background thread reads is dropped from its script, initializer and all, so don't rely on a declaration's side effect there (see [build-configuration.md](build-configuration.md)).

So keep those files, and what they import, free of main-thread-only code at top level: a `__CreateView()` or other element function there throws on the background thread. The build warns about one it sees at module level, naming the file and the background file that imports it: `src/app/x.ts uses __CreateView at module level, which only exists on the main thread, but the background thread loads it, ...`. A call inside a function isn't reported, unless the function is called right where it's defined (`(() => __CreateView(0))()`), and neither is one behind `if (__MAIN_THREAD__)` or `typeof __CreateView === 'function'`. A build with Rsbuild's persistent cache (`performance.buildCache`) reports nothing, since it doesn't read cached modules again. The entry loads each file on its own, so the others still register, and the background thread logs `[angular-lynx] src/app/x.ts failed to load on the background thread, ...` with the cause. A `runOnBackground()` call to a function that file hadn't registered when it threw rejects with `Background function not found: <id>. It's defined in src/app/x.ts, which failed to load on the background thread (<cause>)`; one it registered before the throw still runs, so only the logged warning shows the file failed. A call passed a `MainThreadRef` that file hadn't created rejects too, with `MainThreadRef not found on the background thread: <id>. It's defined in src/app/x.ts, which failed to load ...`, rather than running with a stand-in whose `current` goes nowhere. Move the main-thread-only code into a function, or the `backgroundFn()` into a file of its own. The build finds those files by their calls to `backgroundFn()`, `createMainThreadRef()` and `new MainThreadRef()` under the name they're imported as, or through a namespace import (`lynx.backgroundFn()`), and give each its ID by them (`import { backgroundFn as bg }` counts). A call through a local alias (`const bf = backgroundFn; bf(...)`) isn't tagged: it doesn't load its file on the background thread, and if another call does, its function registers under the next fallback ID (`__angular_bg_N`), which needn't match the main thread's, so `runOnBackground()` can reject with `Background function not found` or reach another untagged function. `ng test` loads those files the same way, with only the background thread's globals, so a spec calling a function its file hadn't registered when it threw fails with the same error. It doesn't check everything a device does: a function made through a local alias, among others, runs alongside the specs (see [build-configuration.md](build-configuration.md)).

Don't import `main.ts` from one of those files. When `main.ts` awaits `bootstrapApplication()`, whose promise never settles on the background thread, a file that imports it, directly or through another file, never finishes loading there either. The other files' functions still run once `main.ts` has called `bootstrapApplication()`; a call to one in that file waits for it for 10 seconds, then rejects with `Background function not found: <id>. It's defined in src/app/x.ts, which hadn't finished loading on the background thread after the call waited 10 seconds for it, since the app's entry called bootstrapApplication(). ...`. A file that awaits something of its own at top level gets the same limit: once `main.ts` has bootstrapped, a call to any of that file's functions waits for the file to finish loading, so a function can read what the file sets up below its `await`, but only for 10 seconds: then the call fails, with `<id> isn't ready` if the file defined the function and `Background function not found` if it didn't, rather than running it before the file has set up.

## Why This Matters

### Event Handlers Run Inside the Native Event

When a user taps a button, the event handler executes in a synchronous native call frame on the main thread. Changing the element tree there is safe: measured on Lynx 4.1 (iOS, Android, web), handlers that navigate, start `animate()`, or create, remove and flush elements don't crash. An older version of this guide said to defer those with `setTimeout`; that isn't needed.

### Background-Only APIs

Reach them from your app in one of two ways:

- **AngularLynx services relay for you:** `LynxNativeModule`, `LynxResourcePrefetch`, `LynxFont.addFont()`, `LynxAccessibility.announce()` and `LynxLogger` send their calls to the background thread. Results and callbacks come back as JSON. The main thread keeps each function it sends for the page's lifetime, except one given only to a module's `addListener` (such as `getJSModule('GlobalEventEmitter')`'s). Each `addListener(event, fn)` counts once, on every event. Once `removeListener(event, fn)` or `removeAllListeners()` has removed them all, it lets go of `fn` and whatever `fn` captures, and an event already on its way no longer calls it. A listener also passed as a native method's callback, to `on()`, or in a registered module is kept. So remove the listeners a component or service adds when it's destroyed, and pass the same function to `removeListener` that you passed to `addListener`. For any other function, call `inject(LynxNativeModule).release(fn)` once the host won't call it again: a native method's callback that has answered its request, `on()`'s callback, a registered module's method. The main thread then lets go of it and what it captures, and the host calling it reaches nothing. A listener an emitter still holds stays until `removeListener()` removes it, and `release()` does nothing on the background thread. Each method of a plain object passed as an argument is sent, and kept, as a function of its own, and the object's other fields are copied at the call, so pass plain data and functions as separate arguments.
- **`fetch()`, `XMLHttpRequest`, `HttpClient` and `httpResource` relay too:** the runtime's main-thread `fetch` sends each request to the background thread's. See [http-requests.md](http-requests.md).
- **Your own code:** define a `backgroundFn()` at the top level of a file, and call it with the `runOnBackground()` global. The background thread loads only the files that define one at top level (and their imports), so a `backgroundFn()` created inside a class or function never registers there. The same goes for a `MainThreadRef` you pass it: a module-level ref arrives as the background thread's copy, but one created in a component or a service has no copy there, so the call rejects at once with `MainThreadRef not found on the background thread: <n>. Only the main thread has it: ...`. The build gives a ref its shared ID only where `createMainThreadRef()` or `new MainThreadRef()` is called by name at module level (a renamed import counts, a `const make = createMainThreadRef` alias doesn't), so create the ref that way, next to the functions that use it.

```typescript
import { backgroundFn } from '@blotch/angular-lynx';

const loadPosts = backgroundFn(async () => {
  const response = await fetch('https://example.com/posts.json');
  return response.json();
});

// In a component, on the main thread:
// runOnBackground(loadPosts).then((posts) => this.posts.set(posts));
```

### Timer APIs Come from `lynx` Global

`setTimeout`, `setInterval`, `requestAnimationFrame` are not on `globalThis` — they live on the `lynx` object. The runtime polyfills them at startup:

```typescript
globalThis.setTimeout = lynx.setTimeout.bind(lynx);
globalThis.clearTimeout = lynx.clearTimeout.bind(lynx);
globalThis.setInterval = lynx.setInterval.bind(lynx);
// etc.
```

### IPC Between Threads

Main thread and background thread communicate via Lynx's event system:

```typescript
// Main thread → Background thread
lynx
  .getJSContext()
  .dispatchEvent({ type: 'my-event', data: JSON.stringify(payload) });

// Background thread listens
lynx.getCoreContext().addEventListener('my-event', (event) => {
  const data = JSON.parse(event.data);
});
```

The `LynxLogger` uses this pattern to relay logs from the main thread, where your app runs, to the background thread, where `fetch` is available.

## ECMAScript Support

- **Main thread (ES2019)**: `Array.flat()`, `Object.fromEntries()`, optional catch binding. No optional chaining (`?.`), no nullish coalescing (`??`).
- **Background thread (ES2015)**: `let`/`const`, arrow functions, classes, template literals, `Promise`, destructuring. Nothing newer.

The build pipeline transpiles your code to the appropriate target for each bundle, but be aware that:

- The build adds the newer built-in methods up to ES2026 (`.at()`, `toSorted()`, `Object.groupBy()`, `Promise.withResolvers()`, the Set methods, iterator helpers and the rest), and `String.prototype.normalize()`, which three.js's loaders call on every URL. It imports each at the top of every file (libraries' included) that names it, on both threads, so it's defined before that file's code runs: as a method (`a.toSorted()`, `const { hasOwn } = Object`) or in a string that could be the name it's called by (`a['toSorted']`, `const m = 'toSorted'`). A name put together at runtime (`'to' + 'Sorted'`), or kept as data in an array literal or as an object's value (`{ decode: 'fromHex' }`), isn't seen, and the call throws "not a function" on Lynx while the web preview works: write the name out in that file. That `normalize()` returns ASCII exactly and other text as given: it doesn't decompose or compose accented letters. Still missing: the RegExp `d`/`v` flags and `Error`'s `cause` option, and `Intl` unless the build's `intl` option adds it (see "No `Intl`" in [lynx-gotchas.md](lynx-gotchas.md))
- On the main thread, `for await` over a sync iterable of promises yields the promises themselves, not their values: await each one yourself, or use `Promise.all()`
- `#private` fields in your code (and AngularLynx's) compile to non-enumerable properties named `__private_<n>_<name>`, not to the WeakMaps ES2019 would use: PrimJS never frees objects that reach each other through those WeakMaps while one of them holds a native element. So `#field in obj` throws (`_field.has is not a function`): check with `instanceof` or a public property instead. `Object.getOwnPropertyNames()` lists private fields; `Object.keys()`, `JSON.stringify()` and spreading don't. A private method is defined once, not on each instance, when it's only ever called on `this` in its own class (AngularLynx's own are all defined once), so it isn't listed either; one called on another object (`other.#m()`) still is. Other packages' private fields compile as usual
- A `WeakMap` you write yourself does the same on the main thread: while the map lives (in a module or a root service, for the app's life), PrimJS never lets go of an entry whose value leads back to its key through a native element, so the key, the value and every element they reach stay. Keep per-object state on the object (a property or a `#private` field), or drop what the value holds once the object is destroyed. A `WeakMap` keyed by `LynxStackPage` whose value holds the page's components or elements keeps every page of every stack the app has had
- `AbortController`/`AbortSignal` are polyfilled by the build
- `queueMicrotask` is polyfilled by the build: `Promise.resolve().then(fn)` on the main thread, which reports an error `fn` throws the way the web does (thrown again from a `setTimeout`), and `lynx.queueMicrotask` on the background thread
- A UI method's answer comes back as a native call, and Lynx runs every pending promise callback when one ends. With the build's pending UI method calls, that's after the element's flush (inside the flush in Lynx Explorer); a host on a Lynx older than 4.1 answers inside the call, `getBoundingClientRect()`'s `boundingClientRect` included, so a constructor or template that measures an element can run callbacks queued earlier in the same synchronous pass, in the middle of it (the web preview doesn't). Don't decide in a deferred callback something that depends on that pass being over, such as "did the router activate this outlet again", without checking `router.currentNavigation()` and waiting for `NavigationEnd` while it's set

## Missing Browser Globals

These do not exist in Lynx and are shimmed by the runtime:

| Global                                               | Shim                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `window`                                             | `globalThis`                                                                                                                                                                                                                                                                                              |
| `document`                                           | Every element's `ownerDocument` and `DOCUMENT`: listenable, with `defaultView` and `body`; queries return `null`                                                                                                                                                                                          |
| `addEventListener` / `removeEventListener`           | The window's listeners on the main thread (touches, `resize`); no-ops on the background thread                                                                                                                                                                                                            |
| `innerWidth` / `innerHeight`                         | The LynxView's size                                                                                                                                                                                                                                                                                       |
| `Event` / `CustomEvent`                              | Minimal classes, for `dispatchEvent()`                                                                                                                                                                                                                                                                    |
| `EventTarget`                                        | Main thread, where a module names it: `new EventTarget()` and `extends EventTarget`, with the DOM's listener rules (`once`, `signal`, `handleEvent`, a listener added again with the same type and `capture` runs once, while one added with and without `capture` runs for each)                         |
| `structuredClone()`                                  | Main thread, where a module names it: the HTML algorithm for `Map`, `Set`, `Date`, `RegExp`, buffers and typed arrays, errors and cycles; `DataCloneError` for functions and symbols; `transfer` copies (PrimJS can't detach a buffer)                                                                    |
| `crypto.getRandomValues()`                           | Main thread, where a module names it, from the shells' `AngularLynxCrypto` module (`SecRandomCopyBytes`, `SecureRandom`), which an app that never names it is built without; missing, with a console warning, where the host has no such module (Lynx Explorer). `crypto.randomUUID()` is `Math.random()` |
| `WebSocket`                                          | Main thread, where a module names it (rxjs's `webSocket()` does), over the shells' `AngularLynxWebSocket` module, which an app that never names it is built without; the constructor throws `NotSupportedError` where the host has no module (Lynx Explorer). See [http-requests.md](http-requests.md)    |
| `AbortController`                                    | Minimal polyfill                                                                                                                                                                                                                                                                                          |
| `queueMicrotask`                                     | `Promise.resolve().then(fn)` on the main thread, `lynx.queueMicrotask` on the background thread                                                                                                                                                                                                           |
| `performance.now()` / `timeOrigin`                   | Main thread only, in fractions of a millisecond from the engine's microsecond clock (not monotonic: a change to the device's time moves it); the background thread has none, so time with `Date.now()` there                                                                                              |
| `atob` / `btoa`                                      | Both threads; bad input throws an `InvalidCharacterError`                                                                                                                                                                                                                                                 |
| `DOMException`                                       | Both threads, with `name`, `message` and the legacy `code`                                                                                                                                                                                                                                                |
| `URL` / `URLSearchParams`                            | Standards-following, with `URL.createObjectURL()` for a `Blob`                                                                                                                                                                                                                                            |
| `localStorage`                                       | `LynxLocalStorage`, or `LynxSecureStorage` for secrets                                                                                                                                                                                                                                                    |
| `navigator.bluetooth`                                | `LynxBluetooth`, with `scan()` in place of `requestDevice()`                                                                                                                                                                                                                                              |
| `navigator.geolocation`                              | `LynxGeolocation`, with `permissions.location`; `state()` in place of `navigator.permissions.query()`                                                                                                                                                                                                     |
| `navigator.clipboard`                                | `LynxClipboard`                                                                                                                                                                                                                                                                                           |
| `navigator.vibrate()`                                | `LynxHaptics`                                                                                                                                                                                                                                                                                             |
| `DeviceMotionEvent` / `DeviceOrientationEvent`       | `LynxMotion`, with `"motion": true` (and `permissions.motion` for `steps()`, plus `permissions.stepHistory` for Android's `stepsBetween()`)                                                                                                                                                               |
| `navigator.credentials` (WebAuthn, passkeys)         | None. For a local check that the person is there, not a credential a server verifies, `LynxBiometrics`                                                                                                                                                                                                    |
| `window.open` / `location.href = url`                | `LynxLinking.openURL()`, or `openInApp()` for a browser sheet                                                                                                                                                                                                                                             |
| `navigator.share()`                                  | `LynxShare.share()`, with files as `{ blob, name }`                                                                                                                                                                                                                                                       |
| `<input type="file">`, downloads                     | `LynxFilePicker.pick()` and `save()`                                                                                                                                                                                                                                                                      |
| `BarcodeDetector`                                    | `LynxBarcodeScanner.scan()`, with `permissions.camera`                                                                                                                                                                                                                                                    |
| `MediaRecorder` / `getUserMedia()` (audio)           | `LynxAudioRecorder.start()`, with `permissions.microphone`                                                                                                                                                                                                                                                |
| `<audio>` / `new Audio()` / `navigator.mediaSession` | `LynxAudioPlayer.load()` and `play()`, with `remoteCommands()` for the lock screen's buttons; `"backgroundAudio": true` to play on in the background                                                                                                                                                      |
| `navigator.contacts` (Contact Picker API)            | `LynxContacts.pick()`, which needs no permission; `getAll()` with `permissions.contacts`                                                                                                                                                                                                                  |
| `NDEFReader` (Web NFC)                               | `LynxNfc.read()`, `write()` and `scan()`, with `permissions.nfc`                                                                                                                                                                                                                                          |

## Code Shared with a Web App

A library of stores and services that a web app also imports extends `@blotch/angular-lynx/tsconfig.shared.json` in its own `tsconfig.json`. The preset swaps TypeScript's `dom` library for the globals the main thread has (`main-thread-globals.d.ts`, the `types` entry `@blotch/angular-lynx/main-thread-globals`), typed as Lynx has them, so `document`, `window`, `localStorage`, `FormData`, `crypto.subtle`, `AbortSignal.timeout()`, `console.assert()`, a third argument to `setTimeout`, Error's `cause` option, a `TextDecoder` label other than UTF-8's, and the fetch options Lynx's HTTP service doesn't apply as protections (`redirect` other than `'follow'`, `mode` other than `'cors'`, `integrity`) are type errors; `EventSource` and `WebSocket` are declared. A call that needs one of those options belongs in the web app; one that stays in the library and only runs on the web takes `// @ts-ignore` with its reason, since the web app's compile of the same file accepts the line and would reject an unused `// @ts-expect-error`. Its `lib` is ES2025 and the ES2026 methods the build adds, without what the engine can't have (resizable `ArrayBuffer`, `Float16Array`, `Atomics`, the RegExp `d`/`v` properties). It needs `moduleResolution` `bundler` or `node16` (node10 finds its types but not Angular's entry points), and sets `skipLibCheck`, which skips the library's own `.d.ts` files too. It only checks the library, and only when the library's own `npx tsc -p libs/shared` runs, in CI or a lint script, apart from the app builds: the apps still compile its files with their own config, so without that step the preset does nothing. `Intl` stays typed (TypeScript's base library declares it), and Lynx has it only with the build's `intl` option. The types can't see the RegExp `d`/`v` flags in literals either, Error's `cause` passed through loosely typed arguments, or a global looked up by name (`globalThis[name]`). Setting `lib` and `types` in the library's config replaces the preset's, for one that wants the DOM back.
