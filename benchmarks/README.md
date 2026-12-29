# Benchmarks

The same app, built in each framework, launched on a real phone over and over,
with every raw sample committed. It's the plan in
[issue #285](https://github.com/Blotch-Smart-Frames/AngularLynx/issues/285):
nobody had published a like-for-like mobile benchmark of Lynx against React
Native, so we measure it ourselves and publish the apps, the harness and the
numbers.

This folder is outside the npm workspaces on purpose: Expo and the other
frameworks never touch the monorepo's build.

| Folder                      | What's in it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`SPEC.md`](SPEC.md)        | What every app does, screen by screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/react-native`         | [Software Mansion's `launchperf-poke-rn`](https://github.com/software-mansion-labs/launchperf-poke-rn) (MIT), with only the API's base URL changed, the scene life cycle iOS 27 requires, and the benchmark's probe with the one line in its startup module that hands the probe its marks: Expo 54, React Native 0.81                                                                                                                                                                                                                                                                                  |
| `apps/react-native-0.88`    | The same app on Expo SDK 58 / React Native 0.88, the base Angular Native uses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/angular-lynx`         | The port to AngularLynx, on this repository's packages                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `apps/react-lynx`           | The port to ReactLynx, in the same native shell as the AngularLynx app, on iOS and Android                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `apps/angular-native`       | The port to Angular Native (Expo SDK 58)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `apps/nativescript-angular` | The port to NativeScript Angular (NativeScript 9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `apps/ionic-angular`        | The port to Ionic Angular on Capacitor 8                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `apps/flutter`              | The port to Flutter, made with `flutter create`. It draws its own Material and Cupertino widgets rather than UIKit's (its README says which)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fixtures/`                 | Recorded PokeAPI responses and sprites, and the server that hands them to the apps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `harness/`                  | `ios_session.py`, which measures every app on the iPhone in one session with the apps timing themselves (below), the scripts that launch the apps under Instruments and read the traces, the UI test that scrolls them (`ios-scroll/`), the probe every app compiles for the tap benchmarks (`harness/probe`), the XCUITest bundle that taps them (`harness/tapper`), the ones that launch them on Android with adb (`android_*`), and `node-mount.mjs` and `node-scroll.mjs`, which time the AngularLynx app's main-thread JavaScript in QuickJS or Node as a screen mounts and as the Pokédex scrolls |
| `results/`                  | Every run, as CSV                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## The app

Software Mansion's Pokédex: two tabs, a list that pages in 50 Pokémon at a
time with each row loading its own types, a detail sheet and favorites. It's
the app behind their
[React Native vs Kotlin Multiplatform study](https://swmansion.com/blog/we-built-the-same-app-in-kmp-and-react-native-here-s-what-we-found),
which is the most careful published method we found.

Every app loads its data from `fixtures/server.mjs` on the Mac, over the
local network, never from pokeapi.co: so network time is the same few
milliseconds in every run, and "fully drawn" measures the framework.

## Rules

- **Release builds only**, each app in its own native shell: never Expo Go,
  never Lynx Explorer.
- **A real phone** for every published number. A Simulator run (below) only
  compares runs of one session with each other.
- **Alternating apps**, run by run (A B, B A, A B…), or in one session of
  every app, turn by turn, so heat, battery and background work fall on every
  app alike.
- **Battery, charging, thermal state and OS build** recorded with every run.
- **Medians and p90**, and every raw sample in `results/`.

## Results

[`results/ios`](results/ios) holds every run, one CSV per session: `launch-<date>-<app>.csv` for the launches, `mount-<date>-<kind>-<count>-<app>.csv` for the screens of many elements, `rows-<date>-angular-native.csv` for Angular Native's 1,000-row benchmark (a row per step of each launch, both apps'), `scroll-<date>-<app>.csv` for the swipes (a row per swipe), `tap-<date>-<app>.csv`, `update-<date>-<app>.csv`, `busy-<date>-<app>.csv` and `first-tap-<date>-<app>.csv` for the taps (one row per tap, or per launch for the first tap), `size.csv` for the apps' sizes and `apps.json` for their versions. The website's [Benchmarks page](https://angularlynx.js.org/guide/benchmarks) charts them as they are, and `harness/summarize.py` prints the same medians.

Two things the runs showed, which shape how they're read:

- **Each session stands alone.** The phone and the network differ from one sitting to the next (AngularLynx's median moved by 60 ms between two sessions with the Mac equally idle), so each app is compared with AngularLynx from its own session.
- **A launch right after the same app is about 80 ms faster** than one after the other app, for every app: iOS still has its files in memory. The A B, B A order gives each app about half of each, and the charts and `summarize.py` split them (`again`, `after other`) by each row's `previous_app`, the app launched before it, which counts a run the harness dropped and launched again (an older CSV without the column goes by its timestamps).

The first session, run while the Mac was building the other apps, is in `results/ios/pilot` and isn't charted.

The check of the tap benchmarks' probe against Instruments' own frames (step 8) is in `results/ios/probe-check`, its run's taps and what `ios_probe_check.py` found, and isn't charted either.

The check of the scroll metric's frame rate against the frames each app drew (step 9) is in `results/ios/frame-check`. It found why React Native 0.88 scrolls at about 110 frames a second where every other app scrolls at 85: its screen repeats frames at 120 Hz through some or all of each swipe, while its list draws as often as every other app's. Flutter's 119 are frames it paints, at 120 Hz to the end of a swipe, though the check can't say that each differs from the last. It isn't charted either.

The check of an app's own scroll signpost against UIKit's (step 5, `--check`) is in `results/ios/scroll-check`. The two gave every swipe the same hitches, and frame rates within 1%, so Flutter's scrolling is charted beside the others'. The check isn't charted.

The short sessions' runs (`ios_short.py`, below) are in [`results/ios-short`](results/ios-short), and aren't charted.

[`results/android-emulator`](results/android-emulator) holds AngularLynx against ReactLynx on an Android emulator (below), with what its session showed in its README. It isn't charted either.

[`results/android-pixel-9`](results/android-pixel-9) holds all eight apps on a physical Android phone, a Pixel 9 (high-end), with its README: launches, mounts and scrolling, and the taps of three of them, as CSV like the others. The website charts them on the Benchmarks page, apart from the iPhone's. [`results/android-pixel-9-pro-fold`](results/android-pixel-9-pro-fold) holds an earlier session on a Pixel 9 Pro Fold with the two Lynx apps alone, which isn't charted.

## Running it

### Every app in one session

[`harness/ios_session.py`](harness/ios_session.py) measures every app on
the iPhone in one session: the Pokédex's launches, the six screens of many
elements, Angular Native's 1,000-row benchmark (AngularLynx and Angular
Native only, below) and scrolling. It's meant to take about two hours of phone time,
where the sessions per rival below took more than ten (#1455); it hasn't run
on the phone yet, so that's an estimate: about 30 minutes of the Pokédex's
launches, 50 of mount screens, and 30 to 80 of scrolling, less as
measurements stop early.

```sh
# The fixture server, on the Mac
node fixtures/server.mjs

# Each app built for the phone into one folder, which opens on the Pokédex
# and on each mount screen, and the rows screen's build of AngularLynx and
# Angular Native: 10 builds, none of the phone's time (the Expo apps need
# `expo prebuild` with com.angularlynx.bench.rival first, see their
# READMEs). Build on the day: the builds hold the Mac's LAN address
python3 harness/ios_session.py build --builds <folder>

# The session. Do Not Disturb on, the phone charged and off its cable, and
# the phone to itself: it installs and uninstalls the benchmark bundle IDs
python3 harness/ios_session.py run --device <UDID> --builds <folder>

# The medians, from the session's own CSVs: each per-rival CSV holds
# AngularLynx's rows too, so summarizing those would count them once per rival
python3 harness/summarize.py results/ios/session-<date>/launch.csv
python3 harness/summarize.py results/ios/session-<date>/scroll.csv
python3 harness/summarize.py results/ios/session-<date>/rows.csv
```

How it differs from the sessions per rival:

- **One session, the apps taking turns.** Each round gives every app a turn,
  in an order that reverses and rotates from round to round, as
  `ios_launch.py`'s runs do, so battery, heat and the Mac's load fall on
  every app alike, and AngularLynx is measured once per round rather than
  once per rival.
- **One build per app.** Each launch names the screen the app opens on, with
  `BENCH_SCREEN` in its environment ([`SPEC.md`](SPEC.md), "Benchmark
  screens"), so the Pokédex and the six mount screens are one build, which
  a turn installs once. Only the rows screen (below) is a build of its own.
- **The app times itself.** Each launch is `devicectl device process
  launch`, with no Instruments recording. The app's probe
  (`harness/probe/BenchProbe.m`, compiled into every app) reads the
  process's start time from the kernel, takes the time of the first frame
  and of the app's fully drawn and `MountStart` marks, and writes them to a
  file in the app's container, which the harness copies off the phone
  ([`SPEC.md`](SPEC.md), "Timing"). A launch takes about ten seconds, where
  an Instruments recording took half a minute or more, and none can hang the
  session as a recording that never ended did in #1433.
- **Each measurement stops once it's stable.** After each turn, a
  measurement with at least its minimum runs stops if the turn moved its
  median (fully drawn for launches, CPU time per swipe for scrolling) by 2%
  or less (`--tolerance`). Otherwise it runs on to its maximum, which is the
  old fixed count: `--launch-runs 10:20` Pokédex launches,
  `--mount-runs 5:10` per screen and `--scroll-runs 4:10` scroll runs of ten
  swipes, in turns of 5, 5 and 2 (`--launch-turn` and so on).
- **Flutter's scrolling, from its own signpost.** The scroll test measures
  each swipe with UIKit's signposts for a `UIScrollView`'s drag and
  deceleration (`XCTOSSignpostMetric.scrollingAndDecelerationMetric`), and
  Flutter draws its `ListView` itself, inside one `FlutterView`, so UIKit
  signposts nothing (#1526). Flutter's app signposts the same span itself:
  an animation interval named `Scroll` in the `com.angularlynx.bench`
  subsystem, from the drag's start until the list is at rest, which the
  test measures with the same metric ([`SPEC.md`](SPEC.md), "Scrolling",
  #1624). iOS counts an animation interval's frames and hitches the same way
  whoever emits it. `ios_scroll.py --check` measures a `UIScrollView` app
  both ways (step 5), and on the iPhone the two agreed
  (`results/ios/scroll-check`), so Flutter's numbers are charted beside the
  others'.
- **Angular Native's own benchmark, too.** Angular Native's repository
  times its renderer with a screen of 1,000 rows and
  js-framework-benchmark's steps (replace, update every 10th row, select,
  swap, remove, append, clear), each from its start to the commit that
  hands native its changes ([`SPEC.md`](SPEC.md), "Rows"). The Angular
  Native app runs that screen as it is, and the AngularLynx app a port of
  it, each a build of its own (`rows`): `--rows-runs 10:20` launches in
  turns of 5, the stop rule watching each launch's steps added up. The
  app times the steps and hands them to the probe, which puts them in its
  report, so a launch of it is read as the others are, about 5 s in
  (`--rows-wait`). `rows.csv` has a row per step of each launch.
- **The runner stays on the phone** for the whole session (#867): it's
  installed before any benchmark app comes off, so iOS keeps trusting the
  team and doesn't ask for UI automation's approval again.

A free team's three apps on the phone are Blotch's console app, the runner
and one benchmark build, so each turn installs its app's build in place of
the last one, then launches it once unmeasured: the runner's `testWarmUp`
allows the local network prompt that each new install asks with (the
Pokédex reaches the fixture server, and so do the image screens after it),
or a scroll run does the same as it starts. Each mount screen's first launch
of a turn follows an unmeasured one on that screen too. So no measured
launch is the first after an install, and each follows a launch of the same
app on the same screen: every launch is the "again" case (iOS still has the
app's files in memory), the one the Benchmarks page leads with. The "after
other" case needs a second benchmark app on the phone, so these sessions
don't measure it.

The Pokédex's launches wait 7 s from the process's start for the app's
memory (`--memory-at`), about when the 8 s recordings' last Activity Monitor
sample was; a mount screen is read as soon as it's drawn. Each launch is
ended once it's read, so every launch is a new process, as each recording's
was.

The rows go to `results/ios/session-<date>/` as they come (`launch.csv`,
`mount-<kind>-<count>.csv`, `rows.csv`, `scroll.csv`, every app in each), and at the end
to one CSV per rival beside the older sessions', with AngularLynx's rows from
the same session in each, as the Benchmarks page reads them:
`launch-<date>-<rival>.csv`, `mount-<date>-<kind>-<count>-<rival>.csv`,
`rows-<date>-angular-native.csv` and `scroll-<date>-<rival>.csv`, with the
same columns as before. Their
`first_frame_ms`, `fully_drawn_ms`, `mount_ms`, `memory_mb` and
`peak_memory_mb` are the app's own numbers, and `thermal_state` is
`ProcessInfo.thermalState` as the app read it. It replaces only the per-rival CSVs it
wrote itself, where it wrote them (`session-<date>/exported.txt` lists their paths): a file of the same
name from another session, such as one a session per rival wrote that day,
is left alone and named, to move before running it again. If the session stops, run the
same command again: the runs in `session-<date>/` count, and a measurement
the stop rule would have ended is done. On a later day, add
`--date <the session's date>`, or it starts a new session in today's folder.
It carries on only on the same phone (`session-<date>/device.txt` holds its
UDID) and iOS build as the runs already there. `--apps` and `--measures` run part of
it; `run --help` lists the rest.

#### Checking the app's timing against Instruments

Before a session's numbers are published, `cross-check` checks the apps'
own timing against Instruments on the same launches: it records every
process on the phone (Points of Interest and dyld Activity) while it
launches each app's Pokédex as a session does, then prints each launch's
fully drawn from the app beside the trace's, the median difference, and how
many of each app's launches the trace has:

```sh
python3 harness/ios_session.py cross-check --device <UDID> --builds <folder> \
  --apps angular-lynx,react-native,flutter --runs 3 --screens view:5000 \
  --out results/ios/cross-check-<date>.csv
```

`--screens` checks those mount screens' `mount_ms` too. The trace times a
launch from dyld's start of the process and the app from the kernel's, a
little earlier, so the app's numbers should be larger by the same few
milliseconds in every app: about a millisecond on the Simulator (0.6 to
0.7 ms for fully drawn in AngularLynx and ReactLynx, and 0.1 ms for
`mount_ms`), and about 2.5 ms on the iPhone 14 Pro (2.3 to 2.8 ms for fully
drawn in every app, with `mount_ms` within 0.1 ms).

Each app gets a recording of its own, started after its install and
warm-up and saved before the next app's install. On the phone, a recording
of every process keeps only its newest minute or two: dyld Activity takes
tens of thousands of rows a minute, mostly the phone's own processes, and
xctrace drops the oldest without a word (it has no option to keep more).
One recording for all three apps' 30 launches (`--runs 5`) kept only
Flutter's, the last app's. With `--runs 3`, an app's recording holds its 6
launches in 80 to 100 s; if an app's trace still misses some, check fewer
screens or runs at a time. The check fails, after printing what it found,
unless both the app and its trace time every launch (fully drawn, and the
mount on a mount screen), so a trace that dropped some, kept a launch without
its marks, or a report that didn't come can't pass for a check that agrees.
A check that stops partway (an export that fails, a launch that does) keeps
the recordings it made and says where, to look into or export again with
`xcrun xctrace export`; one that finishes removes them.

It doesn't let xctrace launch the apps, as `ios_launch.py` does: xctrace
starts the process suspended while it attaches, so the kernel's start time
comes hundreds of milliseconds before dyld's (600 to 800 ms on the
Simulator). That's also why the first frame isn't in this check: only the
App Launch template records it, and that template has to launch the app.
`--app-launch` does it that way, one recording per launch, and compares the
time from the first frame to fully drawn, which the start doesn't move: the
probe's first frame is the main thread's commit of the first visible window,
and App Launch's "Initial Frame Rendering" ends once the render server has
the frame, so the app's gap should be larger by a frame or so.

`--app-launch` hasn't been run on the iPhone yet.

#### A web view app's memory

The probe reads its own process's footprint, which for Ionic Angular is
only part of what it takes: its WKWebView runs and draws the page in
WebKit's processes (WebContent, GPU, Networking), which iOS starts for the
app. [`harness/ios_webkit_memory.py`](harness/ios_webkit_memory.py) records
Instruments' Activity Monitor for every process while `ios_session.py run`
launches AngularLynx and the web view app in turn, then adds to each
launch's reading the WebKit processes the app is responsible for, at the
same moment (`--memory-at`):

```sh
python3 harness/ios_webkit_memory.py --device <UDID> --builds <folder> \
  --apps angular-lynx,ionic-angular -- --launch-runs 8:8 --launch-turn 8
```

It writes `results/ios/memory-<date>-<rival>.csv`, the session's launch CSV
with `memory_mb` the sum and `app_memory_mb`, `webkit_memory_mb` and
`webkit_processes` the parts. The Benchmarks page's memory chart takes it in
place of the rival's launch session. AngularLynx starts no WebKit process,
so its rows are its app's alone. It matches each of the session's runs to
its launch in the recording by time, so the warm-up after each install and
a launch that didn't report aren't counted, and it won't write over a
memory CSV that's already there (an earlier session's that day) unless
given `--replace`.

### A short session: did AngularLynx get slower?

[`harness/ios_short.py`](harness/ios_short.py) answers that without the
whole session (#1670): AngularLynx and ReactLynx only, their launches, the
six mount screens and scrolling, then a comparison with the last short
session.

**Run it by hand only.** It needs somebody's own phone, plugged in, unlocked
and left alone, so a person decides when. It isn't part of CI, a schedule or a
release, and no release waits for it.

```sh
# The fixture server, on the Mac
node fixtures/server.mjs

# AngularLynx's packages from this commit, and both apps built with them. Build
# before asking for the phone, and on the day: the builds hold the Mac's
# LAN address
(cd apps/angular-lynx && node scripts/use-local-packages.mjs --build)
python3 harness/ios_session.py build --builds <folder> --apps angular-lynx,react-lynx --no-rows --force

# The session, then the comparison. Run it again if it stops: it carries on
python3 harness/ios_short.py run --device <UDID> --builds <folder>

# The comparison again, with no phone, and one with the last full sessions
python3 harness/ios_short.py compare
python3 harness/ios_short.py compare --full
```

- **Phone time: about 30 minutes.** The first one, on 23 December 2026, took
  31 from taking the phone to giving it back, and 28 of them were the
  session's: 14 for the launches and mount screens, 14 for scrolling. A
  median that takes longer to settle makes it longer.
- **Stay near the phone for the first two minutes.** iOS may ask for the
  passcode, to let the UI test control the phone. The prompt goes away after
  about a minute, and the session ends if nobody answers it twice.
- **ReactLynx is the control.** The phone varies from one sitting to the
  next, so the comparison is of AngularLynx's median divided by
  ReactLynx's, not of AngularLynx's time alone. The control has to stay the
  same app: after ReactLynx's app or its framework is updated, a ratio can
  move with AngularLynx unchanged. So look at both apps' medians in the
  table before blaming one.
- **"More than the spread"** means that the ratio's change stays on one side
  of zero in 95% of random redraws of the two sessions' runs (`ios_short.py`'s
  docstring). About one row in twenty does that by chance, so measure
  again before acting on a single small one.
- **A row measured by different methods isn't judged.** The table says so in
  place of a verdict. ReactLynx's last full launches and mounts, on 15 December,
  were recorded with Instruments, which slows the apps, and a short session's
  apps time themselves. So with `--full`, only the scroll rows get a verdict.
- **The first scroll run after each install is compared apart.** It costs
  about 20% more CPU than the ones after it, in both apps. So the table's value
  is the mean of two medians: the first runs' and the others'. The CSV's
  `install_run` column says which is which. For 23 December's runs, made before
  the column, it was filled in from the sessions' logs.
- **A run whose list stopped at its end** (#1673) is left out, and named under
  the table. The harness makes such a run again since then, so only an older
  session's CSV holds one.
- **Only a finished session is compared with.** `run` writes `finished.txt` into
  the session's folder once every measurement has its runs, so one that stopped
  halfway doesn't become the next one's baseline.
- **Its results stay apart,** in `results/ios-short/session-<date>`. The
  website doesn't read that folder, so a short session never replaces a
  full one's numbers. Commit the folder, since the next session is compared
  with it.
- **Left out:** the busy scroll runs, which heat the phone, and the rows
  screen, which ReactLynx's app doesn't have.

### A session per rival (November's method)

The scripts each rival's session ran until #1455, which `ios_session.py`
reuses. They still work, and reproduce the November and early December
results: one session per rival, AngularLynx in each, every launch an
Instruments recording.

```sh
# 1. The fixture server, on the Mac
node fixtures/server.mjs

# 2. Build and install each app on the phone. build_ios_app.sh builds any of
#    them for a phone with the Mac's LAN address as the fixture origin (the
#    Expo apps need `expo prebuild` with the bundle ID first, see their
#    READMEs; NativeScript's CLI needs Ruby's xcodeproj gem, which the
#    script borrows from Homebrew's CocoaPods)
xcrun devicectl device install app --device <UDID> \
  "$(sh harness/build_ios_app.sh angular-lynx com.angularlynx.bench.angularlynx)"

# 3. Launch two apps in turn under Instruments
python3 harness/ios_launch.py --device <UDID> --runs 20 \
  --app angular-lynx=<bundle id> --app react-native=<bundle id> \
  --out results/ios/launch-<date>-react-native.csv

# 4. The screens of many elements: builds and installs both apps once, and
#    launches them on each screen (named in the launch's environment,
#    BENCH_SCREEN) with a lighter recording. --installed launches the apps
#    already installed instead, built with no screen
python3 harness/ios_mount.py --device <UDID> --rival react-native --runs 10

# 5. Scrolling: a UI test swipes up each app's list once, then ten times
#    measured, each launch
#    (harness/ios-scroll). With a third field, each app's .app, it keeps one
#    of the two installed at a time, beside the test's own runner app. Turn on
#    Do Not Disturb first: a run whose app a banner covers fails. A run
#    whose list stood at its end, or that measured no swipe, is made again, and
#    its screenshots (refused-<app>-<time>-before.png and -after.png) are kept
#    beside the CSV (SPEC.md, "Scrolling"). A CSV
#    without a swiped column is from before #1644, and its CPU and memory
#    don't compare with a later one's (SPEC.md, "Scrolling"): summarize.py tables
#    them apart, and the website doesn't build with both
ours=$(sh harness/build_ios_app.sh angular-lynx com.angularlynx.bench.angularlynx)
rival=$(sh harness/build_ios_app.sh react-native com.angularlynx.bench.rival)
python3 harness/ios_scroll.py --device <UDID> --runs 10 \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-native=com.angularlynx.bench.rival="$rival" \
  --out results/ios/scroll-<date>-react-native.csv
#    With --check, each app's probe also signposts its UIScrollView's
#    scrolling as Flutter's app signposts its own, and the CSV holds the
#    two measures of each swipe side by side (app_fps beside fps, and so on):
#    they agreed on 23 December (results/ios/scroll-check). Run it again
#    after changing either signpost, on an app that hitches too.
#    Its CSV goes in a folder of its own, as frame-check's does, so neither
#    summarize.py's scroll-*.csv nor the Benchmarks page counts its runs
python3 harness/ios_scroll.py --device <UDID> --runs 3 --check \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-native=com.angularlynx.bench.rival="$rival" \
  --out results/ios/scroll-check/<date>.csv

# 6. Sizes, and the medians
sh harness/ios_size.sh <app> path/to/App.app >> results/ios/size.csv
python3 harness/summarize.py results/ios/launch-*.csv
python3 harness/summarize.py results/ios/scroll-*.csv

# 7. The tap benchmarks: builds both apps once, and runs each benchmark
#    with the tapper, each launch naming its screen (the tap, update and
#    busy screens, and none, the Pokédex, for the first tap), one app
#    installed at a time beside its runner, as in
#    step 5. The scroll test's runner comes off first, to leave room for the
#    tapper's under the free team's three apps; step 5 left a benchmark app
#    on, which keeps the team trusted meanwhile. Turn on Do Not Disturb
#    first: a notification banner that drops in can take a tap (SPEC.md).
#    React Native needs `expo prebuild` with com.angularlynx.bench.rival
#    first, as in step 5
xcrun devicectl device uninstall app --device <UDID> com.angularlynx.bench.scroll.xctrunner
python3 harness/ios_tap_session.py --device <UDID> --rival react-lynx --runs 10
python3 harness/ios_tap_session.py --device <UDID> --rival react-lynx --handler main-thread --runs 10
python3 harness/ios_tap_session.py --device <UDID> --rival react-native --runs 10
python3 harness/summarize_taps.py results/ios/tap-*.csv results/ios/update-*.csv results/ios/busy-*.csv results/ios/first-tap-*.csv

# 8. The probe's frames against the frames iOS showed (SPEC.md, "Probe"): one
#    run of the tap screen with Instruments' Display and Hitches instruments
#    too, its traces kept. ios_tap.py launches each app on the tap screen
ours=$(sh harness/build_ios_app.sh angular-lynx com.angularlynx.bench.angularlynx)
rival=$(sh harness/build_ios_app.sh react-lynx com.angularlynx.bench.rival)
python3 harness/ios_tap.py --device <UDID> --bench tap --runs 1 \
  --instrument Display --instrument Hitches --keep-traces <folder> \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-lynx=com.angularlynx.bench.rival="$rival" \
  --out results/ios/probe-check/tap-<date>-react-lynx.csv
python3 harness/ios_probe_check.py <folder>/*.trace

# 9. The scroll metric's frame rate split into the app's frames and the
#    screen's swaps (#996): one app at a time, its Pokédex installed beside
#    the scroll test's runner, built as ios_scroll.py builds it, and launched
#    once by testWarmUp for the local network prompt. testSwipe swipes as
#    testScroll does, with no metrics, while Instruments records. It closes
#    the app if it's open, so xctrace launches the app only once testSwipe
#    prints BENCH_SWIPE_READY. With Time Profiler, xctrace (Xcode 27.2) says
#    the recording failed, but saves it. testSwipe fails if something covers
#    the app, and its trace then holds only the swipes before that, so it's
#    renamed, out of the check's way: record that app again (swipe.log says
#    what was in the way)
xcodebuild build-for-testing -project harness/ios-scroll/ScrollBench.xcodeproj \
  -scheme ScrollBench -destination id=<UDID> -derivedDataPath <folder>/runner \
  DEVELOPMENT_TEAM=<team> -allowProvisioningUpdates
TEST_RUNNER_BENCH_BUNDLE_ID=<bundle id> xcodebuild test-without-building \
  -xctestrun <folder>/runner/Build/Products/<name>.xctestrun -destination id=<UDID> \
  -only-testing:ScrollBench/ScrollBench/testWarmUp
TEST_RUNNER_BENCH_BUNDLE_ID=<bundle id> xcodebuild test-without-building \
  -xctestrun <folder>/runner/Build/Products/<name>.xctestrun -destination id=<UDID> \
  -only-testing:ScrollBench/ScrollBench/testSwipe > <folder>/swipe.log &
swiping=$!
until grep -q BENCH_SWIPE_READY <folder>/swipe.log; do sleep 0.2; done
xcrun xctrace record --device <UDID> --instrument Display --instrument Hitches \
  --instrument 'Time Profiler' --no-prompt --time-limit 22s \
  --output <folder>/<app>.trace --launch -- <bundle id>
wait $swiping || mv <folder>/<app>.trace <folder>/<app>.trace-failed
python3 harness/ios_frame_check.py <folder>/*.trace
```

The tap benchmarks need [XcodeGen](https://github.com/yonaskolb/XcodeGen)
(`brew install xcodegen`) for the tapper's project, and the phone set to
allow UI automation (Settings → Developer → Enable UI Automation). The
first app goes on the phone before the other comes off, xcodebuild installs
the tapper's test runner with its first test, and the runner stays for the
whole session while the two apps take turns beside it: iOS forgets it trusts
a developer when the last app that developer signed leaves the phone.
Add `--simulator` to `ios_tap.py` to check the harness on a simulator,
with apps built by `sh harness/build_ios_app.sh --simulator …`;
`--keep-traces <folder>` keeps each run's trace and the tapper's log.

The harness needs Xcode and `ideviceinfo` (`brew install libimobiledevice`)
for the battery level. The first launch of each app asks for local network
access on the phone: tap Allow.

A free Apple team (a Personal Team) can have three apps on a phone at once
and register ten App IDs a week, so the runs keep AngularLynx installed as
`com.angularlynx.bench.angularlynx` and put each other app in turn on
`com.angularlynx.bench.rival`. The scroll test's runner is an app too
(`com.angularlynx.bench.scroll.xctrunner`): with it and any other app of the
team on the phone, `ios_scroll.py` swaps the two benchmark apps, and the
test allows the local network prompt each new install brings.

Keep at least one of the team's apps on the phone, such as that runner. When
the last one is uninstalled, iOS forgets that the phone trusts the team's
developer, and every install after it fails ("invalid code signature") until
someone trusts it again in Settings > General > VPN & Device Management.

If an Expo app's `pod install` fails on `hermesvm.xcframework/Info.plist`,
CocoaPods' cache holds a broken Hermes download. Download the release tarball
from Maven (Hermes V1's is
`com/facebook/hermes/hermes-ios/<version>/hermes-ios-<version>-hermes-ios-release.tar.gz`)
and set `HERMES_ENGINE_TARBALL_PATH` to it for `expo prebuild`.

#### Scrolling while the app is busy

The same scroll runs, with each app's own thread kept busy while the UI
test swipes (#843): the busy Pokédex ([`SPEC.md`](SPEC.md), "Busy
Pokédex"), named at launch with `--screen`, as the other harnesses name
theirs. `--blank` has the probe measure how much of the list is blank in
each swipe ([`SPEC.md`](SPEC.md), "Blank"), as columns after the usual ones
(`ios_scroll.BLANK_FIELDS`), so these runs go to CSVs of their own,
`blank-<variant>-<date>-<rival>.csv`, which the Benchmarks page charts under
"Scrolling while the app is busy" and `summarize.py` tables per screen. The apps are the Pokédex builds, as in step 5, since the screen is
named at launch, but with the rival these runs compare (ReactLynx below, or
any other app, built as step 5 builds it).

On the iPhone, `ios_session.py` makes these runs for every app in one
session, taking turns as its other measures do:

```sh
python3 harness/ios_session.py run --device <UDID> --builds <folder> --measures blank
```

It's left out of the default measures, since a busy thread heats the phone,
and iOS slows a hot phone's CPU. On 23 December, two apps' turns took an
iPhone 14 Pro from nominal to serious. So each of these runs:

- waits for the phone to read nominal before it opens the app (`BENCH_COOL`,
  20 minutes at most)
- measures five swipes, not ten, and one on a launch that's busy from the start
- closes its app when it ends
- leaves the phone to rest for five minutes after a busy run, whatever it reads,
  also when the session is stopped and started again

A session of these runs makes no others, which would start on a warm phone.
And it ends if a busy app can't be closed.

If the phone gets hot all the same, or doesn't cool, the run closes its app
and the session ends there. Let the phone cool, then run the same command
again: it carries on from the runs in the session's folder. Each app makes
`--blank-runs` of each screen (4 to 6), and stops once a median settles: the
time blank a swipe on the busy screen, the first row on a busy launch, and
the CPU time a swipe on the idle screen, and in Flutter, whose rows the probe
can't see. The results of 23 December are
three runs of each screen in all eight apps, and five of AngularLynx's, made in
three sittings of one session: AngularLynx, ReactLynx and React Native 0.81
first (`--apps angular-lynx,react-lynx,react-native --blank-runs=3:3
--blank-turn=1`, 104 minutes, most of it rest), then NativeScript Angular (47
minutes), then Flutter, React Native 0.88, Ionic Angular and Angular Native (2
hours 30 minutes). The two later sittings each made one more run of
AngularLynx's screens, to compare the new apps with. Flutter has no busy
launches: they're made for the first row, which the probe can't see there, so
the session leaves them out.

By hand, two apps at a time. **These commands protect the phone from nothing:**
they don't wait for it to cool, stop when it gets hot, close the app or rest
the phone, so close the busy app yourself, and leave the phone five minutes
after each busy run. `--runs 1 --swipes 5` a time makes that easier. A busy run
that's refused, its list at its end, isn't made again for you.

```sh
ours=$(sh harness/build_ios_app.sh angular-lynx com.angularlynx.bench.angularlynx)
rival=$(sh harness/build_ios_app.sh react-lynx com.angularlynx.bench.rival)

# Idle, with the row markers: the same list's baseline
python3 harness/ios_scroll.py --device <UDID> --runs 10 --blank \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-lynx=com.angularlynx.bench.rival="$rival" \
  --screen angular-lynx=pokedex --screen react-lynx=pokedex \
  --out results/ios/blank-idle-<date>-react-lynx.csv

# Busy from fully drawn on: 100 ms slices of the app's own thread
python3 harness/ios_scroll.py --device <UDID> --runs 10 --blank \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-lynx=com.angularlynx.bench.rival="$rival" \
  --screen 'angular-lynx=pokedex?busy=100' --screen 'react-lynx=pokedex?busy=100' \
  --out results/ios/blank-busy-<date>-react-lynx.csv

# Busy from the launch on: first_row_ms is each launch's first frame with a
# row on screen. A slower start may need a longer --settle
python3 harness/ios_scroll.py --device <UDID> --runs 10 --blank --settle 6 \
  --app angular-lynx=com.angularlynx.bench.angularlynx="$ours" \
  --app react-lynx=com.angularlynx.bench.rival="$rival" \
  --screen 'angular-lynx=pokedex?busy=100&from=launch' \
  --screen 'react-lynx=pokedex?busy=100&from=launch' \
  --out results/ios/blank-busy-launch-<date>-react-lynx.csv
```

The launch's own first frame and fully drawn with the thread busy from the
start are `ios_launch.py --screen 'angular-lynx=pokedex?busy=100&from=launch'`
(and the same for the rival), the Pokédex's launches on that screen. Every
app has the `pokedex` screens, but not every app can be measured on them
yet ([`SPEC.md`](SPEC.md), "Busy Pokédex"): Flutter's blank columns stay
empty, since the probe can't see its rows. NativeScript and Flutter run
their app's code on the main thread, which a busy screen never lets go to
sleep, so on a busy screen the UI test doesn't wait for the app to idle, and
waits 8 s after each swipe rather than 4, in every app: a busy run's `cpu_ms`
and `memory_mb` don't compare with a plain run's.

`ios_scroll.py` builds the runner with `xcodebuild`, from the project
committed in `harness/ios-scroll`. After changing `project.yml`, run
`xcodegen` there (`brew install xcodegen`) to make the project again.

## On the iOS Simulator

The phone is shared, so the launch and mount runs can also go on a booted
Simulator, to see whether a change made an app faster or slower before
someone takes the phone. `ios_session.py` takes `--simulator` too, with
builds made by `build --simulator`: it launches with `simctl`, reads each
report from the app's container on the Mac, and leaves scrolling out. It
doesn't wait for a quiet Mac, as `ios_launch.py --simulator` does, so it's a
check that the apps report, not a measurement. The scripts below are what the
Simulator runs use:

```sh
# Build and install each app for the Simulator (it reaches the fixture server
# at localhost)
xcrun simctl install <UDID> \
  "$(sh harness/build_ios_app.sh --simulator angular-lynx com.angularlynx.bench.angularlynx)"

# Launch them in turn
python3 harness/ios_launch.py --simulator --device <UDID> --runs 20 \
  --app angular-lynx=<bundle id> --app react-lynx=<bundle id> \
  --out results/ios-simulator/launch-<date>-react-lynx.csv

# The screens of many elements
python3 harness/ios_mount.py --simulator --device <UDID> --rival react-lynx --runs 10
```

On the Simulator, Instruments' App Launch template records no launch phases
and Activity Monitor fails, so a Simulator run records fully drawn (the light
recording, from dyld's launch of the process), how long a mount screen took
from its own `MountStart` mark to fully drawn (`mount_ms`), and the app's
memory, which
`footprint` reads from its process on the Mac 6 s into the recording
(`--memory-after`), a few seconds after it's drawn. There's no first frame,
peak memory, battery or charging, and the thermal state is the Mac's.

[`harness/ios_page_check.py`](harness/ios_page_check.py) checks that every
app loads its list's second page. It scrolls each app as a scroll run does and
reads from the fixture server, which it starts itself, the pages the app asked
for. An app whose list stops at row 50 spends the rest of a scroll run bouncing
at its end, as Ionic's did (#1687). Run it after changing an app's list or
updating its framework, and before a session. It takes a minute or two an app,
once they're built:

```sh
python3 harness/ios_session.py build --simulator --no-rows --builds <folder>
python3 harness/ios_page_check.py --device <UDID> --builds <folder>
```

`--apps ionic-angular` checks one app, and it exits with 1 if any app fails.

Flutter builds Release for phones only, so its Simulator build is Debug (the
Dart compiled as it runs): a Simulator run checks that the Flutter app works
and reports its marks, but its times aren't Flutter's, and don't compare with
the other apps' even within a session.

Its numbers aren't a phone's. Every launch takes about 1.45 s longer, and
memory doesn't rank the apps as a phone does, so they're never charted:
`results/ios-simulator` isn't read by the website. Within a session they
compare, as long as the Mac stays quiet. Two builds of one app launched in
turn came within ±4% of each other (95% intervals).

Each launch there is mostly the Simulator's own, 1.6–2 s, and the host
holds a few launches in ten up by as much as a second, so the cost per
element is worked out differently from a phone's (#882):

- **15,000 elements, not 5,000.** `ios_mount.py --simulator` launches each
  kind at 1,500 and 15,000: on the Simulator, 3,500 more views add less than
  its launches move from one to the next.
- **One session per kind.** Each app is launched on both screens in turn,
  one build naming its screen at launch, so the host's drift falls on both
  screens alike, and the rows are split into the usual per-screen CSVs.
- **The mount alone** (#892). Each mount screen marks `MountStart` as its
  component starts (`SPEC.md`, "Marks"), and `track.py` times the screen
  from it to fully drawn, leaving out the Simulator's launch before it.
  Timed from the whole launch, even with the two above, ReactLynx's view was
  9.0 µs within ±18%.
- **The fastest mount.** `track.py` takes each screen's fastest mount
  rather than its median, since the host only ever adds time: (fastest
  15,000-element mount − fastest 1,500-element mount) / 13,500.

In one session per kind of 10 runs per build, the fastest mounts gave a
view 27.9 µs in AngularLynx and 8.5 µs in ReactLynx, a text 76.5 and
45.9 µs, and an image 32.3 and 10.4 µs, each within ±3% (95% intervals).
The fastest launches of the same sessions gave intervals of up to ±26%
(ReactLynx's view).

The Simulator runs on the Mac's cores, so a busy Mac slows it by 5–30%: the
harness waits until the Mac's load average is under
`--max-load` (half its cores by default) before each launch, and drops and
repeats a run whose load went over it. With more than two apps, the order
rotates as well as reversing, so each app follows each of the others in turn.

## On an Android emulator

AngularLynx and ReactLynx build for Android in the same shell (the project
`ng build --platform android` generates), so the two Lynx apps compare on
Android too. On an emulator, the runs go the same way the Simulator runs
go (a phone runs the same scripts, [below](#on-an-android-phone)):

```sh
# The fixture server, on the Mac, and an emulator (the E2E tests' AVD: a
# Pixel-sized phone on Android 14, arm64)
node fixtures/server.mjs
emulator -avd angular-lynx-e2e -no-window -no-audio -no-boot-anim -no-snapshot

# Build each app's release .apk and install it
adb install -r "$(sh harness/build_android_app.sh angular-lynx com.angularlynx.bench.angularlynx)"
adb install -r "$(sh harness/build_android_app.sh react-lynx com.angularlynx.bench.reactlynx)"

# Launch them in turn
python3 harness/android_launch.py --device emulator-5554 --runs 20 \
  --app angular-lynx=com.angularlynx.bench.angularlynx \
  --app react-lynx=com.angularlynx.bench.reactlynx \
  --out results/android-emulator/launch-<date>-react-lynx.csv

# The screens of many elements, from the same builds
python3 harness/android_mount.py --device emulator-5554 --rival react-lynx --runs 10

python3 harness/summarize.py results/android-emulator/launch-*.csv
```

`android_launch.py` points the device's `localhost:8787` at the Mac's with
`adb reverse`: both shells let plain HTTP reach only `localhost`, so the same
`.apk` works on an emulator and on a phone over USB. Each launch is
`am start -S -W`, a new process with the file caches warm (what Android calls
a cold launch). It records `am start -W`'s TotalTime as the first frame,
logcat's `Fully drawn` line (the shells' `Activity.reportFullyDrawn()`) as
fully drawn, and `dumpsys meminfo`'s total PSS and RSS 6 s into the launch
as memory, with the device's battery and thermal status and the Mac's load
average. Each app is launched once unmeasured first, so the work after an
install isn't in any run. Android reports a `reportFullyDrawn()` made
before the first frame at the first frame's time, so the two are equal when
an app had its screen complete before it let its splash screen go.

A mount screen is also timed from its own `MountStart` mark to its fully
drawn call (`mount_ms`), which leaves out the emulator's launch before it, as
on the Simulator (#892). Each app logs both with the device's monotonic
clock (`SPEC.md`, "Marks"). `android_mount.py` runs the mount screens as
`ios_mount.py --simulator` does (#904):

- **15,000 elements, not 5,000.** ReactLynx's 3,500 elements between the
  1,500 and 5,000 screens took only 88–164 ms on the emulator, so a few
  milliseconds of its scheduling were several percent of a cost.
  `--phone` keeps 5,000, as the iPhone does.
- **One session per kind.** Every app is launched on both screens in turn,
  so the host's drift falls on both alike, and the rows are split into the
  usual per-screen CSVs. One build of each app opens on every screen: each
  launch names its own (`android_launch.py --screen`, `SPEC.md`,
  "Benchmark screens").
- **A slow screen can have longer.** A launch lasts ten seconds, and one that
  isn't fully drawn by then has no time in its row. `--drawn-within 40` lets
  only that launch run on, for up to 40 seconds: Angular Native's 5,000
  images take 16 s or more on a Pixel 9.

It prints each cost per element from each screen's fastest `mount_ms` at the
end: (fastest 15,000-element mount − fastest 1,500-element mount) / 13,500.
In one session per kind of 10 runs per build, every cost came within ±3%
(95% intervals), where ReactLynx's had spread over ±13–22% from 1,500 and
5,000 elements in a session each (`results/android-emulator/README.md`).

The emulator runs on the Mac's cores, so as on the Simulator the harness
waits for the Mac's load average to be under `--max-load` before each
launch, records it with every run, and repeats a run whose load went over.
Its numbers aren't a phone's, so `results/android-emulator` isn't charted
either; within a session they compare.

## On an Android phone

The same scripts run on a phone plugged in over USB: give `--device` the
phone's serial (`adb devices`), which every adb call names, so an emulator
running beside it is never touched. `adb reverse` reaches the fixture
server over the cable, so the phone needs no network setup.

```sh
node fixtures/server.mjs

# Each app's release .apk, under the application ID android_mount.py knows it
# by (APP_IDS): com.angularlynx.bench.angularlynx, .reactlynx, .reactnative,
# .reactnative88, .angularnative, .nativescript, .ionic and .flutter
adb -s <serial> install -r "$(sh harness/build_android_app.sh angular-lynx com.angularlynx.bench.angularlynx)"
adb -s <serial> install -r "$(sh harness/build_android_app.sh react-lynx com.angularlynx.bench.reactlynx)"

# Keep the screen on while it's plugged in (put it back after with 0, or
# whatever `settings get global stay_on_while_plugged_in` said before)
adb -s <serial> shell settings put global stay_on_while_plugged_in 7

# The Pokédex, then the screens of many elements at 1,500 and 5,000
# (--phone), as on the iPhone. Name an --app for every app of the session,
# and every rival with commas between them.
python3 harness/android_launch.py --device <serial> --runs 20 \
  --app angular-lynx=com.angularlynx.bench.angularlynx \
  --app react-lynx=com.angularlynx.bench.reactlynx \
  --out results/android-<phone>/launch-<date>-react-lynx.csv
python3 harness/android_mount.py --device <serial> --rival react-lynx --runs 10 \
  --no-build --phone --max-load 0 --out-dir results/android-<phone>

# Scrolling. With Flutter among the apps, add --buffers flutter
python3 harness/android_scroll.py --device <serial> --runs 10 \
  --app angular-lynx=com.angularlynx.bench.angularlynx \
  --app react-lynx=com.angularlynx.bench.reactlynx \
  --out results/android-<phone>/scroll-<date>-react-lynx.csv

python3 harness/summarize.py results/android-<phone>/launch-*.csv
python3 harness/summarize.py results/android-<phone>/scroll-*.csv
```

A phone whose administrator limits how long it stays unlocked (a work
profile can) ignores that setting. The benchmark apps keep the screen on
while one is open, so a session still runs to its end, but the phone locks
if it's left between two.

All eight apps build for Android: `build_android_app.sh` says what each
needs. Ionic's page runs in a WebView renderer, a process of its own, which
`memory_mb` adds to the app's (`webview_mb` is its part).

`--max-load 0` turns the wait for a quiet Mac off for the screens of many
elements: the apps run on the phone's own cores, and the Mac only serves the
fixtures. Its load average is still recorded with every run. The Pokédex's
launches wait for data from the Mac, so keep the wait on for those: in a
session at a load of 21 to 74, on 18 cores, the busier half of the launches
took AngularLynx 7% longer than the other half, and ReactLynx 9%.
`--resume` carries on a session that was stopped, with only the launches its
CSV doesn't have yet.

`android_scroll.py` is the Android counterpart of `ios_scroll.py`. Each run
starts the app, waits for its list, and records SurfaceFlinger's frame
timeline and atrace's `input` category with Perfetto while `input swipe`
flings the list up eleven times, four seconds apart; the first swipe is a
warm-up. For each of the app's frames it reads when it was expected on
screen and when the app had it ready for SurfaceFlinger (the app's side of
the frame timeline, not when the screen showed it; a frame SurfaceFlinger
dropped isn't counted). Flutter draws into a surface of its own that has no
frame timeline, so `--buffers flutter` reads its frames from the buffers it
hands SurfaceFlinger instead: its rates compare, and its late frames are a
lower bound. Each swipe is bounded by its finger, from the
system's touch down for the app's window to the next swipe's, so a stall
inside a swipe stays in it. Android's own scroll views (React Native's,
Angular Native's and NativeScript's lists) fade their scroll bar out 300 ms
after the list stops, about 16 more frames, which are left out: counted, they
made a stall of every swipe's end. They're only left out when most of a run's
swipes end that way, so a stall in an app without a scroll bar always counts. A run whose swipes and motions don't pair up
isn't written, and the script exits with an error. Each swipe's row has its
duration (`scroll_ms`), frames per second over it (`fps`), frames per
second over the 400 ms from its first frame (`fast_fps`, while the list
moves fast, before a variable refresh rate slows the display as the fling
decelerates), and the frames that were late and by how much in all
(`hitches`, `hitch_ms`, `hitch_ratio`): late to their deadline, after two
or more missed vsyncs (a stall; one missed vsync, which both apps have in
nearly every swipe, isn't counted, nor the wait before the list's last
frame as it comes to rest), or a first frame more than 50 ms after the
finger landed, which also moves `fast_fps`'s window to start at 50 ms. The PSS after the last swipe is on the last
row. It reads the trace with Perfetto's `trace_processor_shell`
(`--trace-processor`, the PATH, or the copy Perfetto's Python package
downloads), and deletes it once read unless `--keep-traces` names a folder.
There's no CPU column yet.

The tap benchmarks run there too, on AngularLynx, ReactLynx and React Native
0.81, built with the tap probe (`harness/probe/TapProbe.java`, `SPEC.md`,
"Probe"), which stays off unless a launch asks for it:

```sh
# tap, update, busy or first-tap, a CSV each, with ios_tap.py's columns
python3 harness/android_tap.py --device <serial> --bench tap --runs 10 \
  --app angular-lynx=com.angularlynx.bench.angularlynx \
  --app react-lynx=com.angularlynx.bench.reactlynx \
  --app react-native=com.angularlynx.bench.reactnative \
  --out results/android-<phone>/tap-<date>-all.csv
python3 harness/summarize_taps.py results/android-<phone>/tap-*.csv

# The probe's frame times against the system's own
python3 harness/android_probe_check.py --device <serial> \
  --app angular-lynx=com.angularlynx.bench.angularlynx
```

An app can be in the session twice under two names, each with a screen of its
own: `--app react-lynx-main-thread=com.angularlynx.bench.reactlynx --screen
'react-lynx-main-thread=tap?handler=main-thread'`.

[`results/android-pixel-9`](results/android-pixel-9) holds the session with
all eight apps and the taps of three, and
[`results/android-pixel-9-pro-fold`](results/android-pixel-9-pro-fold) an
earlier one with the two Lynx apps, each with its README. Both are high-end
phones, so neither says how the apps compare on a budget one.

## The main thread's JavaScript, without a device

A device's mount time is AngularLynx's JavaScript and Lynx's native work
together, and a Simulator's launches drift by more than most changes to the
runtime save. [`harness/node-mount.mjs`](harness/node-mount.mjs) times the
JavaScript alone: it runs the app's built main-thread script against cheap
fakes of Lynx's `__*` element functions, and times a mount screen from its
`MountStart` mark to its `reportFullyDrawn()`. It runs the script in one of
two engines, each for its own job:

- **QuickJS (`--quickjs`), to time a change.** PrimJS, the interpreter the
  main thread runs on, is a fork of QuickJS and pays what it pays: each
  property read looks its name up in a hash table, a name the object doesn't
  have walks to its prototype, and a `Set`'s `forEach()` calls back into
  JavaScript from C for each entry. Each mount runs in a `qjs` process of
  its own, timed in wall time, as QuickJS has no clock of a thread's CPU
  time. Without a path, the first run fetches
  [bellard/quickjs](https://github.com/bellard/quickjs) at a pinned commit
  and builds it into `harness/.quickjs` (git-ignored) with `make qjs`, which
  takes a few seconds and needs git, make and a C compiler; `--quickjs <qjs>`
  takes one of your own, from 2025-04-26 or later.
- **Node under `--jitless`, for the profile by function** (`--profile`),
  which QuickJS can't give: how much of the mount is Angular's and how much
  the runtime's, and which of the runtime's functions take it (#909). With
  V8's JIT, the runtime's small functions inline away. Without it, V8 still
  has inline caches and hidden classes, which make the costs above nearly
  free, so a change to them reads as noise or less. Its time is the main
  thread's CPU time.

```sh
cd apps/angular-lynx
DEBUG=rspeedy BENCH_NO_MINIFY=1 BENCH_SCREEN='mount?kind=view&count=15000' npx ng build --environment lynx
node --jitless ../../harness/node-mount.mjs --runs 10 --profile

# A change against the build before it: the runs alternate between the two
cp dist/.lynx/main/main-thread.js /tmp/before.js
# ...change the runtime, run use-local-packages.mjs --build, build the app again...
node ../../harness/node-mount.mjs --quickjs --runs 20 \
  --script /tmp/before.js --script dist/.lynx/main/main-thread.js
```

#1347 shows the difference. It replaced a dozen reads of fields missing on
each new element, and found on its prototype, with one, and a `Set` with a
list. On the 15,000-view screen QuickJS measured it 4% faster in each of
two runs (−4.0% and −4.2% on the median), close to the iOS Simulator's
5.7%, where `--jitless` read −4.2% and then −1.1%, from the same two
scripts. Ablations of the runtime under QuickJS put the native-id registry
at about 4% of that screen and the scope class at about 2.7%; under
`--jitless` they read as close to nothing (#1348).

Neither engine's milliseconds are a phone's, so compare them only with
others from the same engine on one machine: two runs of one build agree
within about 1% in either. `BENCH_NO_MINIFY` keeps the functions' names for
the profile, and `DEBUG=rspeedy` keeps `dist/.lynx/main/main-thread.js`,
which a production build deletes once it's in the bundle.

### A scrolled row

[`harness/node-scroll.mjs`](harness/node-scroll.mjs) does the same for the
Pokédex as it scrolls (#856), where the Simulator records no CPU counters
and its instructions per swipe spread by over 15% from swipe to swipe. It
runs the app's main-thread script against the same fakes, with a native
list that asks for each row as it comes on screen and lets go of the one
that left it, a background thread that answers every request from the
fixture data in a task of its own, and a touch on a row every 16 rows, as
the scroll test's swipes land on one. It times 280 rows, and splits each
row's time into binding it (`list`, and `timers`, which also hold Angular's
ticks), the rows' detail responses (`responses`) and the touches. The
flushes, layout and drawing are native work it leaves out. It takes the
same `--quickjs`, `--profile` and `--script` options as `node-mount.mjs`, on
a build that opens on the Pokédex:

```sh
cd apps/angular-lynx
DEBUG=rspeedy BENCH_NO_MINIFY=1 npx ng build --environment lynx
node ../../harness/node-scroll.mjs --quickjs --runs 8
node --jitless ../../harness/node-scroll.mjs --runs 1 --profile
```

In QuickJS, two runs of one build agree within about 1.5% (8 runs each:
−0.7% on the median, +1.5% on the fastest). On a Mac that's busy with other
work, count instructions rather than time: `/usr/bin/time -l` prints how many
a process retired, and runs of one build spread by 0.2 to 2%, the most when
the Mac is busiest. Take a short scroll's from a long one's, so that loading
the script drops out, and alternate the builds:

```sh
# In apps/angular-lynx, as above
/usr/bin/time -l ../../harness/.quickjs/qjs --no-unhandled-rejection --module \
  ../../harness/quickjs-scroll.mjs dist/.lynx/main/main-thread.js \
  ../../fixtures/data/pokemon.json 280 10 16
```

The three numbers are the rows, the window and the rows between touches; run
it again with 20 rows, and divide the difference by 260. A first
`node-scroll.mjs --quickjs` run builds `qjs`. `investigations/list.md` has
what a row costs on master.

## Tracking AngularLynx against ReactLynx

[`simulator-benchmarks.yml`](../.github/workflows/simulator-benchmarks.yml)
runs the Simulator benchmark on demand: it builds this commit's AngularLynx
app (on the packed packages, `scripts/use-local-packages.mjs`) and the
ReactLynx app, launches the Pokédex 20 times each and each of the six mount
screens 10 times each, and [`harness/track.py`](harness/track.py) reads the
CSVs. It tracks four things as AngularLynx / ReactLynx: the Pokédex's fully
drawn time and its memory, and the cost of a view, a text and an image,
from each screen's fastest mount (from its `MountStart` mark to fully
drawn), (15,000-element screen − 1,500-element screen) / 13,500 (above). The host moves the
times by 5–30% from one run to the next, but it moves both apps of a session
alike, so the ratio keeps most of a change in AngularLynx and little of the
host's.

The job summary has the run's numbers, each ratio against its baseline (the
median of the 14 days before) and the last 14 days. The history keeps one
record a day, the latest run's, and each run on master hands it to the next
as an artifact (`simulator-benchmark-history`, kept 90 days); its CSVs are in
`simulator-benchmarks`. A ratio more than 10% off its baseline, the same way,
on each of the last three days it ran opens an issue labeled
`benchmark-alert`, or comments on the one that's open: one day is the host,
three in a row aren't. A run on another branch only measures.

It isn't a per-PR gate (the host moves a single run too much for that, and a
change of a few percent needs a quiet Mac, above, to see), and it isn't
scheduled: GitHub's free macOS runner can't run it. With the Simulator
booted, its 3 cores ran a load average of 84 to 303, and Instruments
recorded the first launch of each app, four times slower than on a laptop,
then hung before recording the next (#854). So it runs on a Mac with Xcode
27, about an hour and a half of builds and launches, in either of two ways.

**As the workflow**, which keeps the history and opens the issue. Register
the Mac as a
[self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/adding-self-hosted-runners)
of the repository (Settings → Actions → Runners → New self-hosted runner),
start it with `./run.sh`, and run the workflow from the Actions tab, or with
`gh workflow run simulator-benchmarks.yml --ref master`, whose `runner` input
is `self-hosted`. When it's done, stop the runner and remove it
(`./config.sh remove`, with the token from the same page), and delete its
folder. Don't leave it registered: the workflow runs only on
`workflow_dispatch`, which takes write access, but a runner left on a public
repository is one any later workflow could target. If Instruments has never
recorded on the Mac, record once by hand first (`xcrun xctrace record
--instrument 'Points of Interest' --device <udid> --time-limit 3s --launch --
<bundle id>`): macOS asks for an admin's password the first time, and a
runner can't answer it.

**By hand**, which measures without the history: save these lines as a
script and run it with `bash` from the repository root, after `npm ci` and
`npm run build`. Commit or stash any changes to
`benchmarks/apps/angular-lynx/package.json` and `package-lock.json` first,
since the script puts both back when it ends.

```sh
set -e
cleanup() {
  [ -z "${fixtures:-}" ] || kill "$fixtures" 2>/dev/null || true
  python3 benchmarks/harness/track.py shutdown || echo "Shutting the Simulator down failed" >&2
  git checkout benchmarks/apps/angular-lynx/package.json benchmarks/apps/angular-lynx/package-lock.json
}
trap cleanup EXIT
(cd benchmarks/apps/angular-lynx && node scripts/use-local-packages.mjs)
(cd benchmarks/apps/react-lynx && npm ci)
udid=$(python3 benchmarks/harness/track.py boot)
xcrun simctl install "$udid" "$(sh benchmarks/harness/build_ios_app.sh --simulator angular-lynx com.angularlynx.bench.angularlynx)"
xcrun simctl install "$udid" "$(sh benchmarks/harness/build_ios_app.sh --simulator react-lynx com.angularlynx.bench.rival)"
node benchmarks/fixtures/server.mjs & fixtures=$!
launch="benchmarks/results/ios-simulator/launch-$(date -u +%F)-react-lynx.csv"
python3 benchmarks/harness/ios_launch.py --simulator --device "$udid" --runs 20 \
  --app angular-lynx=com.angularlynx.bench.angularlynx --app react-lynx=com.angularlynx.bench.rival --out "$launch"
python3 benchmarks/harness/ios_mount.py --simulator --device "$udid" --rival react-lynx --runs 10
python3 benchmarks/harness/track.py report --launch "$launch" --mount-dir benchmarks/results/ios-simulator --summary summary.md
```

`use-local-packages.mjs` rewrites those two files to the packed packages.
`cleanup` stops the fixture server and the Simulator and puts the two files
back however the script ends, a failed build or launch included. Both harnesses append to the day's CSVs, and the report takes each
app's median of every row in them, so move a day's earlier
`launch-<date>-react-lynx.csv` and `mount-<date>-*` files out of
`results/ios-simulator` before a second session that day; the report finds
the mount CSVs by those names only.
