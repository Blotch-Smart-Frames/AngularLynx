# What every benchmark app does

Every app in `benchmarks/apps/` is the same app: Software Mansion's
[`launchperf-poke-rn`](https://github.com/software-mansion-labs/launchperf-poke-rn)
(MIT), ported screen for screen. `apps/react-native` is their app with only the
API's base URL changed, plus one change iOS 27 forces (it ends an app built
with Xcode 27 that doesn't adopt the scene life cycle, which Expo 54's template
doesn't); the others copy it. When in doubt about a pixel, a
size, a color or a behavior, do what `apps/react-native` does.

## Screens

- **Tabs**: "Pokédex" (home) and "Favorites", with outline/solid home and
  heart icons (the SVGs in `apps/react-native/assets/icons`), black active and
  `#424242` inactive tint, 12px labels.
- **Pokédex**: a header text "Pokédex" (16px bold, 8px below), then a
  virtualized list of rows, 16px padding around the list, `#F7F7F7` background
  under a white safe-area top. It loads pages of 50 from
  `GET {API}/pokemon?limit=50&offset={(page-1)*50}` and loads the next page
  when the end comes within half a screen. A spinner while the first page
  loads; a footer spinner while the next one does.
- **Row** (`PokemonItem`): white card, 1px `#E3E3E3` border, radius 4, padding
  16, 8px apart. A 64×64 bordered box (radius 8) holding the 56×56 sprite
  (`{SPRITES}/{id}.png`, with `pokemon-logo.png` as the placeholder), then
  "`{index+1}. {Name}`" (16px, weight 600, `#1a1a1a`, one line) over
  "`#{id padded to 3}`" (12px, `#9E9E9E`). On the right: one 20px dot per type
  in the type's color (`constants/pokemonTypes.ts`), then a 20px heart button.
  **Each row fetches its own detail** (`GET {API}/pokemon/{id}`) for the type
  dots, cached per id (React Query in the original: stale after 5 minutes,
  retry 2). In the original every row of a page has fetched its detail soon
  after the page arrives (FlatList's window covers the page), so a list that
  builds rows only as they near the screen fetches a page's details when the
  page arrives. Tapping the row opens the detail screen.
- **Detail** (`/pokemon/:id`): a sheet (iOS form sheet at 75% height, radius
  16, white) with a handle and a 30px heart, the 200×200 official artwork,
  the capitalized name (26px semibold, centered) and rows Dex №, Type, Height
  (m, 1 decimal), Weight (kg, 1 decimal), Base XP, Abilities, separated by 1px
  `#E3E3E3` lines.
- **Favorites**: the same list of the favorited ids (each row fetching its
  detail for its name), persisted across launches (AsyncStorage in the
  original; the framework's own persistent storage elsewhere). "No favorite
  Pokémon saved" when empty.

## Data

The data comes from the fixture server (`benchmarks/fixtures/server.mjs`),
never from pokeapi.co. Each app takes the server's origin at build time
(default `http://localhost:8787`, which the iOS Simulator reaches) and uses:

- `API = {origin}/api/v2`
- `SPRITES = {origin}/sprites/pokemon`

On a phone the origin is the Mac's LAN address, e.g.
`http://192.168.1.231:8787`. iOS allows plain HTTP to an IP address without an
ATS exception. Each app needs `NSLocalNetworkUsageDescription` in its
Info.plist, because the phone asks for local network access the first time.

Start the server with `node benchmarks/fixtures/server.mjs` (port 8787).

## Marks

Each app marks **fully drawn** with an `os_signpost` **event** in the
`PointsOfInterest` category (any subsystem), which the harness reads with
Instruments' Points of Interest instrument, by name. Fully drawn means the
first page of the list has loaded and its rows are rendered. The original
reports it as `TTFD` in a `useEffect` on `isSuccess`, inside
`requestAnimationFrame`. Use the framework's equivalent: report after the
commit that renders the first page's rows, not when the data arrives. Report
it once per process.

- React Native and Angular Native: emit `TTFD` from a small native module, as
  the original's `modules/app-startup-module` does (it also emits `TTID`; the
  others needn't: the harness takes the first frame from Instruments' App
  Launch, which needs no mark).
- AngularLynx: the runtime's `reportFullyDrawn()` (`import { reportFullyDrawn }
  from '@blotch/angular-lynx'`), which waits for the next flush to native and
  then has the shell emit `Fully Drawn`. The harness treats `Fully Drawn` and
  `TTFD` alike.
- ReactLynx runs in the same shell, so it calls the same shell module from the
  background thread: `NativeModules.AngularLynxShell.reportFullyDrawn()`.

On Android the same call goes to `Activity.reportFullyDrawn()`: from the
shell's own module in the Lynx apps, from `harness/probe/BenchProbe.java` in
the others, which every app's native code calls ("Benchmark screens" says
how it's compiled in), and from the activity in Flutter.

The mount screen (below) also marks **mount start**, an event named
`MountStart` as the screen starts rendering, before it makes any of its
elements, so the harness can time the screen apart from the launch before it
(`mount_ms`, from `MountStart` to fully drawn).

- React Native, Angular Native and Flutter: their native module's
  `MountStart`.
- AngularLynx and ReactLynx: the shell's `markEvent('MountStart')`, an event
  named `Mark` whose message is `MountStart` (os_signpost names are fixed at
  compile time), called from the thread that renders the screen, straight to
  the shell: `lynx.module('AngularLynxShell').invoke('markEvent',
  'MountStart')` from the main thread, where AngularLynx creates the screen's
  component and ReactLynx first renders it, and also, in ReactLynx, from the
  background thread that renders it again to hydrate it
  (`NativeModules.AngularLynxShell.markEvent('MountStart')`). The harness
  takes the earliest.

On Android, logcat shows neither an instant trace section nor when the app
called `reportFullyDrawn()` (its `Fully drawn` line gives a time from the
launch's start, or from the first frame for a call before it), so every app
also logs both marks with the device's monotonic clock at the call:
`Mark MountStart at <ns> ns` and `Fully Drawn at <ns> ns`. The Lynx shell
does it under its module's name, `BenchProbe.java` as `LaunchPerf`, and
Flutter's Dart prints them itself, since a call to Kotlin would wait for the
Dart code that's running to return. `mount_ms` there is from the earliest `MountStart`
to the first `Fully Drawn` of the same process, as on iOS.

Angular Native's app makes the call once Android's UI thread is done with the
frame it's on, not from JavaScript's frame callback alone. That callback can
run before the frame is drawn, and as this app lets its splash screen go
before its screen is complete, Android wouldn't hold the mark back to the
first frame. With 5,000 images on a Pixel 9 it came at 1.5 s in some launches
and at 16 s or more in others, and only the second is when they were on
screen.

## Scrolling

The iOS scroll test (`harness/ios-scroll`) measures each swipe with UIKit's
own signposts for a scroll view's drag and deceleration
(`XCTOSSignpostMetric.scrollingAndDecelerationMetric`), which a list that is
a `UIScrollView` emits by itself, as Lynx's `<list>` and React Native's
`FlatList` are. Such an app needs nothing for it.

An app whose list isn't a `UIScrollView` signposts the same span itself: an
`os_signpost` **animation interval** (`beginAnimationInterval` with
`OSSignposter`, `os_signpost_animation_interval_begin` in C) named `Scroll`,
subsystem `com.angularlynx.bench`, category `Scroll`, from the moment the drag
starts until the list comes to rest after the deceleration it threw, and none
between the two. iOS counts the frames and hitches of an animation interval
as it counts UIKit's, so the test measures it with the same metric
(`XCTOSSignpostMetric(subsystem:category:name:)`), and `ios_scroll.py` puts it
in the same columns for a swipe UIKit didn't measure.

The test swipes the screen rather than the app: SpringBoard, whose frame is
the same, so the swipe is too, with XCTest's check for an alert in the way
turned off (#1644). Swiping the app's element has XCTest read the app's
accessibility tree first, which the app answers on its main thread, inside
the swipe's measured window, so its `cpu_ms` and `memory_mb` counted the
harness's work. On the iPhone, the NativeScript app's CPU went from about
2.1 s a swipe to 0.46 s with the change, and its memory from 182 MB to 56,
while every app's frame rate and swipe duration stayed about the same. That
compares the two tests, not the reads alone: the new one's window is also
about 2 s shorter a swipe, as XCTest no longer waits for the app to idle
after the finger lifts.
Before each swipe the test checks instead that the app is still in front and
SpringBoard shows no alert or banner, and fails the run if not, so a swipe
that went elsewhere is never measured. A CSV says so in its `swiped` column
(`screen`). One without the column is from before, and its `cpu_ms` and
`memory_mb` don't compare with a later one's.

A run whose list stops at its end isn't counted (#1673): there each swipe only
bounces, for about 0.8 s where a real one scrolls for 2.5 s, at next to no
CPU. Two such swipes in a row (under 1.5 s) refuse the run. A single one is the
app's own, its next page having come late, and counts. `ios_scroll.py` and
`ios_session.py` make a refused run again, but leave the app's scrolling out
after three refused with none measured between them. They keep the run's
screenshots, so it can be explained. `ios_scroll.py` doesn't make a busy
screen's run again, as it can't rest the phone first.

- Flutter: its `ListView` draws itself inside one `FlutterView`. The list's
  `ScrollStartNotification` and `ScrollEndNotification` call
  `launch_perf_scroll` in `ios/Runner/AppDelegate.swift` through `dart:ffi`,
  so the interval begins and ends as the notification is sent, not after the
  frame Dart is building, as a method channel would.

The probe (`harness/probe`, "Scroll check") emits the same interval for a
`UIScrollView` when the app is launched with `BENCH_SCROLL_CHECK=1`, so
`ios_scroll.py --check` measures one app's swipes both ways, to check that the
two agree. On the iPhone they do: the same hitches in every swipe, and frame
rates within 1% (`results/ios/scroll-check`).

## Benchmark screens

A launch names the benchmark screen the app opens on with `BENCH_SCREEN` in
its environment, e.g. `mount?kind=view&count=1500`: the app opens on that
screen instead of the tabs, which neither render nor fetch, so one build
opens on every screen. Each app reads it before it renders anything, from
its own native code: the Expo apps' startup module as a constant
(`benchScreen`), NativeScript's JavaScript from `NSProcessInfo`, the Ionic
app's view controller as a global its page reads, Flutter's runner through
`dart:ffi` (Dart's `Platform.environment` is empty on iOS), and for the Lynx apps the probe, which adds it to
the shell's global props as `benchScreen` (`harness/probe/BenchProbe.m`,
"Screen"). The iOS harnesses launch the apps that way (`ios_session.py`,
`ios_mount.py`, `ios_tap.py`, xctrace's `--env` for the last two).

On Android a launched app gets no environment, so the launch's screen is a
system property, `debug.bench.screen`, which `android_launch.py --screen`
sets with adb just before the launch and clears after the session. Each app
reads it through `harness/probe/BenchProbe.java`, one Java file every app
compiles: linked into the Expo apps' startup module, the Ionic app and the
Flutter app, and copied by `harness/build_android_app.sh` into
NativeScript's `App_Resources/Android` and the Lynx apps' generated project
(`harness/android_shell_probe.py`). It hands the screen over as each app
takes it on iOS, except Flutter's, which is the route its activity starts
on. It's a system property and not an extra of the launch's intent because
NativeScript runs the app's JavaScript before Android has made the activity
that would hold one.

A launch that names none opens on the screen the app was built with:
`BENCH_SCREEN` set at build time (`EXPO_PUBLIC_BENCH_SCREEN` for the Expo
apps), or the tabs. The rows screen is always a build of its own
(`BENCH_SCREEN=rows` when it's built): its instrument wraps the renderer
from the first module the app loads ("Rows" below), so only that build has
it, and no other screen pays for it. The same screens also open by deep
link, `{scheme}://bench/mount?kind=...&count=...`, except the busy Pokédex:
its markers and slices are read once, from the launch's or the build's
screen, before anything renders, so a link can't ask for them.

- **Mount**: renders `count` elements of the kind in a plain (not virtualized)
  wrapping container: `view` is a 10×10 box with a background color, `text`
  is a short text ("{i}"), `image` is the sprite `{SPRITES}/{(i % 300) + 1}.png`
  at 24×24. It marks mount start as it starts rendering, and reports fully
  drawn (the same call as the list) after the commit that shows all `count`
  elements, so the harness measures both from the process starting to them
  being on screen and from the screen starting to them being on screen.
- **Tap** (`tap`): the top half of the screen holds a 100×100 box over a
  20px text "Taps: {n}"; the bottom half is a button (`#E3E3E3`, a 20px
  "Tap", accessibility label "Tap") that fills it, so the tapper hits it at
  three quarters of the screen's height in every app. Each tap adds one to
  `n` and sets the box's background to `#0201FE` when `n` is odd and
  `#FE0102` when it's even (the probe's sentinel colors, below).
- **Update** (`update?rows=1000`): `rows` rows (1,000 by default) in a plain,
  not virtualized, vertical scroll view under the safe area, each 24px tall
  with 16px side padding: a 16×16 box (8px to its right), the 14px text
  "Row {i}" filling the row, and the 14px text "{value}". Under it, the
  bottom quarter of the screen holds three buttons side by side, each a third
  of the width with 1px around it: "1 row", "Every 10th" and "Every row"
  (16px, accessibility labels the same). A button adds one to the value of
  row 0, of every 10th row (0, 10, 20…) or of every row, and sets each of
  those rows' box to `#0201FE` when its value is odd and `#FE0102` when it's
  even. Each framework's usual way to change part of a list: a signal per
  row, read by a row component, in AngularLynx (Angular tracks signals per
  component view, so the screen's own template reading them would refresh
  every row); state and `memo` rows in React.

- **Busy** (`busy`): the tap screen with two changes. A 40×40 box in
  `#01FE02` (the probe's third sentinel) moves across a 40px strip under the
  safe area, from 0 to 300px and back, 1 s each way, linear, forever: a CSS
  animation in the Lynx apps (`move 1s linear infinite alternate`, on
  `transform: translateX`), `Animated` with the native driver in React
  Native (one 2 s timing mapped there and back: a sequence of the two legs
  shows the turn for two frames). The button (bottom half, "Busy") spends 50 ms busy on the thread
  its handler runs on before it counts the tap, as a handler that parses,
  sorts or formats a lot would. It shows what a busy handler costs a running
  animation.

- **Busy Pokédex** (`pokedex?busy=<ms>&from=<drawn|launch>`; every app):
  the Pokédex itself, the
  tabs and all, with two changes. Each row draws a row marker, a 1px strip
  in `#FEFEFD` (the probe's fourth sentinel, near enough to white not to
  show) down its left edge, from its top to its bottom, so the probe can tell
  a row that's drawn from a blank stretch of the list ("Blank", below). And
  the app keeps its own thread busy: slices of `busy` ms of the thread doing
  nothing else, each started by a `setTimeout(…, 0)` (`Timer.run` in
  Flutter; the web view holds a timer set from a timer, a few deep, to 4 ms
  at least, as the HTML standard has browsers do), except the first of a
  `from=launch` run, which runs at once, so whatever was
  waiting for the thread runs between two (a row the list asks for, a
  response, a scroll event), until the process ends. They start once the
  Pokédex is fully drawn (`from=drawn`, the default), while the scroll test
  swipes, or before the app renders anything (`from=launch`), for a launch
  busy from the start. `pokedex` alone draws the markers with nothing busy,
  the same list's baseline. AngularLynx's app also takes `preload=<rows>`,
  its list's `preload-buffer-count` (none by default, as in the published
  results), to measure what rows rendered ahead change (#1672).

  The thread is the one each app's own code runs on, which is where a busy
  app's work lands, and differs: Lynx's main thread in AngularLynx, which
  runs the whole app and builds each row the list asks for; the background
  thread in ReactLynx, which runs React and the app's code, while the main
  thread, which applies React's changes to the elements, stays free; React
  Native's JavaScript thread in both Expo apps and in Angular Native, which
  runs Angular and its renderer there; the main thread of the web view's
  content process in Ionic, which runs the page's JavaScript, layout and
  painting, while the web view scrolls in the app's own process. In those
  apps the list scrolls on the UI thread, which isn't busy, so a busy app
  shows less as hitches than as rows that are late or blank. NativeScript
  and Flutter are the exceptions: NativeScript runs its JavaScript on the
  UI thread itself, and Flutter its Dart (the Flutter app's README,
  "Marks"), so their slices stop the
  thread the list scrolls on, and a busy app hitches. Their main run loop,
  with a slice always due, never goes to sleep, which XCTest waits for
  before and after each swipe and after the launch, so on a busy screen
  the scroll test skips those waits, in every app (#1639). And it waits 8 s after
  each busy swipe rather than 4: Flutter's busy thread takes in one of
  the swipe's touches between two slices, so its drag went on for about
  2 s after the finger lifted. On a busy screen, `cpu_ms` and `memory_mb`
  cover those 8 s, so they don't compare with a plain screen's. The
  probe's first row and first frame (below) take a run loop that never
  sleeps into account too.

  Each row's marker is a view of its own, as the probe needs ("Blank",
  below), except in two apps. Ionic's rows are the web view's DOM, painted
  into its tiles, so its marker is promoted to a layer of its own
  (`will-change: transform`), which WebKit draws in the app's process as a
  plain color layer, the probe seeing its background as a native view's.
  Flutter paints every row, the marker too, into its own Metal layer,
  which the probe can't see into, and its `ListView` isn't a
  `UIScrollView`: its blank columns stay empty.

ReactLynx builds each of those three screens twice: with its default
`bindtap`, which runs on the background thread and changes the screen
through React's state, and with `handler=main-thread` (`tap?handler=main-thread`),
a `main-thread:bindtap` whose `'main thread'` function sets the boxes' colors
(`setStyleProperty`) and the texts (`setAttribute('text', …)` on each
`<text>`'s `<raw-text>`) on the elements itself, which is what a ReactLynx app does when a tap has to answer at once.
Its Pokédex has the same two builds for the first tap (below): with
`?handler=main-thread`, a launch screen that names no screen, each row's
heart is a `main-thread:catchtap` that swaps the heart's accessibility label and icon
(`setAttribute`) itself, then saves the favorite it drew on the background thread.

- **Rows** (`rows`, AngularLynx and Angular Native only): Angular Native's
  own renderer benchmark, from its repository's canary app
  (`examples/canary/src/bench` in
  [ng-native/ng-native](https://github.com/ng-native/ng-native), MIT, at
  `8f07bba`): 1,000 rows, each a view (padding 6×10, radius 8, one of three
  dark tints) holding a 12px text "row {id} - {generation}", under an 11px
  heading, on a black page. Then, every 400 ms from its constructor,
  js-framework-benchmark's steps in its order: replace all 1,000 rows,
  update every 10th row's label, select row 5 (its view turns `#0A84FF`),
  change row 500's label, swap rows 1 and 998, remove row 5, append 1,000
  rows, clear. Each step is timed in the app, from its start (the mount from
  the screen's constructor) to the commit that hands native the step's
  changes: React Native's `completeRoot` in Angular Native, where the
  original's instrument, a Metro polyfill, wraps Fabric's methods
  (`createNode`, the `clone*` methods, `appendChild`, `completeRoot`), and
  Lynx's `__FlushElementTree()` in AngularLynx, whose instrument wraps the
  main thread's element functions (every `__Create*`, `__AppendElement`,
  `__SetAttribute`, `__AddInlineStyle`, the flush itself and the rest of the
  `__*` functions) from the first module the app loads. Whatever each
  commit does before it returns is in the step; what native does after it,
  on other threads, such as drawing, is in neither app's. Each step's time is split into the time inside those native calls
  (`native_ms`) and the rest (`renderer_ms`), with the native nodes created,
  and in Angular Native, cloned, and Hermes' collections and allocation
  during the step. The script (`rows.ts`), the screen and the instrument are
  the original's, in the Angular Native app as they are in the canary; the
  AngularLynx app ports them line for line, with Lynx's elements and the same
  styles written as CSS. Both wrappers time each call, which the native side
  of each step pays too. The screen marks `MountStart` and fully drawn after
  its first commit, as the mount screens do, both outside the steps, and once
  the last step is done hands its numbers to the probe, which writes them in
  its report (below, "Timing"). A launch counts only if that report has every
  step once, in this order: each instrument keeps one step open, so a step
  whose commit hadn't come when the next started, or when the screen
  reported, would be missing, and its time given to the next step.

The **first tap** benchmark uses no screen of its own: it taps the Pokédex's
first row's heart (accessibility label "Add to favorites" or "Remove from
favorites") from the app's first window on, every 50 ms, 60 times. The app
taps itself: its probe makes each touch (`BENCH_TAP`, "Probe" below), since
no touch from outside reaches an app until well after it's drawn. XCTest's
`tap()` waits for the app and SpringBoard to idle first, which put its first
tap about 1 s after launch on the iPhone 14 Pro (#1432), long after either
Lynx app's list was drawn (about 300 ms), so the benchmark timed how fast
the first tap after launch was answered, not how soon an app starts
answering (#1435). Sent without those waits, through XCTest's own event
synthesizer, taps fared no better on the Simulator: sent from before the
process had started, the first to reach either Lynx app came 350-450 ms
after it was fully drawn, the moment `tap()`'s did, so it's iOS that holds
them back. The probe's taps start with the app's first window, about when
it's fully drawn, and both Lynx apps' first change on the Simulator came
about 290 ms after fully drawn, at the first tap whose hit test found the
heart's view (in AngularLynx; a median of 440 ms after with `tap()`). The
earlier taps found the shell's copy of the launch screen
(`SplashScreen.swift`), which both apps have over the list as it's drawn:
UIKit gave it every tap until its 250 ms fade ended (#1660). It now lets
them through from the start of its fade, so a Lynx app answers once its
heart is on screen and it has asked for the splash screen to go
(`hideSplashScreen`). Before the taps start,
the probe removes the saved favorites, so the heart starts out as no
favorite: the Pokédex draws its rows before it has read its favorites, then
redraws a saved heart, a change no tap made that would count as the first
tap's answer. It removes the Lynx apps' (the `favorites` key of the shell's
`dev.angularlynx.storage` suite, where both keep them) and the React Native
apps' (the `favorites` key of AsyncStorage's manifest, which Zustand's
`persist` reads). Another app's saved favorites aren't removed, so only the
Lynx and React Native apps run this benchmark as it is. The harness
gives the first change to the last touch before its commit: right while an
app answers faster than the taps come, and a lower bound when a late
answer to one tap lands after the next. With `--handler main-thread`
(`ios_tap_session.py`), ReactLynx's Pokédex is the one with main-thread
hearts.

The other tap benchmarks are tapped by XCTest, at SpringBoard's
coordinates, from 3 to 5 s after launch. Right after a launch, SpringBoard
can stay busy half a second longer for one app than another: its home
indicator takes on the color under it, and recolors when the app's first
screen differs from the launch image SpringBoard drew, which iOS keeps per
bundle ID, even across installs. On a phone in dark mode, that once put
XCTest's first taps half a second later in AngularLynx's Pokédex than in
ReactLynx's (issue #1436), which is why both Lynx apps open on a white
launch screen in dark mode too, which their light list follows without a
recolor.

The tapper skips a tap, and logs it, when the app isn't in front or a
notification banner is down: XCTest taps the screen at a point, whatever is
there, so a tap on the home screen opens the app whose icon is under it,
and one on a banner opens the banner's app. A banner can still come down
during XCTest's wait before a tap, so the phone runs in Do Not Disturb.

## Probe

The tap benchmarks time what each framework does from a touch to the native
views it changes, so the marks are made in UIKit, the same way in every app:
`harness/probe/BenchProbe.m`, an Objective-C file each app compiles (copied
into the Lynx apps' generated projects and NativeScript's
`App_Resources/iOS/src` by `harness/build_ios_app.sh`, and linked from the
Expo apps' startup module, the Ionic app's `ios/App/App` and the Flutter
app's `ios/Runner`). It does nothing
unless the app is launched with `BENCH_PROBE=1` in its environment, so the
launch and mount benchmarks run without it. When it's on, it emits
`os_signpost` events in the Points of Interest category:

- **Touch**, in `-[UIApplication sendEvent:]`: a touch going down or up,
  before UIKit hands it to a view.
- **Commit**: the end of a main run loop pass, after Core Animation's commit,
  in which a layer's background was set to a sentinel color (`#FE0102`,
  `#0201FE`; nothing else in the apps uses them) or a view's accessibility
  label changed from one of the heart's two labels to the other ("Add to
  favorites", "Remove from favorites"). Only the heart's: some
  other label changes as React Native's Pokédex starts, which the first tap
  would count as its answer.
- **Frame**: the display link tick after that commit, whose target time is
  the first frame the commit can be shown in.
- **Stall**: the busy screen's box stood still on screen (its presentation
  layer didn't move) for one or more display link ticks, or the ticks came
  late, then moved again.

With `BENCH_TAP=<x>,<y>` in its environment too (the first tap benchmark,
whose harness finds the heart's point once per app), the probe taps that
point of the app's window itself, from the first main run loop pass that
has a window, every `BENCH_TAP_INTERVAL` seconds (0.05), `BENCH_TAP_COUNT`
times (60), each touch held for half the interval. Each touch is a `UITouch`
in UIKit's touches event, with an `IOHIDEvent` behind both, made as UIKit
makes them from the touch screen's events (as KIF's in-app taps make them),
and handed to `-[UIApplication sendEvent:]`, where the Touch mark is made:
from there on, the hit test, the gesture recognizers and the framework's
threads are what a finger's touch goes through. Its `hid` time is when the
probe made the touch. The taps run on the main thread, from the main
queue, so a busy main thread holds them back as it would a finger's: each
goes down an interval after the one before did, or as soon as that one has
lifted, if it lifted later. The methods and functions are UIKit's and
IOKit's private ones, looked up when the app runs; on an iOS that lacks
one, the probe logs it and doesn't tap.

Every time in their messages is `CACurrentMediaTime()`, the app's own clock,
in whole microseconds: Instruments shows a `%f` to four decimals.

**Blank**: how much of the list is blank while it scrolls, for
`ios_scroll.py --blank`, on only when the app is launched with
`BENCH_BLANK=<token>` (the scroll test passes it, and only that). At every
display link tick, the probe takes the row markers of the busy Pokédex
(above) that are in the window, finds the scroll view they're in (the list:
Lynx's `<list>`, React Native's `FlatList`, NativeScript's `ListView` (a
`UITableView`) and the Ionic app's scrolling `<div>` (a scroll view WebKit
makes in the app's process) are each a `UIScrollView`; Flutter's list isn't,
and its markers aren't layers, so it has no blank columns),
and adds up the stretches of the list's visible height, top to bottom, that
no marker covers. A stretch of 16 pt or more is blank: a row that isn't
built yet, or the end of the rows loaded so far. Anything shorter is the 8 pt
between two rows and the borders around the marker. A row that's built
before its details (the types) arrive isn't blank. Each swipe is from the
list starting to track the finger until it's neither dragged nor
decelerating, the interval UIKit's scroll signposts time, and the probe
writes its ticks, the time any of the list was blank (`blank_ms`), the most
of its height blank at once (`blank_max_pct`) and the share blank over the
swipe (`blank_mean_pct`), with the first frame that had a row in the window
(`first_row_ms`: the end of the main run loop pass, after Core Animation's
commit, whose tick first found one, from the process's start, as "Timing"
takes the first frame, a run loop that never sleeps included), to
`Library/Caches/bench-blank.json` in the app's container. `ios_scroll.py`
copies it off the phone after each run.

The Frame was checked against the frames iOS showed, on the iPhone 14 Pro on
2026-11-29: one run of the tap screen in AngularLynx and in ReactLynx,
recorded with Instruments' Display and Hitches instruments as well
(`harness/ios_probe_check.py`, which reads the traces `ios_tap.py
--instrument Display --instrument Hitches --keep-traces` keeps). In all 22
taps after each run's first, Hitches' frame lifetime for the tap's change
ended exactly one frame (16.68 ms: the apps draw at 60 Hz) after the probe's
Frame target time, and the display swapped the change in then too (in 20;
Display's table has no swap for the other two). The first tap of a run lands
while the screen still changes every frame after launch, so its swap can't be
told apart. So in both apps the change reached the screen one frame after the
probe's Frame: the tap benchmarks' times compare the two as they are, and a
tap's change was on the glass 16.7 ms after its `frame_ms`. React Native
wasn't checked, and neither were the runs since, of December.

### On Android

`harness/probe/TapProbe.java` marks the same things in the Android apps the
tap benchmarks run (AngularLynx, ReactLynx and React Native 0.81), as lines
in logcat that `harness/android_tap.py` reads. It does nothing unless the
`debug.bench.probe` system property names a tap benchmark as the app starts.
Its times are microseconds of `System.nanoTime()`, the clock the touch
screen's and Choreographer's times are on.

- **Touch**: a touch going down or up as it reaches the app's window
  (`Window.Callback.dispatchTouchEvent`), before any view has it. The taps
  are `adb shell input swipe`'s, held in one place for 60 ms, which the
  system hands the app as it does a finger's.
- **Commit**: the end of the UI thread's work on a frame (layout, drawing
  commands and handing them to the render thread) that changed a sentinel
  color on screen, or filled or emptied the first row's heart.
- **Frame**: when the system expects to present that frame: the first of
  Choreographer's frame timelines whose deadline the commit made.
- **Stall**: the vsyncs the window drew nothing for on the busy screen, whose
  sliding box changes every one, from Android's own report of each frame it
  drew (`Window.OnFrameMetricsAvailableListener`), on a thread of its own.

What changed is read from pixels, not views: Lynx draws several elements into
one view, and React Native draws a background through a drawable of its own.
After each frame's commit is timed, the probe draws the window again into a
bitmap one pixel wide, down the middle of the boxes, and compares it with the
last. So `changes` counts the boxes on screen, where iOS counts every box the
app set, seen or not: 27 of the 1,000 for the update screen's third button.
On the busy screen it does that only from a touch to its change. Drawing the
window again after every frame lost the Lynx apps about 6 frames in 60 with
nothing tapped, and React Native none, so only the Lynx apps' boxes seemed to
stand still.

For the first tap, `debug.bench.tap=<x>,<y>` names the heart's point, and the
probe taps it every 50 ms, 60 times, from the app's first window, by handing
the window touches of its own from the main thread's queue. `input` starts a
process on the phone for every tap, which is too slow to tap that often.

`harness/android_probe_check.py` compares each Frame with when the screen
showed it: when SurfaceFlinger's own frame, the one the app's went into, was
presented (the frame timeline in a Perfetto trace, matched by the frame's
vsync ID). On the Pixel 9 on 2026-12-29, one run of the tap screen in each of
the three apps, they agreed to within 0.2 ms by each app's median and 3 ms at
most, in the 10 of its 12 taps whose frame the trace had. So on the tap
screen a tap's `frame_ms` is when its change is on the glass, where in the
iPhone's check (above, the two Lynx apps in November) that was one frame
later. The update, busy and first-tap screens weren't
checked: there, `frame_ms` is when the system expected to show the change.

## Timing

`harness/ios_session.py` takes each launch's times from the app itself, with
no Instruments recording (#1455). The same probe does it in every app
(`harness/probe/BenchProbe.m`, "Timing"), and only when the app is launched
with `BENCH_TIMING=<token>` in its environment, so the other benchmarks run
without it. Every time is the wall clock in nanoseconds, the kernel's clock
for a process's start, so each is a duration from the start:

- **start**: the process's start time, from the kernel
  (`sysctl(KERN_PROC_PID)`), when launchd spawned it, before dyld loaded
  anything. iOS can start a process ahead of a launch (prewarming): the
  probe reports `ActivePrewarm` too, and the harness drops such a launch.
- **first frame**: the end of the first main run loop pass, after Core
  Animation's commit, in which one of the app's windows was visible: its
  first frame on its way to the render server. A pass ends when the run
  loop is about to sleep. A main thread with work always due never sleeps
  (NativeScript's or Flutter's, busy from the launch on, #1639), so once
  the run loop has gone a second without sleeping, the start of the next
  pass stands in for the end of the one before. Not sooner: a launch often
  runs a few passes in a row without sleeping, and taking the first of
  those would have put the first frame about 10 ms earlier than the
  harness always has.
- **fully drawn** and **mount start**: the app's first fully drawn mark and
  its earliest `MountStart`, taken where the app makes them, as they're
  emitted (above, "Marks").
- **the app's report**: what the rows screen measured itself, its steps'
  times as JSON, which it hands the probe as a mark named `Report <json>`
  (the Lynx shell's `markEvent`, or Angular Native's startup module's
  `reportBench`).
- **memory**: the physical footprint and its peak (`task_info`'s
  `phys_footprint`, Xcode's memory gauge), read `BENCH_MEMORY_AT` seconds
  after the start when that's set.

Each app hands its marks to the probe the same way: as its native module emits
a mark's signpost, it posts a `BenchMark` notification named for the mark
(`TTFD`, `MountStart`), which `NotificationCenter` delivers on the posting
thread, so the probe takes the time before the module's call returns. The
probe does nothing with it unless its timing is on. The Lynx apps' shell is
generated by `ng build --platform ios`, so its module can't post: the probe
wraps its `reportFullyDrawn` and `markEvent:` methods instead (the shell's
module system calls them by selector), taking the time at the same point.

The probe writes `Library/Caches/bench-timing.json` in the app's container
once the app is fully drawn, and again with the memory, on a background
queue: the harness copies it off the phone with `devicectl`, so the report
needs no network, and no local network permission.

## Build

- Release builds only: no development client, no dev server, no debugger.
- iOS: bundle ID and team configurable; the harness installs each app on the
  phone signed by team `F64LTK85F6` (a Personal Team, which can't export Ad
  Hoc; build `Release` for `generic/platform=iOS`, development signing).
- Pin every version (exact versions in package.json, a lockfile).
- A `README.md` in each app folder: what it is, how it differs from the
  original (and why), and the exact commands to build it for the simulator
  and for the phone.
