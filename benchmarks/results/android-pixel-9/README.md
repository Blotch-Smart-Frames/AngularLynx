# Pixel 9 runs

All eight benchmark apps on a physical Android phone, from
`harness/android_launch.py`, `harness/android_mount.py` and
`harness/android_scroll.py` (issue #842). A Pixel 9 is a high-end phone
(Google Tensor G4): these numbers say nothing about a budget phone.

An earlier session on a Pixel 9 Pro Fold, with the two Lynx apps alone, is in
`../android-pixel-9-pro-fold`. The two don't compare: that phone's screen ran
at 120 Hz, and both apps were older builds.

## 2026-12-29

- **Phone:** Pixel 9, 1080×2424, Android 17 (CP4A.270105.003), its screen at
  60 Hz, the phone's default (Smooth Display off). Plugged into the Mac's USB
  and charging: every run recorded battery 80%, charging, thermal status 0
  (none). Stay awake while plugged in was on.
- **Apps:** each app's release `.apk` from `harness/build_android_app.sh`,
  signed with the debug key. AngularLynx is the benchmark app on the packages
  of 1f4a4426 (runtime 22.3.12, Lynx 4.3.0, Angular 22.3.0), and ReactLynx is
  `@lynx-js/react` 0.130.1 in the same shell. The others: React Native 0.81.5
  (Expo 54) and 0.88.1 (Expo 58), Angular Native on React Native 0.88.1
  (Angular 22.3.4), NativeScript 9.2 with Angular 22.3.4, Ionic Angular 9.1.2
  on Capacitor 9.2.1, and Flutter 3.50.4.
- **Runs:** ten launches per app on each of the six screens of many elements,
  ten scroll runs per app of ten measured swipes, and twenty launches per app
  of the Pokédex. The apps took turns, run by run. Each session starts with
  one unmeasured launch of each app.
- **The Mac** was busy with other work: its load average is in every row. The
  apps run on the phone's cores, so the screens and the scrolling were taken
  with `--max-load 0`. The Pokédex's launches wait for data from the Mac, so
  they were made with its other work paused, at a load of 4 to 18 (median 8,
  on 18 cores), and a launch that went over 18 was made again.

Four sets of runs were spoiled, so each was dropped whole and taken again:

- the first Pokédex launches: another app was installed and opened on the
  phone in the middle of them;
- the second Pokédex launches: the Mac's load ran from 21 to 74, and the
  busier half of them took AngularLynx 7% and ReactLynx 9% longer than the
  other half, as each launch waits for data from the Mac;
- the first scroll runs: `android_scroll.py` counted the scroll bar's fade
  after each swipe as the list still moving, in the apps that use Android's
  own scroll views;
- the first image screens: the fixture server stopped part of the way
  through, so the images stopped loading.

### The Pokédex

Medians of twenty launches per app, from the launch; p90 beside the time to
fully drawn. Memory is PSS six seconds in:

| App                  | First frame | Fully drawn | Fully drawn, p90 | Memory |
| -------------------- | ----------- | ----------- | ---------------- | ------ |
| AngularLynx          | 177 ms      | 189 ms      | 199 ms           | 162 MB |
| ReactLynx            | 168 ms      | 205 ms      | 213 ms           | 171 MB |
| React Native 0.81    | 369 ms      | 450 ms      | 463 ms           | 213 MB |
| React Native 0.88    | 307 ms      | 349 ms      | 362 ms           | 206 MB |
| Angular Native       | 225 ms      | 391 ms      | 418 ms           | 200 MB |
| NativeScript Angular | 365 ms      | 426 ms      | 454 ms           | 177 MB |
| Ionic Angular        | 196 ms      | 406 ms      | 427 ms           | 264 MB |
| Flutter              | 182 ms      | 182 ms      | 192 ms           | 203 MB |

- **Flutter's and AngularLynx's lists are complete first,** at 182 and
  189 ms. The two are close: most launches of each fall within the other's
  range.
- **AngularLynx's is complete about 15 ms sooner than ReactLynx's,** and
  160–260 ms sooner than in the other five. ReactLynx shows its first frame
  about 10 ms sooner.
- **AngularLynx uses the least memory:** 162 MB, against ReactLynx's 171 MB,
  NativeScript's 177 MB and 200 MB or more in the rest. Ionic's includes the
  process its web view draws in.
- **The Lynx apps' images look slightly different on Android:** each row's
  placeholder stays drawn behind its picture (#1728).

### Screens of many elements

Medians of ten launches per app and screen, in milliseconds. From the
launch to every element on screen:

| App                  | 1,500 views | 5,000 views | 1,500 texts | 5,000 texts | 1,500 images | 5,000 images |
| -------------------- | ----------- | ----------- | ----------- | ----------- | ------------ | ------------ |
| AngularLynx          | 224         | 364         | 267         | 498         | 232          | 414          |
| ReactLynx            | 200         | 374         | 271         | 547         | 233          | 462          |
| React Native 0.81    | 468         | 910         | 718         | 1,722       | 817          | 2,130        |
| React Native 0.88    | 364         | 748         | 583         | 1,526       | 595          | 1,579        |
| Angular Native       | 396         | 732         | 641         | 1,621       | 2,005        | 23,993       |
| NativeScript Angular | 427         | 570         | 537         | 979         | 458          | 682          |
| Ionic Angular        | 344         | 370         | 345         | 394         | 396          | 407          |
| Flutter              | 183         | 195         | 251         | 447         | 265          | 313          |

From the screen starting to render to it being complete (`mount_ms`), which
leaves out the app's launch before it:

| App                  | 1,500 views | 5,000 views | 1,500 texts | 5,000 texts | 1,500 images | 5,000 images |
| -------------------- | ----------- | ----------- | ----------- | ----------- | ------------ | ------------ |
| AngularLynx          | 62          | 170         | 100         | 297         | 74           | 218          |
| ReactLynx            | 82          | 250         | 156         | 424         | 108          | 347          |
| React Native 0.81    | 95          | 308         | 328         | 1,073       | 432          | 1,406        |
| React Native 0.88    | 76          | 245         | 291         | 835         | 302          | 671          |
| Angular Native       | 169         | 505         | 419         | 1,400       | 1,786        | 23,767       |
| NativeScript Angular | 155         | 260         | 272         | 715         | 187          | 404          |
| Ionic Angular        | 10          | 23          | 18          | 47          | 39           | 58           |
| Flutter              | 5           | 11          | 66          | 206         | 77           | 103          |

What they show:

- **Flutter is first on four of the six screens.** Ionic has 5,000 texts up
  before it, and both Lynx apps 1,500 images. Neither Flutter nor Ionic makes
  a native view per element: Flutter draws the screen itself, and Ionic's
  elements are a web page's.
- **AngularLynx is ahead of ReactLynx on the screens of 5,000.** ReactLynx's
  launches fall into two groups there, so its medians aren't a typical
  launch. On views and texts, the quicker group's mark comes before the last of
  the screen is drawn (below), so the slower one is the one to compare:

  | Screen       | AngularLynx | ReactLynx, slower group | ReactLynx, quicker group |
  | ------------ | ----------- | ----------------------- | ------------------------ |
  | 5,000 views  | 364         | 387 (7 launches)        | 259 (3 launches)         |
  | 5,000 texts  | 498         | 616 (5 launches)        | 486 (5 launches)         |
  | 5,000 images | 414         | 472 (8 launches)        | 303 (2 launches)         |

  The images' marks couldn't be checked (below), so it isn't known whether the
  two quicker launches there are early as well.

- **At 1,500 the two are level on texts and images** (within 4 ms), and
  ReactLynx has the views up 24 ms sooner. Both are ahead of React Native,
  Angular Native and NativeScript on every screen.
- **ReactLynx shows something sooner.** Its first frame is 185–246 ms in (the
  medians), with the rest of the screen still to come; AngularLynx keeps its splash
  screen until the whole screen is there. Both are in the CSVs
  (`first_frame_ms`).
- **Angular Native's 5,000 images take 16.5–25.4 s, and 1,500 take 2 s.** The
  cost grows with the square of the count. The app stopped responding to a
  touch during one, and Android's report has the UI thread in the phone's
  content capture, which looks for each new view's label among all the
  others. React Native 0.88 uses the same image library and isn't slowed that
  way. It keeps its splash screen until every image view is there, which may
  be why; that wasn't tested.

**The marks were checked against the frames each app drew,** in Android's
frame timeline (a Perfetto trace), in two to fourteen more launches per app of
the 5,000 views and texts:

- **AngularLynx, both React Natives and NativeScript call it before their
  first frame,** and Android then gives that frame's time as the fully drawn
  time. So the first table has when they were drawn. `mount_ms` ends at the
  call: AngularLynx's first frame came 57–67 ms after it, React Native's
  260–460 ms after.
- **Angular Native's mark is within 35 ms of its last frame.** Before this
  session its image screens' mark could come seconds early: they're from a
  build with that fixed (`SPEC.md`, "Marks"). Its views and texts are from the
  build before.
- **ReactLynx's mark comes early in some launches,** the quicker group above:
  the frame with the last of the screen came 74–107 ms after it. In the others
  that frame came first, or within 65 ms.
- **Ionic's mark may be early by 35–85 ms:** its web view drew four or five
  more frames in that time.
- **Flutter has no frame timeline.** Its screens were recorded with
  `screenrecord`, and agreed with its marks to within half a second.

So on views and texts, ReactLynx's and Ionic's times are a little too short, and
none of the others' too short by more than Angular Native's 35 ms, but for
Flutter's, which weren't checked as closely. The images can't be checked this
way: every app goes on drawing them as they load.

### Scrolling

Swiping up the Pokédex's list, ten swipes a run, ten runs an app (nine for
Angular Native and NativeScript). Medians of the runs, each run's swipes
added up first, from `summarize.py`. The hitch ratio is how late frames were,
in milliseconds per second of scrolling, where Apple calls under 5 good and
over 10 bad.

| App                  | Frames per second | First 400 ms | Hitch ratio | Swipes with a late frame | Memory after |
| -------------------- | ----------------- | ------------ | ----------- | ------------------------ | ------------ |
| AngularLynx          | 60.2              | 60.3         | 0.0 ms/s    | 0 of 100                 | 177 MB       |
| ReactLynx            | 60.1              | 60.2         | 0.0 ms/s    | 0 of 100                 | 189 MB       |
| React Native 0.81    | 59.4              | 60.3         | 8.0 ms/s    | 31 of 100                | 281 MB       |
| React Native 0.88    | 59.5              | 60.4         | 7.2 ms/s    | 32 of 100                | 271 MB       |
| Angular Native       | 52.0              | 49.9         | 203.0 ms/s  | 90 of 90                 | 334 MB       |
| NativeScript Angular | 60.2              | 60.2         | 5.0 ms/s    | 87 of 90                 | 207 MB       |
| Ionic Angular        | 60.1              | 60.2         | 0.5 ms/s    | 15 of 100                | 291 MB       |
| Flutter              | 58.6              | 58.6         | 5.0 ms/s    | 21 of 100                | 239 MB       |

- **Neither Lynx app had a late frame,** in 100 swipes each, and they use the
  least memory. At 60 Hz every app but Angular Native keeps up with the
  screen, or nearly, so this says little about how they'd compare at 120 Hz.
- **React Native's late frames come in the same three swipes,** the second,
  fifth and eighth of every run. The rest have next to none.
- **NativeScript's are many and small:** a late frame in nearly every swipe,
  by 1.6 ms on average.
- **Angular Native is late in every swipe,** by 13 ms a frame on average, and
  runs at about 52 frames per second. Why wasn't looked into.
- **Flutter's late frames are a lower bound.** Android has no frame timeline
  for a surface an app draws itself, so a frame of Flutter's only counts as
  late after two or more missed ones (`harness/android_scroll.py`).
- **Ionic's memory** includes the process its web view draws in.
- **A few swipes stopped early:** 2 of AngularLynx's 100, 2 of ReactLynx's, 2
  of React Native 0.81's and 1 of 0.88's, 2 of Ionic's, and 10 of Angular
  Native's 90, at least 150 ms short of the app's median. All but one are the
  second or eighth swipe of a run, about where a page of 50 rows ends, so the
  list most likely got there before the next page came from the Mac, which was
  busy. A list that stops has no late frame, so these don't show in the hitch
  ratio.
- **One swipe has the scroll bar's fade in it** (React Native 0.81, run 4,
  swipe 10: 2,061 ms and 3 hitches), which the harness's check for it missed
  and has since been fixed. It moves none of the medians here.

The session was stopped in its tenth round, when the Mac ran short of memory,
with Angular Native and NativeScript still to go: those two have nine runs.
