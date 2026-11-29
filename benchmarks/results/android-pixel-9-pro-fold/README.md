# Pixel 9 Pro Fold runs

AngularLynx against ReactLynx on a physical Android phone, from
`harness/android_launch.py`, `harness/android_mount.py` and
`harness/android_scroll.py` (issue #842). A Pixel 9 Pro Fold is a
high-end phone (Google Tensor G4, 16 GB): these numbers say nothing about a
budget phone, which #842 also asks for and is still to be measured.

## 2026-11-28, and scrolling on 2026-11-29

- **Phone:** Pixel 9 Pro Fold, folded, on its outer display (1080×2424,
  120 Hz), Android 17 canary build ZP11.260918.007. Plugged into the Mac's
  USB and charging from AC in both sessions: every run recorded battery
  100%, charging, thermal status 0 (none). Stay awake while plugged in
  (`stay_on_while_plugged_in`) was turned on for each session and put back
  after; no other setting was changed.
- **Apps:** both release `.apk`s, R8-minified and signed with the debug key,
  built with `harness/build_android_app.sh` in the shell generated from
  `packages/native` at fa55469b (Lynx 4.1.0). AngularLynx is the benchmark
  app on that commit's packages (`use-local-packages.mjs`, runtime 22.3.1,
  Angular 22.3.0). ReactLynx is `apps/react-lynx` (`@lynx-js/react`
  0.129.5, rspeedy 0.19.1).
