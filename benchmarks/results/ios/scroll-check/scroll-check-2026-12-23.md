# Does an app's own scroll signpost measure what UIKit's does? (#1631)

Yes. On 23 December 2026, on the iPhone 14 Pro (iOS 27.2.1), `ios_scroll.py
--check` measured each swipe of two `UIScrollView` apps both ways: with UIKit's
own signposts, and with the interval Flutter's app emits (`Scroll`, subsystem
`com.angularlynx.bench`), which the probe emitted for these two. Three launches
of ten swipes each, release builds of the day. Neither measure missed a swipe.

| App                                                 | Measure                   |   UIKit's | The app's | Difference, per swipe |
| --------------------------------------------------- | ------------------------- | --------: | --------: | --------------------: |
| AngularLynx (`2026-12-23.csv`)                      | Duration, median          |  2,500 ms |  2,516 ms |     9 to 16 ms longer |
|                                                     | Frames per second, median |      86.2 |      85.8 |      0.1 to 0.6 lower |
|                                                     | Hitches, all 30 swipes    |         0 |         0 |                  none |
| NativeScript Angular (`…-nativescript-angular.csv`) | Duration, median          |  2,510 ms |  2,522 ms |     9 to 33 ms longer |
|                                                     | Frames per second, median |      84.0 |      83.5 |      0.1 to 0.6 lower |
|                                                     | Hitches, all 30 swipes    |        16 |        16 |                  none |
|                                                     | Hitch time, all 30 swipes |    200 ms |    200 ms |                  none |
|                                                     | Hitch ratio, worst swipe  | 20.1 ms/s | 19.9 ms/s |  up to 0.2 ms/s lower |

**Hitches come out the same, swipe by swipe.** AngularLynx had none, which
couldn't show that. NativeScript Angular hitched in 12 of its 30 swipes, and
both measures gave each of those the same count and the same lateness.

**The app's interval is a frame or two longer,** because the probe ends it at
the first display link tick after the list stops. The frame rate and the hitch
ratio are per second of the interval, so they come out lower: the frame rate by
1% at most, and the hitch ratio by 0.2 ms/s at most.
Flutter's app ends its interval as its list's `ScrollEndNotification` is sent,
not at a tick, so that part of the difference is the probe's.

**The metrics have the names `ios_scroll.py` expects:**
`com.apple.dt.XCTMetric_OSSignpost-Scroll.animation.frame.rate`,
`.animation.hitch.number`, `.animation.hitches.total.duration`,
`.animation.hitch.time.ratio` and `.duration`.

**Flutter's swipes end inside the test's 4 seconds.** Its release build was in
the same run as AngularLynx's (`2026-12-23.csv`), with only its own signpost to
measure: 2.71 to 2.73 s a swipe, all 30 measured. It hitched once.
