# Lynx Elements

## Importing

```typescript
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';

@Component({
  imports: [LYNX_ELEMENTS],
  // ...
})
```

`LYNX_ELEMENTS` is an array of directives providing type-checking and IDE support for all Lynx elements. `ng test` and the editor need it. `ng build` and `ng serve` don't: in a component that doesn't import it, they accept Lynx's elements and the attributes its directives declare, but nothing typed (`[src]="42"` passes there). They report Angular's other unknown-element and unknown-property errors (NG8001, NG8002), such as a component left out of `imports`, a mistyped input or `<image [srcc]>`, as warnings with a code frame, and the build passes. The `elementChecks` build option makes them errors (`"error"`) or leaves them out (`"off"`); see [build-configuration.md](build-configuration.md). The attributes every element takes (`accessibility-label`, `flatten`, `consume-slide-event`, …) are accepted on a component's host and on `canvas` too. An attribute Lynx reads that the directives don't declare is bound with `[attr.name]`, and a native element of the app's own needs a directive of its own that selects its tag, or `CUSTOM_ELEMENTS_SCHEMA` on the components that use it.

At runtime, Angular makes no directive for an element whose directive only declares its attributes (every element's but `<input>`'s and `<textarea>`'s): the renderer sets the attributes itself, so a screen of many elements builds faster. So `viewChild(LynxView)`, `inject(LynxText)` and a test's `By.directive(LynxImage)` find nothing. Reach an element through a template reference instead: `viewChild('card', { read: ElementRef })`. A directive of your own that declares one of the element's attributes as an input (`accessibility-label`) takes that binding, and the element doesn't get it, as with a directive's input on the web; bind `[attr.accessibility-label]` in the directive's `host` if the element needs it too.

`ng build` and `ng serve` also build each static part of a template with Lynx's element calls directly, as ReactLynx's snapshots do: under an element, the `<view>`, `<text>` and `<image>` elements and plain text with no binding, listener, template reference or directive, and nothing dynamic inside them, become native elements with no node of Angular's. An element with an `id`, `data-*`, `hidden`, `alt`, `role`, `aria-*` (the ones the renderer maps) or `accessibility-traits` attribute, or an inline style with `display`, `env()`, `calc()`, `var()` or a custom property, stays Angular's, and so does every element of a component whose imports the build can't read the selectors of. Nothing in Angular can name a static element, but on a device a `document:` or `window:` listener's `target` for a touch on one is its nearest Angular element (see [events-and-interactions.md](events-and-interactions.md)). An element's `querySelector()` (or `querySelectorAll()`, `parentNode`, `nextSibling`) can still return one: the runtime then gives every element of that block a wrapper, as Angular's elements have, so the one returned works like any other, and keeps its content and what you changed on it when it's removed and put back somewhere, or its parent is emptied for `createComponent(…, { hostElement })`. So does one a main-thread script reaches through `event.target` or its own `querySelector()` and sets an attribute or style on (see [events-and-interactions.md](events-and-interactions.md)). Give an element a template reference to keep it Angular's from the start. `ng test` builds templates as Angular does, so a spec sees every element as before.

They also draw a `<text>` that holds only text with interpolations in it, `<text>{{ name() }}</text>`, `<text>Total: {{ n }}</text>` or `<text>{{ done }}/{{ total }}</text>` (pipes included), as the `<text>`'s own `text` attribute, as ReactLynx does `<text>{name}</text>`: Angular makes no text node for it, which saves about 4 µs of the main thread's JavaScript a text on the iOS Simulator, and each value is still compared on its own. The runtime turns it back into a text of the `<text>`'s when it can't be drawn that way (a child put in beside it, the `<text>` going in another text, Lynx for Web). A `<text>` with an element or a second text in it, one a directive or component of the template could match, an i18n text and an app that renders on the server keep Angular's text node. Nothing in a template can tell, and `ng test` keeps the text node.

## Available Elements

| Element                  | Purpose                                      | Key Attributes                                                                                                           |
| ------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `<view>`                 | Container (like `<div>`)                     | —                                                                                                                        |
| `<text>`                 | Text display (required for all text)         | `text-maxline`                                                                                                           |
| `<image>`                | Image display                                | `src`, `mode` (`aspectFit`/`aspectFill`/`scaleToFill`/`center`)                                                          |
| `<scroll-view>`          | Scrollable container                         | `scroll-orientation` (`vertical`/`horizontal`)                                                                           |
| `<list>`                 | Virtualized list                             | `list-type` (`single`/`flow`), `span-count`, `scroll-orientation`                                                        |
| `<list-item>`            | List item (must be direct child of `<list>`) | `item-key` (unique; a string or number)                                                                                  |
| `<input>`                | Text input field                             | `type` (`text`/`number`/`password`/`tel`/`email`/`digit`), `placeholder`, `confirm-type`                                 |
| `<textarea>`             | Multi-line text input                        | `placeholder`                                                                                                            |
| `<overlay>`              | Modal overlay (outside document flow)        | `visible` (boolean attribute)                                                                                            |
| `<blur-view>`            | Blurs what's behind it; Liquid Glass on iOS  | `blur-effect`, `blur-radius`, `blur-material`, `glass-style`, `glass-tint-color`                                         |
| `<frame>`                | Embedded Lynx page                           | `src` (URL to `.lynx.bundle`)                                                                                            |
| `<svg>`                  | Inline SVG rendering                         | `content` (SVG string)                                                                                                   |
| `<canvas>`               | 2D and WebGL2 drawing surface                | `width`, `height` (drawing buffer, in pixels)                                                                            |
| `<apple-sign-in-button>` | The Sign in with Apple button                | `type` (`signIn`/`continue`/`signUp`), `button-style` (`black`/`white`/`whiteOutline`), `corner-radius`                  |
| `<pay-button>`           | Apple Pay's or Google Pay's own button       | `type` (`plain`/`buy`/`book`/`checkout`/`donate`/`order`/`subscribe`), `button-style` (`black`/`white`), `corner-radius` |
| `<add-to-wallet-button>` | Apple Wallet's or Google Wallet's own button | `accessibility-label` (Android only)                                                                                     |
| `<map-view>`             | A map: Apple's on iOS, Google's on Android   | `camera`, `markers`, `lines`, `show-location`, `color-scheme`, `enable-gestures`                                         |
| `<block>`                | Grouping container                           | —                                                                                                                        |
| `<raw-text>`             | Unprocessed text                             | —                                                                                                                        |

## Element Rules

- **Put visible text in `<text>`** — raw text straight in a `<view>` is drawn in an anonymous `<text>`, which inherits text styles (see "Raw text in `<view>` gets an anonymous `<text>`" in [lynx-gotchas.md](lynx-gotchas.md))
- **Common HTML tags render as Lynx elements** (see [HTML tags](#html-tags)). Other unknown tags become `<view>`, with a console warning (invisible on device) when the tag has no hyphen, since that's likely a misspelled element. A component's host becomes a `<view>` too, without a warning (as does `<router-outlet>`), unless the component calls `registerHostElement()` (see "A component's host is a real `<view>`" in [lynx-gotchas.md](lynx-gotchas.md))
- **A native element of the app's own needs `registerNativeElement('native-switch')`**: a `LynxUI` the host registers under a tag is otherwise a `<view>` like any unknown tag. The tag needs a hyphen, and can't be one the runtime creates itself or a `registerHostElement()` component's. Register only tags the host has: on Android an element nothing is registered for stops the elements after it from rendering. Type it like the runtime's own elements: a directive with `selector: 'native-switch'` and `inputs` that extends `LynxElementAttributes`, and its events in `HTMLElementTagNameMap` as `LynxTagElement<WithPrefixes<{ bindchange: LynxEvent<Detail> }>>`
- **A native element that shows its children outside the page** (a system sheet, a popover, a dialog) subclasses the shell's `HostElementUI` (iOS: instead of `LynxUI<UIView>`; Android: instead of Lynx's `UIView`) and calls `showChildren(in:)` / `showChildren(container)` when its container appears and `returnChildren()` once it's gone. Children whose views a plain `LynxUI` moves out of the LynxView draw but get no taps: Lynx hit-tests from the page's root view. In the container, a child's touches read as they do on the page: `x`/`y` from the child, `pageX`/`pageY` where the finger is from the Lynx view's top left (in any container, a `PopupWindow` or a centered dialog too). The element keeps the size its CSS gives it on the page, so give it the container's width and keep it off screen (`absolute`, below the page); style the element as on the page: on both platforms its background, border, box shadow and `outline` go into the container with it.
- **The desktop-only elements are `<view>`s on iOS, Android and the web.** `<title-bar-view>` (drags the window) and `<cover-view>` (draws above a `<webview>`) exist only in Lynx's Windows and macOS apps. Elsewhere the runtime creates a `<view>`, which keeps their content and layout, but a CSS rule naming the tag (`title-bar-view { … }`) doesn't match it: style them with classes
- **Write a true/false attribute bare for on and `"false"` for off, or bind it**, on any element: `<scroll-view bounces="false">`, `<video muted loop>`, `<list sticky>`, `<text text-selection>`. A strict template accepts the static forms, which read as Angular's `booleanAttribute` reads them, not as HTML does (where any value is on): the renderer hands Lynx `true` or `false`, so a `[muted]` selector doesn't match `muted="false"`
- **A binding that is `undefined` from the start is left out, if the element wasn't given the attribute another way** (a static `type="email"` beside `[type]` is taken away; a `<text>`'s `[text]` is always sent), so a component can pass an optional input straight on (`<textarea [confirm-type]="confirmType()">`, with `confirmType = input<LynxTextarea['confirm-type']>()`) and the element keeps its default. Once it has had a value, `undefined` takes it away, which resets it in Lynx, and not always to the state it started in: on Android a `<textarea>` whose `confirm-type` is cleared still closes the keyboard on Enter instead of adding a line, so don't clear one on a live field
- **`<page>` is implicit** — one per app, created by the runtime as the root element
- **Images default to `scaleToFill`** (stretched, like the web's `object-fit: fill`). Set `mode` for `aspectFit` or `aspectFill`: CSS `object-fit` doesn't work
- **`<input>` and `<textarea>` have no border and are one line of text tall.** Size and outline them with classes (`h-10 border border-zinc-200`)
- **ARIA works where Lynx has an equivalent.** On iOS and Android the renderer gives `aria-label` as `accessibility-label`, `aria-labelledby` as `accessibility-label` too (the text of the elements whose `id`s it names, or their own `aria-label`, an element inside them read by its own `aria-label` or `alt` and skipped when it's `aria-hidden="true"` unless the element named is hidden itself, a blank `aria-label` giving way to the text, kept current as that text changes or an element with the id appears; it comes before the element's own `aria-label`, as in a browser, which is the label while the ids name no text, and an id with `#`, `.`, `[`, `>` or `,` isn't found), `aria-hidden="true"` as `accessibility-elements-hidden`, `aria-modal="true"` as `accessibility-exclusive-focus`, `aria-valuetext` as `accessibility-value`, `aria-selected`/`aria-disabled` as the `selected`/`disabled` traits (iOS only), `aria-pressed="true"` as the `selected` trait too, and `role` as traits plus `accessibility-element` (`button`, `img`/`image`, `heading` with `accessibility-heading`, `link`, `searchbox`, `tablist` as `tabbar`, `switch`/`checkbox`/`menuitemcheckbox` as `button` plus `accessibility-role-description`, `progressbar`/`meter`, `tab`/`radio`/`menuitemradio`/`menuitem`/`option` as `button` with a role description for TalkBack, `slider`/`spinbutton`/`combobox`/`textbox` with one, and `none`/`presentation` as `accessibility-element="false"`) (`lynx-element/aria.ts`). Lynx has no checked, pressed, expanded, invalid, busy or range state, so those are words in `accessibility-value`: `aria-checked` ("Checked", "Unchecked", "Partially checked", "On"/"Off" on a switch), `aria-pressed` ("Pressed", "Not pressed"), `aria-expanded` ("Expanded", "Collapsed") and `aria-valuenow` (a percentage of `aria-valuemin`..`aria-valuemax`, 0..100 by default, for a progress bar, meter or slider, else the number), then `aria-invalid` ("Invalid", for a refused field; `"grammar"`, `"spelling"` and any value but `"false"` or empty count too) and `aria-busy="true"` ("Busy", for a control whose action is under way; read when the screen reader reaches it, so `announce()` the moment it starts if that matters), joined with ", ". On iOS a text field's value is its text, which a value would replace, so an `<input>`'s or `<textarea>`'s state words follow its label (its own `accessibility-label`, then ARIA's, or its placeholder) in `accessibility-label` instead ("Email, Invalid"), and the app's own label comes back once they go; on Android they stay in its value, which TalkBack reads beside the text. The word is all a screen reader hears for `aria-invalid`: iOS has no invalid trait and Lynx 4.1 can't set Android's `setContentInvalid()`, so don't add your own "Invalid". On Android, which has no selected or disabled state, `aria-selected`/`aria-disabled` add "Selected"/"Disabled" after the other words ("Checked, Disabled"). An `aria-valuetext` replaces all of these words. The words are English: translate them with `provideAccessibilityWords({ checked: …, percent: (n) => … })`, or a function of them, which runs as the app starts so `$localize` sees the translations main.ts loaded (`ACCESSIBILITY_WORDS`; dolan's checkbox, switch and slider use them too). Android reads a value on 11+ only. The app's own Lynx attribute wins whichever came first (its own `accessibility-value` over a state's), its own `accessibility-traits` replace the role's, and the ARIA states add to them. `aria-live`, `aria-describedby`, `aria-current`, `aria-controls` and the container roles do nothing; announce with `LynxAccessibility.announce()`. There's no swipe to adjust a `role="slider"` (no `adjustable` trait): give it `accessibility-actions`. A static element with an ARIA attribute stays Angular's, so the build doesn't skip the mapping. On Android, `accessibility-elements-hidden` (and so `aria-hidden`) hides the element and what's inside it from TalkBack too (checked with TalkBack 17 on Android 17); `uiautomator dump`, Maestro and Appium list views that aren't important for accessibility, so they still show the children. `visibility: hidden` on a `flatten="false"` `<view>` also takes a subtree out and keeps its layout; opacity, even 0.01, takes nothing out. The web preview leaves ARIA to the browser. Testing Library reads `role` and `aria-*` itself, so a spec's `getByRole` found them before a device did: check `accessibility-label`/`accessibility-traits`/`accessibility-value` on the element to see what a screen reader gets. `getByRole`'s `name` leaves out a text field's state words, as on the web (`{ name: 'Email' }` for "Email, Invalid", `{ name: 'Country' }` for a combobox's "Country, Collapsed"), while `getByAccessibilityLabel` matches the whole label
- **A modal's exclusive focus ends when it leaves the page.** While an element with `accessibility-exclusive-focus` (or `aria-modal="true"`) is on screen, a screen reader reaches only what's inside it. When an `@if` or a route removes it, or something that holds it, the renderer turns the focus off first and flushes that change on its own, so TalkBack on Android reaches the rest of the page again. Lynx's Android helper forgets an exclusive element only when the attribute goes off or its view is destroyed, and drops the change if it arrives in the same flush as the removal. Nothing to do in the app: don't clear it by hand before closing.
- **Send the screen reader back when a modal closes.** In a modal of your own, call `injectReturnFocus()` from `@blotch/angular-lynx` in its component, `.opened()` as it starts to open, and `.closed()` in the same turn as the change that hides it. It goes back to the control the user activated last, up to 5 seconds before the modal opened. When that control goes away, or the modal opens later or by itself, pass a function that gives a selector, such as a `returnFocus` input: the element may appear only as the modal closes. Don't time it with `setTimeout`. dolan's dialogs and sheets have it built in (`npx @blotch/dolan add dialog`).
- **While a modal with exclusive focus is open, the fields behind it are hidden too.** Lynx's exclusive focus keeps a screen reader in the modal for `<view>`s and `<text>`s, but on Android a native `<input>` or `<textarea>` behind it stayed reachable. The renderer hides those fields (as `accessibility-elements-hidden`) while the modal is open, and gives each its own value back when it closes; a field's own `aria-hidden` set meanwhile is kept for then. On iOS, Lynx hides everything beside the modal and its parents itself, but only if VoiceOver is already running when the modal opens: an accessibility snapshot taken with VoiceOver off, such as one from an iOS UI test, still shows the page behind it.
- **`accessibility-traits` is a single trait on Android.** `button,selected` works on iOS only: Android reads the list as no trait, so the element stops being a button. For state that changes, bind `[lynxAccessibilityTraits]="{ selected: chosen() }"` (part of `LYNX_ELEMENTS`), which adds the trait after the element's own on iOS and leaves Android's alone
- **A heading takes two attributes:** `accessibility-traits="header"` (iOS) and `accessibility-heading` (Android, which reads only the `none`, `image` and `button` traits). Both make `getByRole('heading')` find it. `accessibility-status="Unread"` is read before the label on both (`'Unread, Inbox'`; give a `<text>` with one an `accessibility-label`, as iOS then skips its text), and is part of the name `*ByRole` matches. `accessibility-role-description` (`'switch'`, `'checkbox'`, `'progressbar'`…) names the control for TalkBack, and gives `*ByRole` that role
- **An accessibility element's children are elements of their own on Android.** VoiceOver reads only the element, but TalkBack (with the page's default `enableA11y`) stops on each `<text>` inside it again, with the same words and no click: a labeled button is two stops, a labeled banner with a heading and a line three. When the element's `accessibility-label` already says what a text inside does, give that text `aria-hidden="true"`; a text that's the element's only words stays. `accessibility-element="false"` works too, as `ui-button`'s (with an `accessibility-label`), `ui-tab-bar`'s and `ui-dock`'s texts have it, but in Lynx Explorer only on a screen built while TalkBack was on: it needs the accessibility delegate Lynx gives a view then, where `accessibility-elements-hidden` sets the view's importance itself
- **TalkBack started with the app open works in the app's own build, not in Lynx Explorer.** Lynx's Android readies an element for TalkBack when it builds it: while touch exploration is on it makes every element a real view (no flattening) and gives each view its accessibility delegate (`LynxUIOwner.createUI`, `LynxAccessibilityWrapper.shouldCreateNoFlattenUI`, and the lazily made `LynxAccessibilityHelper`). It never goes back over what's there, so the shell does when touch exploration turns on (`ScreenReaderCatchUp.kt`, a few milliseconds a frame; `Readied … elements for the screen reader` in logcat, tag `AngularLynxShell`). In Lynx Explorer, in a host app without that file, and in an app built before it (build it again with the current `@blotch/angular-lynx-native`; an ejected project needs the file and its calls in `MainActivity.kt` copied), a screen built while TalkBack was off stays as it was: a `<text>` without `flatten="false"` can't be reached (even with `accessibility-element="true"`, which doesn't stop flattening), a button doesn't answer TalkBack's click (`ACTION_CLICK` returns false), and traits, `accessibility-heading` and `accessibility-element="false"` aren't applied. There, force-stop the app and turn TalkBack on before opening it. What the shell leaves on such a screen: an `<image>` with no `accessibility-*` attribute, so one labeled only later can't be reached (label it from the start or add `flatten="false"`), and a plain `<view>` around a native element (a field, a list, a video), which is still read, but not kept together as one group. A labeled element around a focused field or an open `<overlay>` waits for the field to lose the focus or the overlay to close. Switch Access and Voice Access don't turn touch exploration on, so Lynx never readies a screen for them, whenever they start
- **VoiceOver takes each view directly inside a `tabbar` element for a tab**, even one that's no element: put the trait on the row whose children are the tabs, and give a decoration in that row (a selection capsule) `accessibility-elements-hidden="true"`, or VoiceOver reads it as an unlabeled button
- **Android hides Lynx's elements from UiAutomator while TalkBack is off.** With `enableA11y` (the default), Lynx flattens the page into its parents' drawing until a screen reader is on, so `uiautomator dump` and Maestro see only views Lynx keeps (`flatten="false"`, an opacity, a transform). That includes a flattened `<view>` with an `accessibility-label`, which is missing with its label. So in a UI test (Maestro, Appium), give every element a flow reads or taps `flatten="false"`, as AngularLynx's own e2e fixtures do; iOS doesn't need it. Read the tree with TalkBack on: Lynx's delegate then calls `setVisibleToUser(false)` on every view that isn't an accessibility element, such as a pushed page's full-screen container, and `uiautomator dump` skips everything under a node that isn't visible (Android's `AccessibilityNodeInfoDumper` logs `Skipping invisible child`). TalkBack doesn't skip it. Walk `UiAutomation.getRootInActiveWindow()` yourself
- **iOS leaves the keyboard out of screenshots while a password field has focus.** With an `<input type="password">` focused, `simctl io screenshot` and XCTest's captures (so Maestro's `takeScreenshot` too) draw neither the field's dots nor the keyboard: the capture shows an empty field, and an `avoid-keyboard` page still moved up as if the keyboard had gone. It's still there. A tap a flow sends to a button the capture shows under it lands on the keyboard and types a letter into the field, so the tap looks lost. Read the tree instead (`maestro hierarchy` lists the keyboard and the field's value), and swipe the page to put the keyboard away before tapping what it covers: a Maestro `swipe` that moves more than 45 pt (Lynx on iOS counts a shorter touch as a tap), or a tap on an empty part of the page above the keyboard. Don't use `hideKeyboard`: on iOS it's a swipe of about 3% of the screen, which Lynx takes as a tap in the middle of the screen. A person sees the keyboard and the dots

## HTML tags

A template written for the browser renders: the runtime creates the Lynx element each common HTML tag stands for.

| HTML tags                                                                                                                                                                                                          | Render as           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `div`, `section`, `article`, `aside`, `header`, `footer`, `main`, `nav`, `ul`, `ol`, `li`, `dl`, `dt`, `dd`, `form`, `fieldset`, `figure`, `figcaption`, `blockquote`, `address`, `hgroup`, `search`, `menu`, `hr` | `<view>`            |
| `span`, `p`, `h1`–`h6`, `a`, `button`, `label`, `strong`, `b`, `em`, `i`, `small`, `code`, `s`, `u`, `mark`, `sub`, `sup`, `abbr`, `cite`, `q`, `time`, `del`, `ins`, `kbd`, `samp`, `var`, `dfn`                  | `<text>`            |
| `img`                                                                                                                                                                                                              | `<image auto-size>` |

- **Text tags are a `<text>`:** text inside one shows, and a tag nested in one runs inline (`<p>Hi <strong>there</strong></p>` is one line). A `<view>` or `<image>` inside one is laid out inline.
- **Text and inline tags share a line.** In a block tag, a `<view>` or a component host, loose text and the inline tags beside it (`span`, `a`, `strong`, `b`, `em`, `code`, `label`…, not `p`, `h1`–`h6` or `button`) run on in one anonymous `<text>`: `<div>Hi <b>there</b></div>` is one line. In a flex or grid container, or a row, each is an item of its own, as on the web. The runtime tells them apart from the `display` the parent's classes, id and inline style can set, which the build lists for it (`globalThis.__angularLynxStyleIndex`), and regroups when they change. An `@if`/`@for` anchor between them stays in the line (as an empty raw-text, see [lynx-gotchas.md](lynx-gotchas.md)), so `{{ n }} @if (n !== 1) {items} @else {item}` is one line.
- **A space alone between two tags is dropped, as in any Angular app:** Angular's compiler (`preserveWhitespaces: false`, the default) deletes whitespace-only text nodes, so `<b>Name:</b> <span>{{ name }}</span>` draws "Name:Ada", in a browser too. The runtime draws whatever space reaches it: write it as `&ngsp;` (`<b>Name:</b>&ngsp;<span>`), inside a tag (`<b>Name: </b>`), or set `preserveWhitespaces: true` on the component.
- **Text styles inherit into HTML text tags and loose text**, through CSS variables: the build copies each inheritable declaration (`color`, `font-*`, `line-height`, `letter-spacing`, `text-align`, `text-decoration`, `text-shadow`, `direction`) to `--angular-lynx-<property>`, on the elements with such text inside (the runtime gives each one, and its ancestors, the class `_nginherit`, which an exact `class` check in a test sees), and those elements read the variable for each property their own rules don't set. They read the font family through a class, `_ngfont`, whose rule reads `--angular-lynx-font-family`, and every other property in their inline style: Lynx takes an inline `font-family: var(...)` as a font's name. A rule whose selector names `text`, such as the theme's `view > text`, isn't an HTML text tag's own, as on the web, so a `<p>` in `<view class="text-red-500">` is red, and one with no colored ancestor takes the page's color, which the theme sets. That holds for the family too: with `.card text { font-family: Arial }`, a `<p>` inside `.card` takes the family around it (the build follows the rule with `.card text._ngfont`, which reads the variable again), and only the Lynx `<text>`s draw in Arial. A tag's own rules win over such a rule too, as on the web: with `.card text { color: blue }` and `.red { color: red }`, a `<p class="red">` inside `.card` is red (the build follows the rule with `.card text._ngown`, which reads the variable the tag's own rules' copies set, and the runtime gives the tag `_ngown` and `_nginherit` only when a `text` rule with more than types sets a property its own rules set). That holds for a size too: under `.card text { font-size: 12px }`, a `<p>` with `.big { font-size: 2em }` draws at twice the size around it, and a `<small>`, `<sub>` or `<sup>` a size smaller than the text around it, with the text inside it, a `<b>` too (the override's `font-size` reads `--angular-lynx-own-font-size`, which the build copies each of the tag's own sizes to as written). A Lynx `<text>` with such text inside also gets the class `_nginherit-text`, which the copies of a `text` rule go on instead. An inline `style` or `[style.x]` binding passes styles down too: the runtime copies its text styles to the same variables (`<div style="color: red">` colors the `<p>` inside it). A Lynx `<text>` reads none, as before; it takes only `font-size` from its parent, which the build has Lynx inherit by default (the build plugin's `enableCSSInheritance` and `customCSSInheritanceList` change what it takes: `false` gives an unsized `<text>` the page's size). An HTML inline tag inside a Lynx `<text>` reads only the variables for what that `<text>`'s rules or inline style set (or those of an HTML tag between them), so `<text style="font-size: 18px">Total: <b>12</b></text>` draws both "Total:" and the `<b>` at 18px. A relative size (`2em`, `150%`) is copied as `1em`, the size of the reading tag's parent, so `<p style="font-size: 2em">Total: <b>12</b></p>` draws the `<b>` at the `<p>`'s size, as on the web (it relies on the build's `font-size` inheritance; with it off, `em` is relative to 14px). That holds below a relative size on a `<view>` too: in `<div class="text-[2em]">a <small>b <b>c</b></small></div>` the `<b>` draws at the `<small>`'s size. A property the tag's own rules set stays its own: the build makes `<b>` and `<strong>` bold, so `<text style="font-weight: 300">plain <b>bold</b></text>` still draws the `<b>` bold. A property that none of them sets (the tag, an HTML tag between it and the `<text>`, or the `<text>`) draws as the `<text>` draws it: at the size it inherits (or the page's, with that inheritance off), at the `color` and `font-family` a `<text>` around it passes down, and at Lynx's default for the rest. So `<text>Total: <b>{{ sum }}</b></text>` stays one size. A rule that needs an ancestor (`.card .total`, a component's `:host .total`) counts only where the `<text>` has it. One for `:active` counts nowhere: while a finger is on a `<text>` whose `:active` rule sets its size, the tag in it stays at the default, so the two don't match. The same goes for an HTML text tag's own rules: `.card b { font-size: 24px }` sizes only a `<b>` inside `.card`, and a `<b>` elsewhere takes the size of the text around it. There an `:active` rule does count, so `b:active { color: red }` keeps every `<b>` from inheriting its color.
- **An inline tag in a line draws no box** on iOS and Android: its background shows behind its letters, without padding, borders or rounded corners. A lone inline tag (a badge alone in a `<div>`) is a box of its own and keeps them.
- **An `<img>` sizes to its picture** until CSS gives it a size (`auto-size`), and its `alt` becomes `accessibility-label`.
- **HTML's `hidden`** (`hidden`, `[hidden]="!open()"`) hides any element with `display: none; overflow: hidden`, ahead of the element's own inline style.
- **The element's `tagName` is the Lynx element** (`'text'` for a `<p>`). Type selectors still match the HTML tag (`p { … }`, see [styling-and-css.md](styling-and-css.md)). `RouterLink` treats an `<a>` as a plain element, so `<a routerLink>` navigates on a tap.
- **Inline text tags keep the browser's text styles:** the build plugin adds `b, strong { font-weight: bold }`, `em, i, cite, dfn, var { font-style: italic }`, `u, ins { text-decoration: underline }`, `s, del { text-decoration: line-through }`, `code, kbd, samp { font-family: Menlo, monospace }`, a smaller size for `small`, `sub` and `sup` (and lowered `sub`, raised `sup`) and black on yellow for `mark` to both bundles, ahead of the app's CSS, so the app's own rule or class for them wins. A `<u>` inside an `<s>` (or `<ins>`/`<del>`) gets both lines, from a two-class rule that beats an app's single class on either tag of the pair: `<u class="no-underline"><s>x</s></u>` still draws both lines on the `<s>`.
  - **An `<a href>` is a link, an `<abbr title>` dotted:** Lynx can't match `a[href]`, so the runtime gives an `<a>` with an `href` the class `_ngattr-a-href` (underlined, `#0000ee`, `#9e9eff` when the page is dark), and an `<abbr>` with a `title` `_ngattr-abbr-title` (dotted underline). An `<a routerLink>` writes no `href`, so it isn't styled as a link.
  - **A `<q>` draws quotation marks:** Lynx has no `::before` content, so the runtime puts its language's marks around its text itself (“ ” in English, ‘ ’ inside another `<q>`; « » in French; „ “ in German), the language being the nearest `lang` attribute on or above it, else `LOCALE_ID` (as `<html lang>` is on the web), as raw-texts at the ends of its `<text>` that Angular never sees: they aren't in its children or `nextSibling()`, but a test's `textContent` of the `<text>` includes them (`He said “hello”.`). CSS `quotes` changes them, as in a browser: a rule (`q { quotes: '«' '»' '‹' '›' }`, `none` for no marks), on the `<q>` or an element above it, or an inline style; the build lists the rules for the runtime, as Lynx drops the property. A rule the runtime can't tell applies (an attribute selector the build couldn't rewrite, a sibling or structural pseudo-class in its selector, a `@media`, a nested rule) or a `var()` value leaves the language's marks.
  - **Text inside a `<sub>`, a `<sup>` or a tag with a `vertical-align` moves with it:** in `x<sup>n<b>2</b></sup>` the "2" rises with the "n", and a `<sup>` in a `<sup>` rises by both, as in a browser. So does the text inside a tag the app's own rule or inline style moves by a length in `em` or `px` (`.exp { vertical-align: 0.5em }`), and of two rules for a tag, the one Lynx applies wins (`.note sup` over the build's `sup`). Lynx moves only the `<text>` that has the `vertical-align`, so on iOS and Android the runtime gives each HTML text tag inside one the whole distance as an inline `vertical-align`. Where it can't tell the whole distance, it moves the tag by the part it can, the distances of the tags between it and the one it can't follow (so a `<b>` in a `<sup>` still rises with the `<sup>`'s own text), and with none, the tag sits on the line on iOS. It can't follow a tag that moves by a value with no fixed length (`super`, a percentage, a `calc()`, `rem`), by a rule in a `@media`, nested or `!important`, or by a selector it can't fully check (an attribute selector the build couldn't rewrite, `:first-child`, `*`, a sibling); one moved by `em` above a tag with a size of its own, from a rule or an inline style (the tag's own size, or that of a tag in between, isn't measured against it); or one whose distance adds up with the others to both `em` and `px` (a `<sup>` in a tag raised `10px`). That last is a Lynx limitation: its `vertical-align` takes a single length, drops every `calc()`, inline or in a stylesheet, and no unit adds an `em` to pixels, so the `<sup>` rises by its own `0.4em` only. To raise it by both, raise the outer tag by an `em` distance instead, or give the `<sup>` a pixel distance of its own inline (`style="vertical-align: 6px"`). A tag's own inline `vertical-align` (`style` or `[style.vertical-align]`) adds to the tags around it, as in a browser: a `<b style="vertical-align: 2px">` in a tag raised `4px` moves `6px`. Where the two are in different units (an `em` of its own in a tag raised by pixels), it's the same Lynx limitation, and the tag keeps its own value alone.
  - **Limits:** text more than five `<small>`, `<sub>` or `<sup>` tags deep stays at the fifth's size. Android draws no dotted underline, and Lynx Explorer on Android has no monospace for `<code>` (the app's own build does).
