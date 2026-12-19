# Why React Native 0.88 scrolls at 110 frames a second (#996)

On 18 December 2026, on the iPhone 14 Pro (iOS 27.2.1), React Native 0.88's
Pokédex and AngularLynx's were each recorded once with Instruments' Display,
Hitches, Core Animation Commits and Time Profiler instruments, while a UI test
swiped the list up three times as the scroll test's `testSwipe` does (README
step 9, which this check added). Both are
release builds made on 16 December for the phone. `ios_frame_check.py` split
each swipe into the app's frames and the screen's swaps, below.

**React Native 0.88's list draws as many frames as every other app's.** Each
swipe starts at about 115 new frames a second in both apps. After about a
second, UIKit's deceleration drops to 60, in both apps. Over the whole swipe
that's about 85 a second in both, the rate the benchmark measured for every app
but React Native 0.88.

**React Native 0.88's screen swaps at 120 Hz to the end of each recorded
swipe,** and shows the same frame twice from the second on. The scroll
benchmark's frame rate follows the screen's swaps: about 115 here. So React
Native 0.88's higher number is frames repeated, not a difference anyone sees.
AngularLynx's screen swaps when its list draws, so its two numbers agree.

**The 16 December session's swipes come in two kinds,** and this recording
caught only the faster one. Of React Native 0.88's 100 measured swipes there,
56 came out at 110.7 to 118.3 frames a second, like the three recorded here.
The other 44 came out at 99.6 to 103.2, with 1 to 6 of them in every launch.
The page's 110 is the two kinds together. A swipe at about 101 means the
screen stayed at 120 Hz for only part of its deceleration, which the
explanation below doesn't account for. The list's own frames, about 85 a
second, aren't in question: the recording shows them directly.

**What keeps React Native 0.88's screen at 120 Hz is most likely
react-native-worklets** 0.13.0, which the app depends on with Reanimated 4.7.1.
The app's own code uses neither, but `react-native-gesture-handler` 3.3.0 loads
both when they're installed, and that starts Worklets' UI runtime. The UI
runtime's `requestAnimationFrame` asks for the next frame at the end of every
frame, from launch on (`setupRequestAnimationFrame` in
`src/runLoop/uiRuntime/requestAnimationFrame.ts`, "Schedule next frame"), on
`AnimationFrameQueue`'s display link, which asks for 60 to 120 frames a second
(`AnimationFrameQueue.mm`). In the Time Profiler samples, that display link runs
on the main thread through every second of the trace, idle or not. The only
other display links in the samples are UIKit's scroll view's and React Native's
Animated's, which ticks during the swipes; React Native 0.81 has the same
Animated code. Its app has react-native-worklets 0.5.1, which asks for a frame
only when a callback is waiting, and it scrolls at 85 like the rest. A build of
React Native 0.88 with the loop stopping when idle wasn't measured swiping: the
phone ran out of storage first. When it is, recording more swipes per launch
should catch both kinds (#1539).

The screen running at 120 Hz doesn't make the list draw more often: UIKit moves
the list at its own rate, 60 times a second as it slows. So an AngularLynx app
asking iOS for 120 Hz while its list scrolls would repeat frames too, and spend
power on them.

### React Native 0.88

LaunchPerfRN088 (2843)

| swipe | from (s) | length (s) | app's frames/s | screen's swaps/s | first 400 ms: app's | first 400 ms: screen's | after 1 s: app's | after 1 s: screen's |
| ----: | -------: | ---------: | -------------: | ---------------: | ------------------: | ---------------------: | ---------------: | ------------------: |
|     1 |     4.33 |       2.50 |           84.7 |            116.7 |               115.0 |                  110.0 |             62.6 |               117.2 |
|     2 |    11.12 |       2.52 |           85.4 |            114.3 |               115.0 |                  110.0 |             63.9 |               113.3 |
|     3 |    17.91 |       2.52 |           85.4 |            116.3 |               115.0 |                  112.5 |             63.9 |               115.9 |

Median over the whole swipe: the app's 85.4 frames a second, the screen's 116.3 swaps a second, 3 swipes

### AngularLynx

LaunchPerfAL (2864)

| swipe | from (s) | length (s) | app's frames/s | screen's swaps/s | first 400 ms: app's | first 400 ms: screen's | after 1 s: app's | after 1 s: screen's |
| ----: | -------: | ---------: | -------------: | ---------------: | ------------------: | ---------------------: | ---------------: | ------------------: |
|     1 |     4.32 |       2.49 |           83.8 |             86.2 |               115.0 |                  117.5 |             60.9 |                64.3 |
|     2 |    11.02 |       2.52 |           84.8 |             86.4 |               117.5 |                  115.0 |             62.3 |                65.6 |
|     3 |    17.77 |       2.51 |           84.5 |             86.0 |               117.5 |                  115.0 |             62.2 |                64.9 |

Median over the whole swipe: the app's 84.5 frames a second, the screen's 86.2 swaps a second, 3 swipes