- **Runs:** 20 Pokédex launches per app, then 10 per app on each of the six
  mount screens (1,500 and 5,000 elements, `--phone`, each kind's four
  builds in one session in `android_launch.py`'s rotating order). Each
  launch session starts with one unmeasured launch of each app. The next
  day, 10 scroll runs per app of ten measured swipes each, alternating A B,
  B A, on the same two Pokédex `.apk`s, which had stayed installed: the
  scroll runs of 2026-11-28 were measured before `android_scroll.py` left
  out the frames SurfaceFlinger dropped, and were taken again under it.
- **The Mac:** an Apple silicon Mac with 12 cores, busy with other work
  (emulators and builds of other sessions): its 1-minute load average went
  from 1.6 to 172 (median 14) over the mount runs, and from 1.6 to 42.6
  (median 2.4) over the scroll runs. The apps run on the phone's cores, so
  the runs were taken with `--max-load 0`; the Mac only served the
  fixtures, over `adb reverse`. The load is in every row.

### The Pokédex

Medians of 20 launches per app (`launch-2026-11-28-react-lynx.csv`):

|                                       | AngularLynx | ReactLynx |
| ------------------------------------- | ----------- | --------- |
| First frame (`am start -W` TotalTime) | 176.5 ms    | 163.5 ms  |
| Fully drawn                           | 199.5 ms    | 231.0 ms  |
| Memory (PSS, 6 s in)                  | 130.1 MB    | 130.1 MB  |
| Memory (RSS, 6 s in)                  | 278.7 MB    | 279.9 MB  |

- **AngularLynx's list is complete about 30 ms sooner,** though ReactLynx
  shows its first frame about 13 ms sooner. Every AngularLynx launch's fully
  drawn time was under every ReactLynx one's (186–212 ms against 219–255).
  Launched again or after the other app made no difference on Android
  (within 2 ms in both apps, `summarize.py`).
- **Memory is the same in both,** within 0.1 MB of PSS. It's about twice the
  emulator's (59 MB), which is the phone's own: the same `.apk`s.

### Screens of many elements

Medians of 10 launches per app and screen. `mount_ms` is from the screen's
`MountStart` mark to its fully drawn call; fully drawn and first frame are
from the launch's start.

| Screen       | AngularLynx `mount_ms` | ReactLynx `mount_ms` | AngularLynx fully drawn | ReactLynx fully drawn | AngularLynx first frame | ReactLynx first frame |
| ------------ | ---------------------- | -------------------- | ----------------------- | --------------------- | ----------------------- | --------------------- |
| 1,500 views  | 94.1 ms                | 116.8 ms             | 250 ms                  | 220 ms                | 250 ms                  | 208 ms                |
| 5,000 views  | 303.2 ms               | 344.2 ms             | 500 ms                  | 444 ms                | 500 ms                  | 307 ms                |
| 1,500 texts  | 164.8 ms               | 201.3 ms             | 329 ms                  | 306 ms                | 329 ms                  | 220 ms                |
| 5,000 texts  | 557.5 ms               | 596.5 ms             | 753 ms                  | 704 ms                | 753 ms                  | 352 ms                |
| 1,500 images | 114.3 ms               | 160.1 ms             | 273 ms                  | 260 ms                | 273 ms                  | 200 ms                |
| 5,000 images | 362.7 ms               | 503.5 ms             | 565 ms                  | 607 ms                | 565 ms                  | 332 ms                |

Each cost per element is (5,000-element screen − 1,500-element screen) /
3,500 from `mount_ms`, from the medians, with what `android_mount.py`
prints from the fastest runs beside it:

|                         | From the medians | From the fastest (95% bootstrap interval) |
| ----------------------- | ---------------- | ----------------------------------------- |
| AngularLynx per `view`  | 59.8 µs          | 61.6 µs (±3%)                             |
| ReactLynx per `view`    | 65.0 µs          | 28.1 µs (±128%)                           |
| AngularLynx per `text`  | 112.2 µs         | 111.3 µs (±1%)                            |
| ReactLynx per `text`    | 112.9 µs         | 111.7 µs (±4%)                            |
| AngularLynx per `image` | 71.0 µs          | 68.8 µs (±3%)                             |
| ReactLynx per `image`   | 98.1 µs          | 94.3 µs (±5%)                             |

What they show:

- **On this phone a screen costs AngularLynx no more than ReactLynx to
  build, once it starts.** Its `mount_ms` is lower on every screen, and per
  element it's level on texts, about the same on views and about 30% less on
  images. That's unlike the emulator, where AngularLynx took about twice
  ReactLynx's time per element (`../android-emulator/README.md`). The two
  measure different hardware, so this doesn't say why.
- **ReactLynx's per-view cost from the fastest runs is one run, not the
  phone.** One 5,000-view launch (run 5) mounted in 212.8 ms with 208.6 MB of
  PSS, where its other nine took 306–380 ms with 240–243 MB, so it may not
  have had every view in its tree when it reported. Its median-based 65 µs
  is the one to read; the other screens' two columns agree.
- **ReactLynx shows something sooner, and AngularLynx shows the whole
  screen at once.** AngularLynx keeps its splash screen until the screen is
  built, so its first frame is the complete screen and Android reports its
  fully drawn call, made before that frame, at the frame's time. ReactLynx
  lets the splash go at its first commit, 12–352 ms (by the medians) before
  its screen is complete, more the bigger the screen. From the launch, ReactLynx's 5,000-element screens are complete
  sooner for views and texts (by 56 and 49 ms) and later for images (by
  42 ms).
- **ReactLynx starts its mount sooner after launch:** its `MountStart` comes
  about 100 ms in on every screen. AngularLynx's fully drawn minus its
  `mount_ms` is 158–199 ms, which also holds the drawing of its first frame
  after the call, so it grows with the screen.

### Scrolling

10 runs per app on 2026-11-29, each ten measured swipes after a warm-up
(`scroll-2026-11-29-react-lynx.csv`, a row per swipe). Each swipe moves the
finger up half the screen in 150 ms, four seconds apart. Medians over the
runs, from `summarize.py` (each run's swipes added up first), and over every
swipe for the 400 ms columns. The times are the app's (when it had each
frame ready), not the screen's, and a frame SurfaceFlinger dropped for a
newer one isn't counted. None of the 20 traces had such a frame, so the
filter itself left nothing out, and the change from the runs of 2026-11-28
(in brackets) is the session's:

|                                               | AngularLynx           | ReactLynx              |
| --------------------------------------------- | --------------------- | ---------------------- |
| Frames per second over the whole swipe        | 116.4 (118.4)         | 116.9 (118.9)          |
| Frames per second over a swipe's first 400 ms | 113.0 (118.5)         | 112.6 (120.5)          |
| Median instantaneous rate, first 400 ms       | 122.4 (122.1)         | 122.0 (122.8)          |
| Hitch ratio (ms/s, median of runs / p90)      | 0.0 / 0.0 (0.0 / 0.5) | 0.0 / 0.1 (0.0 / 0.0)  |
| Late frames over all swipes, their total      | 0, 0 ms (4, 45.8 ms)  | 1, 15.0 ms (2, 0.6 ms) |
| Memory after the last swipe (PSS)             | 141.9 MB (141.7 MB)   | 161.8 MB (161.5 MB)    |

What they show:

- **Both apps make frames at about 117 a second through the whole fling.**
  Unlike the iPhone, where every app averages about 85 over a swipe because
  ProMotion lowers the rate as the fling decelerates (#996), the apps keep
  their rate until the list stops. These are the apps' frames, not the
  screen's: the instantaneous rate reads a little over 120 because the
  apps' frames are a little under 8.33 ms apart.
- **A swipe's first 400 ms is a little slower than the rest, in both
  apps,** about 113 a second against 117. In the swipes looked at, the
  drag's first few frames came 12–15 ms apart before the rest came about
  8 ms apart, which looks like the display coming up from its idle rate. On
  2026-11-28 the first 400 ms were as fast as the rest; what differed
  between the two days isn't known. The two apps are level on both days.
- **Neither app hitches to speak of.** AngularLynx had no late frame in 100
  swipes; ReactLynx had one in 100 (15.0 ms, 10.2 ms/s for that swipe).
- **AngularLynx's fling stops short at a page's end; ReactLynx's doesn't.**
  In every AngularLynx run, swipes 2, 5 and 8 (in three runs, 2 and 8 only)
  stopped after 200–500 ms rather than the usual 1.45 s, where ReactLynx's
  every swipe ran the full 1.45 s. Three swipes go through about a page of
  50 rows, so it looks like AngularLynx's list reaches the end of the rows it
  has before the next page arrives, and ReactLynx's asks for the next page
  sooner. It's the Pokédex's threshold item count, bound as an attribute:
  Android's list ignores it as a string, and #1063 hands it to Lynx as a
  number. Those short swipes are in the CSV and in the medians, as they are
  what the list did.
- **AngularLynx takes about 20 MB less after scrolling,** 141.9 against
  161.8 MB of PSS, though its short swipes (above) mean it had moved through
  fewer rows.