- **No other browser styles or behavior:** an `<h1>` is the size of any text, a `<button>` has no border, `<a href>` opens nothing (open links with `LynxLinking`, see [http-requests.md](http-requests.md)), a `<form>` doesn't submit, and `disabled` doesn't stop a `<button>`'s taps.
- **Other HTML tags** (`table`, `tr`, `td`, `select`, `option`, `br`, `pre`, `details`, `iframe`, `audio`, `dialog`, `meter`…) render as a plain `<view>`, and the build warns about each (`htmlElementChecks` in [build-configuration.md](build-configuration.md); `"error"` fails the build). `LYNX_DRAWN_TAGS` (from `@blotch/angular-lynx`) lists the tags the runtime draws, and `lynxElementOf(tag)` returns the element it draws one as (`'view'` for `div`, the tag itself for a Lynx element) or `undefined` for a tag drawn as a plain `<view>`. Code that runs in Node (a lint rule, a script) can't load the runtime: it reads `@blotch/angular-lynx/drawn-tags.json`, an object from each drawn tag to its element. Both are the runtime's built-in mapping, what it draws a tag as when no registration of the app's changes it: they don't know a component's `registerHostElement()` (a component selecting `image` with a `view` host makes `<image>` a view) or a tag `registerNativeElement()` registers. Tags match by case, as the runtime looks them up: an SVG child (`linearGradient`) and a capitalized HTML tag (`DIV`) are plain views.
- **Lynx elements are still the better choice** in new code: `LYNX_ELEMENTS` types their attributes (`<image mode>`) and their events' `$event`, while an HTML tag's `$event` is typed as the DOM's. A Lynx attribute on an HTML tag (`<div [accessibility-label]>`) builds without a warning, since `ng build` gives each tag its element's attributes, but `ng test` reports it as an unknown property (NG8002): bind it with `[attr.accessibility-label]` in tested code.

