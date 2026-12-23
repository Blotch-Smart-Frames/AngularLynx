# Flutter paints about 120 frames a second as it scrolls (#1631)

On 23 December 2026, on the iPhone 14 Pro (iOS 27.2.1), Flutter's Pokédex
(release build, Flutter 3.50.4) was recorded once with Instruments' Display and
Hitches instruments while a UI test swiped the list up three times (README
step 9). The scroll benchmark had measured it at about 119 frames a second,
where the other apps are at about 85. React Native 0.88's 110 had turned out to
be frames shown twice (`frame-check-2026-12-18.md`), so this checks Flutter's.

**Flutter paints a frame for nearly every one the screen shows.** It painted
about 120 a second, to the end of each swipe. UIKit moves the other apps' lists
60 times a second as they slow. Flutter moves its list itself, and keeps to the
screen's 120 Hz.

Flutter draws into a Metal layer of its own, past Core Animation's commits, so
Hitches' table of updates holds three rows for the whole recording.
`ios_frame_check.py` counts the frames the app painted instead: its GPU writes
to its full-screen surfaces, one a command buffer. That says a frame was
painted, not that it differs from the last one: this check can't say how many of
the 120 look different.

The first swipe starts slower (85 a second for its first 400 ms). The benchmark
leaves each launch's first swipe out.

### Flutter

LaunchPerfFlutter (21824)

| swipe | from (s) | length (s) | app's frames/s | screen's swaps/s | first 400 ms: app's | first 400 ms: screen's | after 1 s: app's | after 1 s: screen's |
| ----: | -------: | ---------: | -------------: | ---------------: | ------------------: | ---------------------: | ---------------: | ------------------: |
|     1 |     3.93 |       2.87 |          114.8 |            114.1 |                85.0 |                   85.0 |            120.1 |               118.5 |
|     2 |     8.65 |       2.68 |          120.7 |            116.6 |               125.0 |                  115.0 |            120.5 |               115.8 |
|     3 |    13.19 |       2.72 |          120.5 |            118.3 |               122.5 |                  115.0 |            120.3 |               118.5 |

Median over the whole swipe: the app's 120.5 frames a second, the screen's 116.6 swaps a second, 3 swipes