## Usage Examples

### Basic Layout

```html
<view class="card">
  <image [src]="avatarUrl" mode="aspectFill" class="avatar" />
  <view class="card-body">
    <text class="title">{{ user.name }}</text>
    <text class="subtitle">{{ user.email }}</text>
  </view>
</view>
```

### Scrollable Page

```html
<scroll-view class="page" scroll-orientation="vertical">
  <view class="content">
    <text class="heading">Welcome</text>
    <!-- Content here -->
  </view>
</scroll-view>
```

```css
.page {
  height: 100vh; /* Required — scroll-view won't scroll without explicit height */
  width: 100vw;
}
```

### Staying at the End (chat, log)

`lynxStickToEnd` (`LynxStickToEnd`, `exportAs: 'lynxStickToEnd'`) keeps a vertical `<scroll-view>` at its end as it grows. Don't do it yourself with `layoutchange`, `contentsizechanged` and `scrollTo`. Android reports a new height before the view has taken it, so a `scrollTo` from that handler stops short. iOS sends the `scroll` that moves a growing view to its end before the `layoutchange` with its new height, so that scroll looks like the person leaving the end.

```html
<scroll-view
  scroll-orientation="vertical"
  style="height: 400px;"
  [lynxStickToEnd]="!loading()"
  #end="lynxStickToEnd"
>
  @for (message of messages(); track message.id) {
  <app-message [message]="message" />
  }
</scroll-view>
@if (!end.atEnd()) {
<view role="button" aria-label="Jump to latest" (click)="end.rejoin()">
  <text accessibility-element="false">Jump to latest</text>
</view>
}
```

- It jumps to the end when the content arrives, and glides as the content grows or the view shrinks (the keyboard comes out), at once under Reduce Motion.
- Bind the input to whether the content is there (default `true`): a loading placeholder isn't the arrival, and each time it turns `true` the view jumps to the end and follows again.
- Once the person scrolls back, it leaves them there until they scroll back to the end or the app calls `rejoin()` (call it when they send a message). `atEnd()` is `false` meanwhile: show a "jump to latest" button.
- Only `<scroll-view>`: a `<list>` has its own way of opening at the end (see [list-virtualization.md](list-virtualization.md)).

### List with Virtualization

```html
<list
  class="item-list"
  list-type="single"
  scroll-orientation="vertical"
  span-count="1"
>
  @for (item of items(); track item.id) {
  <list-item [item-key]="item.id" class="item">
    <text>{{ item.name }}</text>
  </list-item>
  }
</list>
```

For hundreds of items or more, add `recycle` to the `<list>` (`<list recycle>`), or put `*lynxListFor="let item of items(); trackBy: byId"` on the `<list-item>` instead of `@for`: either builds an item only when the list asks for it and reuses the views scrolled away (see [list-virtualization.md](list-virtualization.md)).

The build includes `<list>`'s code only where a module names `'list'` in quotes, as a template with a `<list>` does, so an app without one doesn't carry it. A `<list>` made from a tag built at runtime is a plain `<view>` (with a console warning) unless a module naming `'list'` has already run (one in a lazy route that hasn't loaded doesn't count, since the code comes in as the module runs); otherwise call `ɵenableList()` from `@blotch/angular-lynx` first.

### Overlay Modal

```html
<overlay [visible]="showModal()">
  <view class="absolute inset-0 bg-black/40" (bindtap)="closeModal()" />
  <view class="bg-card absolute bottom-0 w-full" (catchtap)="$event">
    <text class="modal-title">Title</text>
    <text class="modal-body">Content here</text>
  </view>
</overlay>
```

An overlay's content is full-screen by default. Lynx itself lays `<overlay>` out at 0×0 and sizes only its first child, at the window's size, ignoring the overlay's own `position`, `width` and `height`; a second child, or an absolutely positioned first one, was laid out against the 0×0 box. So the runtime puts every child of an `<overlay>` in a `<view>` of its own, `width: 100%; height: 100%`, which is the overlay's only child: siblings (a scrim, then a sheet) stack in it as in any `<view>`, an `@if` straight under `<overlay>` works, `absolute` children position against the screen, and `h-full` resolves to it. Don't style the overlay itself for size (`position: fixed`, `100vw`/`100vh`) or add a full-size first child by hand: neither is needed.

That view is a real element. An `overlay > view` selector and the overlay's `firstElementChild` find it rather than your first child (select by a class on your own element, or go through it: `overlay > view > view`), and `parentNode` of an overlay's child is it, not the overlay. Specs that found a backdrop with `overlay > view` need the extra step. `LynxPortal`'s overlays get it too.

While the overlay's `events-pass-through` is on (`[events-pass-through]="true"`, a bare `events-pass-through`, or `[attr.events-pass-through]="on || null"`), the view has no size of its own and is as big as its content, so touches on the empty area reach what's under the overlay; a full-screen view would take them all.

In the apps `ng build --platform` makes, an overlay covers the whole screen, under the status bar and the home indicator or navigation bar: pad its content with `env(safe-area-inset-*)` (see the Safe Area section of [styling-and-css.md](styling-and-css.md)).

### The Sign in with Apple button

`<apple-sign-in-button>` is the button that starts `LynxAppleSignIn.signIn()`, drawn as Apple's guidelines (which App Review checks) ask, so don't draw one by hand:

```html
<apple-sign-in-button
  type="continue"
  button-style="black"
  class="h-12 w-full"
  (bindtap)="signInWithApple()"
/>
```

- **In the iOS app built with `"signInWithApple": true`** it's iOS's own `ASAuthorizationAppleIDButton`, whose title follows the phone's language. **Everywhere else** (Android, the web preview, Lynx Explorer, an iOS app without the option) the runtime draws the same logo, title, colors and corners in a `<view>`. Its title is iOS's wording in the app's `LOCALE_ID` (which `provideLocale()` sets from the phone), or English for a language iOS has no title in.
- **Give it a size with classes or an inline style:** it has none of its own (Apple asks for at least 140 × 30; 44 tall is usual), and a type selector (`apple-sign-in-button { … }`) doesn't match the drawn one, which is a `<view>`. It takes no children. `corner-radius` is in points (6 by default).
- **Pick `button-style` for the background:** `white` or `whiteOutline` on a dark one, `black` on a light one; switch it with `LynxTheme.appearance()` when the app follows dark mode.
- **Write the tag out in a template:** the build includes the button's code only where a module names `'apple-sign-in-button'` in quotes. One made from a tag built at runtime is a plain `<view>` (with a console warning) unless a module naming it has already run (not one in a lazy route that hasn't loaded); otherwise call `ɵenableAppleSignInButton()` from `@blotch/angular-lynx` first.
- **In specs** the testing library's fake module makes it iOS's element (`document.querySelector('apple-sign-in-button')`, no text inside); after `setAppleSignInAvailable(false)` it's the drawn one, which `getByText('Sign in with Apple')` finds (`'Se connecter avec Apple'` with a `fr` `LOCALE_ID`).

### The Apple Pay and Google Pay button

`<pay-button>` starts `LynxPay.pay()`. Both companies require their own button, so don't draw one by hand:

```html
@if (availability.value() !== 'unsupported') {
<pay-button type="buy" class="h-12 w-full" (bindtap)="buy()" />
}
```

- **It's there only in apps built with `pay` in angular.json.** Elsewhere it's an empty `<view>`, so show it only where `LynxPay.availability()` isn't `unsupported`. Keep it for `setupNeeded`: the person can add a card from it.
- **Give it a size with classes or an inline style:** it has none of its own. It takes no children, and its words are in the phone's language.
- **Set `corner-radius` for the same look on both:** Google's button has round ends by default and Apple's doesn't. `button-style="white"` is for a dark background.
- **In specs** find it with `document.querySelector('pay-button')`. After `setPayAvailability('unsupported')` it's an empty view.

### The Add to Wallet button

`<add-to-wallet-button>` starts `LynxWalletPasses.add()`. Both companies require their own button, so don't draw one by hand:

```html
@if (canAdd.value()) {
<add-to-wallet-button class="m-2 h-12 w-72" (bindtap)="add()" />
}
```

- **It's there only in apps built with `walletPasses` in angular.json.** Elsewhere it's an empty `<view>`, so show it only where `LynxWalletPasses.canAdd()` is true.
- **Give it a size with classes or an inline style:** it has none of its own, so without one it has no height. 48 tall, 240 wide or more, and 8 clear on every side (Google's rules; Apple names no size). Apple's button fills it. Google's is never stretched: it's 280 wide, or 240 in a narrower element, and stays in the middle. It takes no children, and has no options for its look.
- **On Android, give `accessibility-label` in the person's language:** Google's words are a picture, which a screen reader can't read, so it says "Add to Google Wallet" in English without one. iOS reads Apple's own words.
- **In specs** find it with `document.querySelector('add-to-wallet-button')`.

### Maps

`<map-view>` is Apple's map (MapKit) on iOS and Google's (the Maps SDK for Android) on Android, with the same attributes, events and methods. Don't put a web map in a `<webview>` for one:

```html
<map-view
  #map
  class="h-80 w-full"
  [camera]="{ latitude: 51.5074, longitude: -0.1278, zoom: 12 }"
  [markers]="shops()"
  [lines]="[{ coordinates: route(), color: '#d6336c', width: 6 }]"
  accessibility-label="Map of our shops"
  (bindmarkertap)="open($event.detail.id)"
  (bindcameraidle)="load($event.detail.bounds)"
/>
```

- **Turn it on with `"map": { "androidApiKeyEnv": "GOOGLE_MAPS_API_KEY" }`** in the `build` target's options (or `androidApiKey` with the key itself; `"map": true` is enough for iOS alone, and an Android build then fails). Apple's map needs no key. Google's needs a Google Cloud project with billing on, the Maps SDK for Android turned on, and a key; its [usage and billing page](https://developers.google.com/maps/documentation/android-sdk/usage-and-billing) says what it charges for. The key is readable in the app either way, so restrict it to `appId` with each signing certificate's SHA-1, and to that one API. Google's terms also want the app's own terms of service to say it includes Google Maps. Without `map`, and in Lynx Explorer and the web preview, the element is an empty `<view>`.
- **Markers are `{ id, latitude, longitude, title? }`** (`LynxMapMarker`), each with its own `id`. `title` is what a screen reader says, so always give one; iOS writes it under the pin, and Android doesn't show it. Coordinates off the globe are left out.
- **Events:** `bindmarkertap` (`{ id }`), `bindmaptap` (`{ latitude, longitude }`, away from a marker), `bindcameraidle` (`{ latitude, longitude, zoom, bounds: { north, east, south, west } }`, as the map comes to rest, but never after a move with a key Google refused, so don't make the app wait for it) and, on an Android phone where Google Play services is missing or out of date, `binderror` (`{ code: 'unavailable', message }`). Use these rather than `bindtap`: a screen reader's press on a marker sends no `bindtap`.
- **Move it with `invoke()`:** `moveCamera` (`{ latitude, longitude, zoom?, smooth? }`) and `fitCoordinates` (`{ coordinates, padding?, smooth? }`, which takes the markers as they are). With markers, give it `padding: 48`: it fits the places, and a pin stands above its place, so the top one is cut off without room. Setting `[camera]` to the value it had doesn't bring back a map the person moved; `moveCamera` does.
- **`show-location` never asks for the permission.** It needs `permissions.location`: call `LynxGeolocation.requestPermission()` yourself, and the dot shows once it's allowed.
- **A drag on the map moves the map,** not the `<scroll-view>` or `<list>` it's in, and swipes back in a `<lynx-stack-outlet>` only from the screen's edge. `enable-gestures="false"` gives drags back to the page, and taps still arrive.
- **A refused Google key looks like an empty map with Google's logo,** where the markers and lines can be missing too. Google's library doesn't tell the app, so there's no event for it. Android's log says why.
- **Keep the app's UI off the map's bottom edge.** Apple's and Google's names are there, with Apple's legal link, and both companies require them to stay visible. On iOS they need a map of at least 200 × 100.
- **For directions, open the maps app** with `LynxLinking.openURL('https://www.google.com/maps/dir/?api=1&destination=51.5,-0.12')`, which needs neither `map` nor a key.
- **In specs** the element is there with its attributes; `tapMapMarker(mapElement, 'soho')` from the testing library taps a marker.

### Blur and Liquid Glass

`<blur-view>` blurs what's drawn behind it, in place of CSS `backdrop-filter`:

```html
<blur-view
  blur-effect="glass"
  blur-radius="12px"
  class="rounded-full px-4 py-2"
>
  <text>Now playing</text>
</blur-view>
```

- **`blur-effect`** picks iOS's look: `light`, `extra-light` or `dark`, the blur styles from before iOS 13, or `glass`, Liquid Glass. A `blur-effect="glass-container"` view around several glass views merges them, as iOS 26 draws a group of controls: the ones closer than its `spacing` reach toward each other, and join once the gap is under half of it.
- **iOS's glass follows the shape's size.** Up to 60px on its shorter side it's the thin glass of a control, which lets some of what's behind it through sharp. From about 105px it's the dense glass of a panel, fully frosted, darker in dark mode, with a wider shadow. `glass-style="clear"` is the same at every size and casts no shadow.
- **The web preview draws the same glass with WebGL,** fitted to iOS's pixels: its edge, shadow, blur, lens, merging and press. Each `glass-container`, and each glass view outside one, takes one of the page's WebGL contexts, and a browser allows about 16: with more than that on screen at once, the oldest fall back to a plain frosted blur.
- **Android draws a Gaussian blur of `blur-radius`.** The runtime lays a translucent tint over it to approximate `blur-effect`, `glass-style` and `glass-tint-color`, and a background, background image or shadow the app sets replaces that tint.
- **`blur-material`** (`ultra-thin`, `thin`, `regular`, `thick` or `chrome`) draws one of UIKit's adaptive materials, which follow light and dark mode, in place of `blur-effect` and `blur-radius`. Only the iOS app that `ng build --platform ios` makes has it: Lynx Explorer and Android ignore it, so set a `blur-effect` too.
- **Glass comes and goes smoothly in that iOS app.** Inside a `glass-container` that's already on screen, a glass view materializes when it's added or shown and dissolves when it's removed or hidden. Two glass views with the same `glass-effect-id` are one piece of glass changing shape when one goes and the other comes in the same update: inside a container, the first morphs into the second; elsewhere, such as a button and the menu it opens, the second takes over as the first's content fades out. Lynx Explorer pops glass in and out instead.
- `npx @blotch/dolan add glass` adds `<blur-view ui-glass>`, which picks the effect, material and tint for the platform, its version and the color scheme, so an app rarely sets these attributes itself.

### 2D with `<canvas>`

`getContext('2d')` is the web's CanvasRenderingContext2D, drawn natively: Core Graphics on iOS, `android.graphics.Canvas` on Android, the browser's canvas in the web preview, `null` in Lynx Explorer. Paths, `Path2D` (with SVG path data), `roundRect`, transforms, clipping, dashes, gradients (linear, radial, conic), patterns, shadows, every `globalCompositeOperation`, text with `measureText()`, `drawImage()` of images, `ImageBitmap`s and other canvases, and `getImageData()`/`putImageData()` all work. Chart, signature-pad and image libraries can draw with it.

```typescript
afterNextRender(() => {
  const canvas = this.canvas().nativeElement as unknown as HTMLCanvasElement;
  const context = canvas.getContext('2d')!;
  new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    // Setting the size clears the bitmap and resets the state.
    canvas.width = width * devicePixelRatio;
    canvas.height = height * devicePixelRatio;
    context.scale(devicePixelRatio, devicePixelRatio);
    context.fillStyle = '#4338ca';
    context.beginPath();
    context.roundRect(16, 16, width - 32, height - 32, 12);
    context.fill();
  }).observe(canvas);
});
```

- **Canvases off the page:** `document.createElement('canvas')` and `new OffscreenCanvas(w, h)` have 2D (and WebGL2) contexts, as three.js text labels and photo resizing need. Draw one with `drawImage()`, make it a pattern, upload it as a texture (three.js `CanvasTexture`, `texImage2D()` with the canvas), encode it (`toBlob()`, `toDataURL()`, `convertToBlob()`), or make an `ImageBitmap` of it (`createImageBitmap(canvas)`, `OffscreenCanvas.transferToImageBitmap()`, which clears it). A WebGL canvas's bitmap must be made in the task that drew it, unless `preserveDrawingBuffer: true`.
- **A `<video>` is an image too:** `drawImage(video, …)`, `createPattern(video, …)`, `texImage2D(…, video)` (three.js `VideoTexture`) and `createImageBitmap(video)` read the frame it shows, natively. `videoWidth`/`videoHeight` are 0 and `readyState` is `HAVE_NOTHING` until the first frame (`bindfirstframe` on the phone, which the web preview never fires: check `readyState >= HAVE_CURRENT_DATA`); until then nothing is drawn, as in a browser. A video its file says to turn (a portrait phone recording) is read turned, as it plays, and `videoWidth`/`videoHeight` are its turned size, as in a browser. The web preview's canvas APIs take a template's `<video>` and `<canvas>` too, and there, as on the phone, they're `instanceof HTMLVideoElement`/`HTMLCanvasElement`, a canvas's 2D context `instanceof CanvasRenderingContext2D`, and its WebGL2 context `instanceof WebGL2RenderingContext` (which has the WebGL constants, `WebGL2RenderingContext.FLOAT` and the rest), and what that context makes is an instance of WebGL's object classes (`WebGLBuffer`, `WebGLTexture`, `WebGLProgram`, `WebGLShader`, `WebGLUniformLocation`, `WebGLVertexArrayObject` and the rest), so twgl.js's `isTexture()` and the like work. On iOS and Android `WebGLRenderingContext` is there but nothing is an instance of it, as `getContext('webgl')` gives null. A video hidden with `display: none` is read too, as on the web. Lynx Explorer can't read one. The build includes what reads a `<video>` as an image only where a module names `'video'` in quotes, as a template's `<video>` does: one made from a tag built at runtime still plays, but it has no `videoWidth`, `videoHeight` or `readyState`, and a canvas on iOS or Android can't draw it (with a console warning; the web preview's canvas can), unless a module naming `'video'` has already run; otherwise call `ɵenableVideo()` from `@blotch/angular-lynx` first.
- **`createImageBitmap()`** takes a canvas, a Blob, a loaded `Image`, an `ImageBitmap` (a copy, with new options) or an `ImageData`, whole or cropped (`createImageBitmap(source, sx, sy, sw, sh, options)`, as for a sprite sheet; outside the source is transparent). The phone copies pixels it already has, so cropping a bitmap or an `Image` sends nothing again, and an `ImageData`'s bytes cross once.
- **Batched:** calls reach the phone once per task, except those that answer (`measureText()`, `getImageData()`, `isPointInPath()`), which send everything recorded first. Avoid them in a tight loop.
- **`filter`:** the CSS filter functions work (`blur()`, `drop-shadow()`, `sepia()`, …); `url()` is kept but not applied. Each filtered draw filters a canvas-sized layer on the main thread (two, when its shadow is cast from a shape far off the canvas, and a smaller one more for a blur or shadow at least 4 of that layer's pixels wide at a scale set by the filter's reach (on its own, a deviation past about 85 px), whose whole reach it takes in, as on the web; when the filter reaches past 256 px, each `drop-shadow()` moved by an offset casts from a layer of its own, the canvas moved back by the offset, so it reaches a shape however far off, as on the web, and doubles the work of the steps before it; only a filter's last three do, and an earlier one is still cut off at 256 px): filter one `drawImage()` of a canvas, big enough to hold any shape drawn off the canvas for its blur, not many small shapes.
- **Shadows:** a 2D shadow follows the shape's alpha (`globalAlpha`, a see-through color, an image's alpha) and `shadowBlur = 0` is sharp, as on the web. Each shadowed draw goes through a canvas-sized layer, on iOS and Android: for many shadowed shapes, draw them into a canvas and shadow one `drawImage()` of it.
- **`bitmaprenderer`:** `canvas.getContext('bitmaprenderer').transferFromImageBitmap(offscreen.transferToImageBitmap())` shows an OffscreenCanvas's frame, as on the web. The bitmap is detached (width 0 after), and the canvas shows it scaled to its CSS size and reads as it (at the bitmap's size). `transferFromImageBitmap(null)` clears it.
- **Not there:** `wordSpacing`, `fontKerning`, `fontStretch`, `fontVariantCaps`, `textRendering` (kept, no effect). Color emoji show only in a plain-color `fillText()`.
- A canvas has the kind of context it was first asked for: after `getContext('2d')`, `getContext('webgl2')` and `getContext('bitmaprenderer')` are `null`.
- **Write `<canvas>` out in a template:** the build includes the canvas element's code, and `OffscreenCanvas`, `ImageData`, `Image`, `HTMLImageElement`, `ImageBitmap`, `ImageBitmapRenderingContext`, `createImageBitmap()` and `document.createElement('canvas')`/`('img')`, only when a module names `'canvas'` or `'bitmaprenderer'` in quotes (a template's `<canvas>` does), one of those classes, or passes `'img'` to `createElement()`. Elsewhere those classes aren't globals. A `<canvas>` made from a tag built at runtime is a plain element (with a console warning) unless another module named `'canvas'`; call `ɵenableCanvas()` from `@blotch/angular-lynx` first.
- **`HTMLCanvasElement`, `HTMLVideoElement`, `ProgressEvent`, `WebGL2RenderingContext`, `WebGLRenderingContext`, `WebGLTexture` (and WebGL's other object classes) and `ResizeObserver` are globals on the main thread only where a module names them**, as `instanceof`, `typeof` and `new` checks do (three.js, twgl.js, ngxtension, angular-three all do). Reaching one by a name built at runtime (`globalThis['Resize' + 'Observer']`) finds it missing unless another module names it: call `ɵenableCanvasGlobals()` or `ɵenableResizeObserver()` from `@blotch/angular-lynx` first.
- **Write `'2d'` out where you ask for the context:** the build includes the 2D context only when a module of the app or its libraries names `'2d'` in quotes, or one of its classes (`Path2D`, `CanvasRenderingContext2D`, `CanvasGradient`, `CanvasPattern`, `TextMetrics`, which are globals only then), so an app that never draws in 2D doesn't carry it. On iOS and Android, a name built at runtime gets `null` and a console warning unless another module named `'2d'`; write the name out, or call `ɵenableCanvas2D()` from `@blotch/angular-lynx` before `getContext()`.
- **The native canvas code comes the same way:** `ng build --platform ios|android` builds `<canvas>` (2D, WebGL2, `bitmaprenderer`, `Image` decoding, `<video>` frames a canvas reads, and ANGLE on iOS) into the app only when a main-thread module of the app or its libraries names `'webgl2'`, the 2D context as above, `'canvas'` or `'bitmaprenderer'` in quotes (a template's `<canvas>`, `document.createElement('canvas')`), `'img'` as `createElement()`'s tag, or `OffscreenCanvas`, `HTMLCanvasElement`, `Image`, `HTMLImageElement`, `ImageBitmap`, `createImageBitmap` or `ImageBitmapRenderingContext`. An app that never draws is about 7 MB smaller on iOS. Without it, a `<canvas>` shows nothing and `getContext()` is `null`; where every name is built at runtime, call `ɵenableCanvas()`, `ɵenableCanvas2D()` or `ɵenableWebGL2()`, which brings the native code too (and `ɵenableWebGL2()` the WebGL context and ANGLE). `ng serve --platform`'s development app always has it. An app that draws only in 2D leaves out the WebGL context and ANGLE (about 6 MB on iOS): those come only where a module names `'webgl2'` (anywhere, even in a comment), `WebGL2RenderingContext` or `ɵenableWebGL2`.

### 3D with `<canvas>`

`<canvas>` has a WebGL2 context, which three.js and angular-three draw with. Lynx has no canvas: this is AngularLynx's. In apps built with `ng build --platform ios|android` it draws with OpenGL ES 3.0: on iOS, ANGLE's on Metal (as Safari's WebGL does), and on Android, the phone's. In the web preview it's the browser's canvas. Lynx Explorer has none: there `getContext('webgl2')` is `null` and the canvas is an empty view.

```typescript
import {
  afterNextRender,
  Component,
  type ElementRef,
  viewChild,
} from '@angular/core';
import { LYNX_ELEMENTS, type LynxCanvasElement } from '@blotch/angular-lynx';
import * as THREE from 'three';

@Component({
  selector: 'app-scene',
  imports: [LYNX_ELEMENTS],
  template: `<canvas #canvas class="h-[300px] w-full"></canvas>`,
})
export class Scene {
  readonly canvas = viewChild.required<ElementRef<LynxCanvasElement>>('canvas');

  constructor() {
    // Draw once the canvas is laid out.
    afterNextRender(() => {
      const canvas = this.canvas()
        .nativeElement as unknown as HTMLCanvasElement;
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
      camera.position.z = 4;
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(),
        new THREE.MeshNormalMaterial(),
      );
      scene.add(cube);
      // The canvas's size comes from its layout, as on the web.
      new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      }).observe(canvas);
      renderer.setAnimationLoop((time) => {
        cube.rotation.y = time / 1000;
        renderer.render(scene, camera);
      });
    });
  }
}
```

- **Like an HTML canvas:** `width` and `height` are the drawing buffer's size (300 by 150 to start); CSS sizes it on screen. `'webgl'` is `null`. A canvas (2D or WebGL) or a `<video>` (`VideoTexture`) can be a texture.
- **Write `'webgl2'` out where you ask for the context:** the build includes the WebGL2 context only when a module of the app or its libraries names `'webgl2'` (three.js does), so an app that never draws in 3D doesn't carry it. On iOS and Android, a name built at runtime (`'webgl' + version`) gets `null` and a console warning unless another module named `'webgl2'` (the web preview's canvas is the browser's); write the name out, or call `ɵenableWebGL2()` from `@blotch/angular-lynx` before `getContext()`.
- **`toBlob(callback, type, quality)` and `toDataURL(type, quality)`** encode a PNG, or a JPEG for `'image/jpeg'` (quality 0.92 by default; other types give PNG), natively: a 2048×1365 JPEG takes ~20 ms (iOS Simulator) to ~35 ms (Android emulator), and the callback runs on a later task. A 2D canvas keeps its drawing; WebGL's drawing buffer is cleared once a frame is shown: call them in the task that drew (right after `renderer.render()`), or create the context with `preserveDrawingBuffer: true`; later you get a transparent image. JPEG makes transparent pixels black. A canvas without a context encodes a transparent image; a lost context, a zero size or Lynx Explorer gives `null` / `'data:,'`. Share the `Blob` with `LynxShare` (see [http-requests.md](http-requests.md#share-files-and-links)).
- **What three.js needs works:** `ResizeObserver`, `getBoundingClientRect()`/`clientWidth` (from the element's last layout), pointer events from touches (on the canvas and on `document`), `performance.now()` (in fractions of a millisecond, as on the web: in a native app the runtime builds it on the engine's microsecond clock, which a change to the device's time moves; the web preview has the browser's), `devicePixelRatio`, `requestAnimationFrame`. `TextureLoader`, `ImageBitmapLoader` and `GLTFLoader` (`.glb` with embedded textures) load from `https://`, `data:` and object URLs and from files the app bundles (by their path in `dist/`, see [http-requests.md](http-requests.md)); the phone decodes images. `DRACOLoader` and `KTX2Loader` need Workers or WebAssembly: they don't work.
- **angular-three:** add `provideNgtRenderer()` from `angular-three/dom` after `provideRenderer()`: it wraps AngularLynx's renderer. `<ngt-canvas>` sizes itself, and mesh events come from touches. angular-three 4.2 lists Angular below 22 and three.js below 0.183 as peers: install with `--legacy-peer-deps` (or an npm `overrides` entry) and pin `three@0.182`.
- **The GL context goes with the canvas:** at once when Angular destroys the view the canvas is at the top of, otherwise when the canvas is garbage-collected, as in a browser. To free it as soon as a component goes, dispose of it there (three.js: `renderer.dispose()` and `renderer.forceContextLoss()` in `ngOnDestroy`).
- **Give each canvas its own materials and textures:** three.js keeps every renderer that drew a material or texture for as long as that material or texture lives, with its canvas, the canvas's native view and its GL state, as in a browser. So a module-level material, or a model or texture from angular-three's loader cache drawn as it is, keeps one of each for every time its canvas was shown. Draw copies: `material.clone()`, and `texture.clone()`, which shares the decoded image.
- **Performance:** WebGL calls are batched: a frame that asks the context nothing (`getParameter()`, `readPixels()`, `getError()`…) reaches the shell in one call. The iOS Simulator and the Android emulator draw on the Mac's GPU (a shadowed three.js scene runs at 60 fps in the Simulator), but a phone's GPU is slower: judge speed on a phone. On an app's first launch after it's installed, each material's shaders compile when it's first drawn (up to 2 s for the first in the Simulator); later launches reuse them.
- `crypto.randomUUID()`, which the runtime adds for angular-three, isn't cryptographically secure.

### Input Handling

```html
<input
  placeholder="Enter your name"
  type="text"
  (bindinput)="onInput($event)"
/>

<textarea
  placeholder="Enter description"
  (bindinput)="onInput($event)"
></textarea>
```

```typescript
import { type InputDetail, type LynxEvent } from '@blotch/angular-lynx';

onInput({ detail }: LynxEvent<InputDetail>) {
  this.inputValue.set(detail.value);
}
```

Set a field's text from code with `[value]`, a form (`[formField]`, `[formControl]`, `[(ngModel)]`) or `form.reset()`. It shows from the field's first render, as on the web. Don't bind `[attr.value]`: on iOS and Android a Lynx field has no `value` attribute, so the runtime sets the text with the field's `setValue` method (and as `default-value` before the field is on screen). A `[value]` set to the text the field already has, such as a model bound back to it after each keystroke, leaves the field alone, so the caret doesn't move. Read what's typed from `(bindinput)`'s `detail.value`: `nativeElement.value` doesn't exist.

`[maxlength]` caps what the field takes: the keyboard stops there. Bound to `null`, `undefined` or a negative number, as an optional input is, it means no limit, and the field keeps the platform's own (none). Lynx's fields take no limit away by themselves: taking the attribute off resets it, which iOS reads as a limit of 0 and Android ignores, so the runtime never does.

Every true/false attribute of `<input>` and `<textarea>` (`readonly`, `disabled`, `ios-auto-correct`…), takes a bound boolean, or a static one, which a strict template accepts and the field reads as Angular's `booleanAttribute` does: bare or `"true"` for true (`<input readonly />`), `"false"` for false (`ios-auto-correct="false"`). That differs from HTML, where a present `disabled="false"` still disables a field: the field's directive takes `disabled` or `readonly` away when it reads `false`, written as `"false"` or bound, in the web preview too, so a `[disabled]` selector doesn't match it. Write the attribute bare for on, and `"false"` or a bound `false` for off.

An `email` or `password` field's keyboard opens in lowercase, with no autocorrect, on both platforms (on iOS in app builds only: the shell's `InputUI.swift` opens it in lowercase, with autocorrect off unless `ios-auto-correct` turns it on, so Lynx Explorer capitalizes the first letter). A typed field (any `type`) gets no keyboard suggestions on Android. For a password or an address, also stop the keyboard learning what's typed: a bare `android-incognito` on Android (app builds only: the shell's `InputUI.kt` adds it, so Lynx Explorer ignores it), and `ios-auto-correct="false"` with `ios-spell-check="false"` on iOS. Keep them on when a Show button switches a password's `type` to `text`. A shown password is a text field, though, so iOS capitalizes the first letter typed into it from empty (`hunter2` becomes `Hunter2`), as it does in a `username` field: give both `autocapitalize="none"`. Android's `password` and `email` fields carry the text class autofill services look for (the shell adds the class Lynx leaves out, so in app builds only).

Tell the phone's password manager what a field holds with `autocomplete`, using the web's tokens: `username` and `current-password` on a sign-in screen (the saved sign-in is offered, and filling one fills both), `new-password` on a sign-up screen (where a strong password can be offered), `one-time-code` for a code sent by text message, `email` for an address that isn't the sign-in, and `off` (Android only). An email address someone signs in with is a `username`, with `type="email"` for its keyboard, as on the web. Android sets the view's autofill hints and iOS its `textContentType`, in app builds only (the shells' `InputUI` reads it, so Lynx Explorer ignores it); the web preview passes it to its `<input>`. A token list is read as the web reads it: the field name is the last token before a trailing `webauthn`, so `username webauthn`, `section-login current-password` and `work email` get their field's hint. Other tokens compile, as on the web (`given-name`, `tel`), but get no hint on iOS and Android and warn in development; the type, `LynxAutocomplete | (string & {})`, keeps the tokens above in completion. iOS shows the Passwords bar without any setup, but Apple ties saving a sign-in and offering a strong password to a `webcredentials:` link, so don't count on either without it (the iOS 27 Simulator did offer a strong password without one). Sharing sign-ins with your website, and that link, come from `webCredentialDomains` in the build options: a `webcredentials:` Associated Domain on iOS and `asset_statements` on Android, plus the site files the build writes (see [build-configuration.md](build-configuration.md)).

```html
<input type="email" autocomplete="username" />
<input type="password" autocomplete="current-password" />
```

`ui-input` passes its `autocomplete` to its `<input>`, so a dolan sign-in form takes the same tokens: `<ui-input label="Email" type="email" autocomplete="username" />` and `<ui-input label="Password" type="password" autocomplete="current-password" />`.

Choose how an `<input>`'s or a `<textarea>`'s keyboard capitalizes with `autocapitalize`, using the web's values: `none` or `off` (no capitals), `sentences` or `on`, `words`, `characters`. An `email` or `password` field stays in lowercase whatever it says, as in Safari; with no value (or empty, or one the web doesn't know) iOS capitalizes each sentence and Android doesn't capitalize. Give a `username` field and a password with a Show button `autocapitalize="none"`, a name field `autocapitalize="words"`, and a message or a note `autocapitalize="sentences"`, which Android doesn't do by itself. iOS sets `autocapitalizationType` and Android a `TYPE_TEXT_FLAG_CAP_*` flag (text fields only, never `number`, `digit` or `tel`), in app builds only (the shells' `InputUI` and `TextAreaUI` read it, so Lynx Explorer ignores it, and an app ejected before `<textarea>` read it needs its own shell updated). On Android, give a `<textarea>` `confirm-type` or a `type` other than `text`, not both: Lynx can drop that type's keyboard. The web preview's fields don't get it yet. Other strings compile and warn in development; the type is `LynxAutocapitalize | (string & {})`. `ui-input` and `ui-textarea` pass `autocapitalize` to their field too: `<ui-input label="Username" autocomplete="username" autocapitalize="none" />`.

Call an element's UI methods (`focus`, `setSelectionRange`, `scrollTo`…) with `nativeElement.invoke(method, params)` on its `ElementRef`. Native makes an element's UI when the tree is flushed after change detection, and the call waits for that flush (the build turns on Lynx's pending UI method calls), so focusing a field from `ngAfterViewInit()` or the first screen's `afterNextRender()` works. The method runs, and its result comes back, after the flush: never inside the `invoke()` call. `scrollIntoView` waits a frame longer, until what the app changed has been laid out, so a chat can add a message and scroll the view after it into view in the same handler (or from `afterNextRender()`): it scrolls to the new end, not the old one. On Android it's called again if the scroll view's content changes size within a second of the call, so content that grows just after it (an image loading) keeps the element in view.

### Forms

Signal Forms (`[formField]`, Angular 22's choice for a new form), reactive forms and `[(ngModel)]` bind `<input>` and `<textarea>` (through `LynxInputValueAccessor`/`LynxTextareaValueAccessor`, in `LYNX_ELEMENTS`) and the dolan UI controls: `ui-input`, `ui-textarea`, `ui-search-field` (`string`), `ui-switch`, `ui-checkbox` (`boolean`), `ui-radio-group`, `ui-select` (`string`), `ui-multi-select` (`readonly string[]`), `ui-toggle-group` (`string[]`), `ui-date-picker`, `ui-calendar` (`Date | null`) and `ui-slider` (`number`). A lone `ui-toggle` (`pressed`) isn't a form control. Lynx has no checkbox, radio or select element.

- **Touched:** a text field when it loses focus; a switch or checkbox on each tap; a radio or toggle group when an item is chosen; a select, multi-select or date picker when its sheet closes; a calendar when a day is picked. Each control emits `touch` (FormUiControl's), which all three APIs read.
- **Numbers:** `<input type="number">` or `type="digit"` gives `number | null` (empty is `null`), unless the form gave it a string, which keeps strings (`new FormControl('')` stays a string, unlike the web's NumberValueAccessor). Text that isn't a number keeps the old value and adds a `parse` error (`{ parse: { text } }` in reactive forms). `ui-input` holds a string: use `<input type="number">` for numbers.
- **Constraints:** a form's `maxLength()` sets the field's `maxlength` (also `[maxLength]` with reactive forms), `readonly()` and `disabled()` reach the field, and `minDate()`/`maxDate()` become `ui-date-picker`/`ui-calendar`'s `min`/`max`. `min()`, `max()`, `minLength()`, `pattern()` and `required()` only validate: Lynx's fields have no attribute for them.
- **Focus:** `focusBoundControl()` (on a field or the whole form) and `FormField.focus()` work: `<input>`, `<textarea>`, `ui-input`, `ui-textarea` and `ui-search-field` take the focus and open the keyboard. `nativeElement.focus()`/`blur()` on a field's `ElementRef` work too. A switch or select has no focus. In tests, a field's focus moves JSDOM's (`toHaveFocus()`).
